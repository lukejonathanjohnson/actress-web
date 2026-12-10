import { describe, expect, it } from 'vitest';
import { unit, view } from '../kernel';
import { OPENING, PRESETS, SUNLIKE, activeStar } from './scene';

const active = PRESETS.find((p) => p.id === 'active')!;

/**
 * Samples under a planet of radius 0.1 on the central chord (b = 0, angle 0)
 * that fall on a spot, and on a facula with no spot over it.
 */
function underChord(phase: number, rp = 0.1) {
  const { features, inc } = active.scene;
  const fs = features.map((f) => ({ type: f.type, u: unit(f.lon, f.lat), c: Math.cos((f.r * Math.PI) / 180) }));
  const v = view(-phase * 360, inc);
  let spot = 0;
  let fac = 0;
  for (let X = -0.98; X <= 0.98; X += 0.02) {
    for (const Y of [-0.8 * rp, -0.4 * rp, 0, 0.4 * rp, 0.8 * rp]) {
      const r2 = X * X + Y * Y;
      if (r2 >= 1) continue;
      const mu = Math.sqrt(1 - r2);
      const p = [0, 1, 2].map((a) => mu * v.o[a] + X * v.east[a] + Y * v.north[a]);
      let inSpot = false;
      let inFac = false;
      for (const g of fs) {
        if (p[0] * g.u[0] + p[1] * g.u[1] + p[2] * g.u[2] < g.c) continue;
        if (g.type === 'spot') inSpot = true;
        else inFac = true;
      }
      if (inSpot) spot++;
      else if (inFac) fac++;
    }
  }
  return { spot, fac };
}

describe('active star', () => {
  it('is what the page opens on', () => {
    expect(OPENING).toBe('active');
  });

  it('nests every spot in a facular region and adds lone faculae, as in the paper', () => {
    const cap = (r: number) => 1 - Math.cos((r * Math.PI) / 180);
    for (const seed of [1, 2, 3, 660]) {
      const f = activeStar(seed);
      const spots = f.filter((x) => x.type === 'spot');
      expect(spots).toHaveLength(10);
      let spotArea = 0;
      let around = 0;
      f.forEach((x, i) => {
        if (x.type !== 'spot') return;
        // laid straight after its own facular region, at the same place
        const g = f[i - 1];
        expect(g.type).toBe('fac');
        expect([g.lon, g.lat]).toEqual([x.lon, x.lat]);
        expect(g.r / x.r).toBeCloseTo(Math.sqrt(SUNLIKE.Q / 2 + 1), 0);
        spotArea += cap(x.r);
        around += cap(g.r) - cap(x.r);
      });
      const lone = f.slice(20);
      expect(lone.length).toBeGreaterThan(0);
      expect(lone.every((x) => x.type === 'fac')).toBe(true);
      const alone = lone.reduce((a, x) => a + cap(x.r), 0);
      // half the facular area is around spots, and the total is Q times the spots
      expect(alone / around).toBeGreaterThan(0.85);
      expect(alone / around).toBeLessThan(1.15);
      expect((alone + around) / spotArea).toBeGreaterThan(0.85 * SUNLIKE.Q);
      expect((alone + around) / spotArea).toBeLessThan(1.15 * SUNLIKE.Q);
    }
  });

  it('draws latitudes from two bands at +-16, wider for lone faculae', () => {
    const spot: number[] = [];
    const lone: number[] = [];
    for (let seed = 1; seed <= 300; seed++) {
      const f = activeStar(seed);
      f.forEach((x, i) => (x.type === 'spot' ? spot : i >= 20 ? lone : []).push(x.lat));
    }
    const stats = (v: number[]) => {
      const a = v.map(Math.abs);
      const signed = v.reduce((s, x) => s + x, 0) / v.length;
      // fold each band onto its centre
      const d = v.map((x) => x - Math.sign(x || 1) * SUNLIKE.band);
      return { signed, mean: a.reduce((s, x) => s + x, 0) / a.length, sd: Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length) };
    };
    const s = stats(spot);
    const l = stats(lone);
    expect(Math.abs(s.signed)).toBeLessThan(1.5);
    expect(s.mean).toBeGreaterThan(15);
    expect(s.mean).toBeLessThan(17.5);
    expect(s.sd).toBeGreaterThan(7);
    expect(s.sd).toBeLessThan(9.5);
    expect(l.sd).toBeGreaterThan(s.sd + 2);
  });

  it('puts a spot and a facula under the transit chord at every rotation phase', () => {
    // The page opens on this star, rotating. Whenever the reader switches to
    // Transit, the planet should have both kinds of region to cross.
    for (let k = 0; k < 72; k++) {
      const { spot, fac } = underChord(k / 72);
      expect(spot, `spot at phase ${k / 72}`).toBeGreaterThanOrEqual(4);
      expect(fac, `facula at phase ${k / 72}`).toBeGreaterThanOrEqual(8);
    }
  });
});
