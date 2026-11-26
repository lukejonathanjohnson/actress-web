import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { derive, fitLaw, spotPair, type Manifest, type Setup } from './spectra';

const dir = new URL('../../public/data/', import.meta.url);
const manifest: Manifest = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8'));
const load = (id: string) => {
  const star = manifest.stars.find((s) => s.id === id)!;
  const buf = readFileSync(new URL(star.file, dir));
  return { star, data: new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4) };
};
const run = (id: string, over: Partial<Setup> = {}) => {
  const { star, data } = load(id);
  return derive(manifest, star, data, { star: id, band: 'kepler-k', field: 100, dT: null, ...over });
};
const law = (mu: number, [I0, a, b, c]: readonly number[]) =>
  I0 * (1 - a * (1 - mu) - b * (1 - mu ** 1.5) - c * (1 - mu * mu));

describe('data files', () => {
  it('are the size the manifest implies', () => {
    for (const star of manifest.stars) {
      const { data } = load(star.id);
      const plane = manifest.wavelengths.length * manifest.mu.length;
      const phoenix = star.phoenixNodes.length * manifest.phoenixWl * manifest.mu.length;
      expect(data.length).toBe((4 + star.spotNodes.length) * plane + phoenix);
    }
  });
});

describe('fitLaw', () => {
  it('recovers coefficients it was given', () => {
    const truth = [2.3e21, 1.5, -1.2, 0.4] as const;
    const { c, residual } = fitLaw(manifest.mu, manifest.mu.map((m) => law(m, truth)));
    c.forEach((v, i) => expect(v / truth[i]).toBeCloseTo(1, 8));
    expect(residual).toBeLessThan(1e-10);
  });
});

describe('spotPair', () => {
  it('uses the photosphere while the spot is on the grid, and meets the shifted form at the floor', () => {
    expect(spotPair(5778, 900, 3500)).toEqual({ hi: 5778, lo: 4878, shifted: false });
    expect(spotPair(3700, 200, 3500)).toEqual({ hi: 3700, lo: 3500, shifted: false });
    expect(spotPair(3700, 300, 3500)).toEqual({ hi: 3800, lo: 3500, shifted: true });
  });
});

describe('derive', () => {
  // Johnson et al. 2021, Table 1, G2 in the Kepler band. Those numbers came
  // from different simulations and a different synthesis code, so this is a
  // check that the pipeline lands in the same place, not a regression test.
  const paper = { hydro: [2.34e21, 1.51, -1.21, 0.4], fac100: [2.37e21, 1.62, -1.4, 0.48] } as const;

  it('gives a G2 Kepler limb-darkening profile close to the paper', () => {
    const d = run('G2');
    for (const mu of [0.2, 0.5, 0.8]) {
      const ours = law(mu, d.ld.phot) / d.ld.phot[0];
      const theirs = law(mu, paper.hydro) / paper.hydro[0];
      expect(Math.abs(ours / theirs - 1)).toBeLessThan(0.03);
    }
  });

  it('makes 100 G faculae on a G2 star faint at disc centre and brighter at the limb', () => {
    const d = run('G2');
    expect(d.contrast.fac[0]).toBeGreaterThan(0);
    expect(d.contrast.fac[0]).toBeLessThan(0.03);
    expect(d.contrast.fac[1]).toBeGreaterThan(d.contrast.fac[0]);
    expect(d.contrast.fac[1]).toBeLessThan(0.12);
  });

  it('fits the law to within 1.5% at every tabulated angle, for every star and field', () => {
    for (const star of manifest.stars) {
      for (const field of manifest.fields) expect(run(star.id, { field }).residual).toBeLessThan(0.015);
    }
  });

  it('gives no spot contrast at zero temperature deficit', () => {
    for (const id of ['G2', 'M0', 'M4']) {
      const d = run(id, { dT: 0 });
      expect(Math.abs(d.contrast.spot[0])).toBeLessThan(2e-3);
    }
  });

  it('darkens spots monotonically with temperature deficit, across the grid floor', () => {
    for (const id of ['G2', 'K4', 'M0', 'M4']) {
      const max = manifest.stars.find((s) => s.id === id)!.spotDtMax;
      let last = 0.001;
      for (let dT = 50; dT <= max; dT += 50) {
        const c = run(id, { dT }).contrast.spot[0];
        expect(c).toBeLessThan(last);
        last = c;
      }
    }
  });

  it('makes spot contrast weaker in the infrared than in the visible', () => {
    const vis = run('G2', { band: 'johnson-v' }).contrast.spot[0];
    const ir = run('G2', { band: '2mass-ks' }).contrast.spot[0];
    expect(vis).toBeLessThan(ir);
    expect(ir).toBeLessThan(0);
  });

  it('uses PHOENIX below 3500 K, and only there', () => {
    expect(run('G2').spotModel).toBe('mps-atlas');
    expect(run('M0', { dT: 150 }).spotModel).toBe('mps-atlas');
    expect(run('M0', { dT: 300 }).spotModel).toBe('phoenix');
    expect(run('M4').spotModel).toBe('phoenix');
  });

  it('falls back to the shifted pair where PHOENIX has no wavelengths', () => {
    expect(run('M4', { band: 'irac-i1' }).spotModel).toBe('shifted');
    expect(run('M4', { band: '2mass-ks' }).spotModel).toBe('phoenix');
    const beyond = manifest.wavelengths.findIndex((w) => w > 2600);
    expect(run('M4', { band: `n${beyond}` }).spotModel).toBe('shifted');
    expect(run('M4', { band: `n${beyond - 1}` }).spotModel).toBe('phoenix');
    // a hot star is unaffected: its spots never leave MPS-ATLAS
    expect(run('G2', { band: 'irac-i1' }).spotModel).toBe('mps-atlas');
  });

  it('changes model family at 3500 K without a large step in contrast', () => {
    // M0 is 3707 K, so the spot crosses the floor at a deficit of 207 K.
    // Measured across all bands PHOENIX covers: the step is under 0.03 in
    // contrast, on contrasts of 0.15 to 0.4.
    for (const band of manifest.bands) {
      if (band.start + band.weights.length > manifest.phoenixWl) continue;
      const a = run('M0', { band: band.id, dT: 205 });
      const b = run('M0', { band: band.id, dT: 210 });
      expect(a.spotModel).toBe('mps-atlas');
      expect(b.spotModel).toBe('phoenix');
      expect(Math.abs(a.contrast.spot[0] - b.contrast.spot[0])).toBeLessThan(0.03);
      expect(Math.abs(a.contrast.spot[1] - b.contrast.spot[1])).toBeLessThan(0.03);
    }
  });
});
