import type { LdCoeffs, LimbDarkening } from './types';

/**
 * The defaults of `ac.Simulator`: a G2 star, 100 G facular regions and
 * 5150 K spots, in a single passband. These are the only coefficients in the
 * public package, so this build is one band and one star.
 */
export const DEFAULT_LD: LimbDarkening = {
  phot: [2.33700574020726e21, 1.51208013294749, -1.20837678392866, 0.398732443666039],
  fac: [2.36627457833986e21, 1.61915775799617, -1.40167196283501, 0.478904836114244],
  spot: [1.39995037645599e21, 1.18461771041423, -0.725945320942266, 0.259228875546474],
};

/** `ac.nonlin3`: I(mu) = I0 (1 - a(1-mu) - b(1-mu^1.5) - c(1-mu^2)). */
export function nonlin3(mu: number, [I0, a, b, c]: LdCoeffs): number {
  return I0 * (1 - a * (1 - mu) - b * (1 - mu * Math.sqrt(mu)) - c * (1 - mu * mu));
}

/**
 * The same law as a polynomial in mu: k0 + k1 mu + k15 mu^1.5 + k2 mu^2.
 * The hot loops evaluate differences of two laws, which stay in this form.
 */
export type Poly = readonly [number, number, number, number];

export function poly([I0, a, b, c]: LdCoeffs): Poly {
  return [I0 * (1 - a - b - c), I0 * a, I0 * b, I0 * c];
}

export function polySub(p: Poly, q: Poly): Poly {
  return [p[0] - q[0], p[1] - q[1], p[2] - q[2], p[3] - q[3]];
}

/**
 * Disc-integrated flux of a featureless star, in units of I0 x R^2:
 * the integral of I(mu) over the unit disc, done in closed form
 * (the disc average of mu^k is 2/(k+2)).
 */
export function quietFlux(c: LdCoeffs): number {
  const [k0, k1, k15, k2] = poly(c);
  return 2 * Math.PI * (k0 / 2 + k1 / 3 + k15 / 3.5 + k2 / 4);
}
