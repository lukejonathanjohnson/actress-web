import { describe, expect, it } from 'vitest';
import { unit, view } from '../kernel';
import { OPENING, PRESETS, activeStar } from './scene';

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

  it('has spots inside faculae, and faculae on their own', () => {
    const f = activeStar(1);
    expect(f.filter((x) => x.type === 'spot')).toHaveLength(9);
    expect(f.filter((x) => x.type === 'fac')).toHaveLength(15);
    // every spot is laid straight after its own, larger, facular region
    f.forEach((x, i) => {
      if (x.type !== 'spot') return;
      expect(f[i - 1].type).toBe('fac');
      expect(f[i - 1].r).toBeGreaterThan(x.r);
    });
    // lone faculae reach higher latitudes than the spot belts
    const lone = f.slice(18);
    expect(Math.max(...lone.map((x) => Math.abs(x.lat)))).toBeLessThanOrEqual(42);
    expect(Math.max(...f.slice(0, 18).filter((x) => x.type === 'fac').map((x) => Math.abs(x.lat)))).toBeLessThanOrEqual(32);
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
