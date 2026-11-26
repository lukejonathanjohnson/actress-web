import { DEG } from './types';

/**
 * The observer's frame, in the star's own coordinates (z to the north pole).
 *
 * `o` points from the star's centre to the observer; `east` and `north` span
 * the plane of the sky. A surface point p sits at disc position
 * (p.east, p.north) with viewing cosine mu = p.o.
 *
 * The inclination convention is the Python's, not the textbook one:
 * `stellarmodel` centres the disc on latitude `inc - 90`, so an inclination
 * below 90 tips the SOUTH pole towards the observer. It is kept because a
 * feature list then gives the same light curve here as it does in the
 * package; flipping it would be a mirror image, and quietly wrong for anyone
 * pasting numbers between the two.
 *
 * `east` is to the right with north up, which is the mirror image of the
 * array healpy returns (there longitude grows to the left). Fluxes cannot
 * tell the difference; only the transit chord has to be flipped to match.
 */
export interface View {
  o: readonly [number, number, number];
  east: readonly [number, number, number];
  north: readonly [number, number, number];
}

/** @param lon0 sub-observer longitude in degrees. @param inc inclination in degrees. */
export function view(lon0: number, inc: number): View {
  const l = lon0 * DEG;
  const b = (inc - 90) * DEG;
  const cl = Math.cos(l);
  const sl = Math.sin(l);
  const cb = Math.cos(b);
  const sb = Math.sin(b);
  return {
    o: [cb * cl, cb * sl, sb],
    east: [-sl, cl, 0],
    north: [-sb * cl, -sb * sl, cb],
  };
}

/** Unit vector of a surface point given in degrees. */
export function unit(lon: number, lat: number): [number, number, number] {
  const l = lon * DEG;
  const b = lat * DEG;
  return [Math.cos(b) * Math.cos(l), Math.cos(b) * Math.sin(l), Math.sin(b)];
}

/**
 * The surface point under a disc position, or null off the disc.
 * Returns degrees.
 */
export function unproject(v: View, X: number, Y: number): { lon: number; lat: number } | null {
  const r2 = X * X + Y * Y;
  if (r2 >= 1) return null;
  const mu = Math.sqrt(1 - r2);
  const x = mu * v.o[0] + X * v.east[0] + Y * v.north[0];
  const y = mu * v.o[1] + X * v.east[1] + Y * v.north[1];
  const z = mu * v.o[2] + X * v.east[2] + Y * v.north[2];
  return { lon: Math.atan2(y, x) / DEG, lat: Math.asin(Math.max(-1, Math.min(1, z))) / DEG };
}
