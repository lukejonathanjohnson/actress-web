import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LD,
  Surface,
  quietFlux,
  rotationCurves,
  transitCurve,
  transitPositions,
  view,
  type Feature,
  type LimbDarkening,
  type Mode,
} from './index';

/**
 * Every number here is compared against the upstream Python package, run at
 * its defaults by `npm run golden`. The two are different discretisations of
 * the same integral (an 800 px disc image there, a surface grid here), so
 * they agree to a tolerance rather than exactly; the tolerances below are a
 * little over what was measured, and are small against the signals, which
 * run from 3e-4 (faculae) to 1.5e-2 (a 10 degree spot).
 */
interface Golden {
  ld: { phot: number[]; spot: number[]; fac: number[] };
  quiet: number;
  rotation: { set: string; features: Feature[]; inc: number; mode: Mode; n: number; flux: number[] }[];
  rotation_ld: {
    ld: { phot: number[]; spot: number[]; fac: number[] };
    ldname: string;
    quiet: number;
    set: string;
    features: Feature[];
    inc: number;
    mode: Mode;
    n: number;
    flux: number[];
  }[];
  transit: {
    set: string | null;
    features: Feature[];
    radratio: number;
    b: number;
    angle: number;
    rot: number;
    inc: number;
    n: number;
    pad: number;
    pos: [number, number][];
    flux: number[];
  }[];
}

const golden: Golden = JSON.parse(
  readFileSync(new URL('../../reference/golden.json', import.meta.url), 'utf8'),
);

const maxAbs = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

describe('limb darkening', () => {
  it('ships the coefficients the Python package ships', () => {
    expect([...DEFAULT_LD.phot]).toEqual(golden.ld.phot);
    expect([...DEFAULT_LD.spot]).toEqual(golden.ld.spot);
    expect([...DEFAULT_LD.fac]).toEqual(golden.ld.fac);
  });

  it('integrates the quiet disc to the Python value', () => {
    // The Python takes the mean of an 800x800 array spanning [-1, 1], whose
    // pixels are 2/799 wide: the mean is the integral over 4 * (800/799)^2.
    const python = golden.quiet * 4 * (800 / 799) ** 2;
    expect(Math.abs(quietFlux(DEFAULT_LD.phot) / python - 1)).toBeLessThan(2e-4);
  });
});

describe('rotation', () => {
  const s = new Surface();
  for (const c of golden.rotation) {
    it(`${c.set} inc=${c.inc} ${c.mode}`, () => {
      s.paint(c.features);
      const ours = rotationCurves(s, DEFAULT_LD, c.inc, c.n)[c.mode];
      const theirs = c.flux.map((f) => f / golden.quiet);
      expect(maxAbs(ours, theirs)).toBeLessThan(6e-5);
    });
  }
});

describe('rotation with other coefficients', () => {
  // The package defaults have faculae that are bright everywhere. These
  // cases use a set the site derives itself, where they are dark at disc
  // centre and 30% bright at the limb.
  const s = new Surface();
  for (const c of golden.rotation_ld) {
    it(`${c.ldname}: ${c.set} inc=${c.inc} ${c.mode}`, () => {
      s.paint(c.features);
      const ld = c.ld as unknown as LimbDarkening;
      const ours = rotationCurves(s, ld, c.inc, c.n)[c.mode];
      const theirs = c.flux.map((f) => f / c.quiet);
      expect(maxAbs(ours, theirs)).toBeLessThan(1e-4);
    });
  }
});

describe('transit', () => {
  const s = new Surface();
  for (const c of golden.transit) {
    const name = `${c.set ?? 'quiet'} rp=${c.radratio} b=${c.b} angle=${c.angle}`;
    it(`chord: ${name}`, () => {
      const ours = transitPositions(c.b, c.angle, c.n, c.pad);
      expect(maxAbs(ours.flat(), c.pos.flat())).toBeLessThan(1e-9);
    });
    it(`flux: ${name}`, () => {
      s.paint(c.features);
      // The Python works in pixels and is loose about them: it sizes the
      // planet and centres the chord as if the disc were 400 px in radius
      // about pixel 400, where the limb-darkening mask it multiplies by runs
      // over linspace(-1, 1, 800), i.e. 399.5 px about pixel 399.5. So its
      // planet is 0.25% larger in area than `radratio` says and the chord is
      // half a pixel off centre. Restating its geometry in true stellar
      // radii is what makes the two comparable; without this the curves
      // differ by 1.3e-4, all of it at ingress and egress.
      const R = 399.5;
      const px = (v: number) => (v * 400 + 0.5) / R;
      // stellarmodel negates its rot before handing it to healpy, and the
      // Python disc array is the mirror image of this kernel's frame.
      const pos = c.pos.map(([x, y]) => [-px(x), px(y)] as const);
      const rp = (c.radratio * 400) / R;
      const ours = transitCurve(s, DEFAULT_LD, view(-c.rot, c.inc), rp, pos);
      expect(maxAbs(ours, c.flux)).toBeLessThan(6e-5);
    });
  }
});
