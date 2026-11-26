export type FeatureType = 'spot' | 'fac';

/** A circular active region. Angles in degrees, as in the Python package. */
export interface Feature {
  type: FeatureType;
  /** angular radius on the sphere */
  r: number;
  lon: number;
  lat: number;
}

/** `[I0, a, b, c]` for the three-parameter non-linear law (`ac.nonlin3`). */
export type LdCoeffs = readonly [number, number, number, number];

export interface LimbDarkening {
  phot: LdCoeffs;
  spot: LdCoeffs;
  fac: LdCoeffs;
}

/** Mirrors the `mode` argument of `rotate_lc` / `transit_lc`. */
export type Mode = 'both' | 'spotonly' | 'faconly';

export const DEG = Math.PI / 180;
