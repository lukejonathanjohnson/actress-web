import { nonlin3, poly, polySub, quietFlux } from './ld';
import { FAC, SPOT, resolve, type Surface } from './surface';
import type { LimbDarkening, Mode } from './types';
import { view, type View } from './view';

export interface RotationCurves {
  /** sub-observer longitudes sampled, degrees */
  lon0: Float64Array;
  /** flux relative to the featureless star, one array per Python `mode` */
  both: Float64Array;
  spotonly: Float64Array;
  faconly: Float64Array;
}

interface Cells {
  n: number;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  w: Float64Array;
  mask: Uint8Array;
}

/** Cartesian position and weight of every painted cell. */
function gather(s: Surface): Cells {
  const n = s.active.length;
  const c: Cells = {
    n,
    x: new Float64Array(n),
    y: new Float64Array(n),
    z: new Float64Array(n),
    w: new Float64Array(n),
    mask: new Uint8Array(n),
  };
  let k = 0;
  for (let a = 0; a < n; a++) {
    const cell = s.active[a];
    while (s.offset[k + 1] <= cell) k++;
    const lon = ((cell - s.offset[k] + 0.5) / s.nLon[k]) * 2 * Math.PI;
    c.x[a] = s.cosLat[k] * Math.cos(lon);
    c.y[a] = s.cosLat[k] * Math.sin(lon);
    c.z[a] = s.sinLat[k];
    c.w[a] = s.area[k];
    c.mask[a] = s.mask[cell];
  }
  return c;
}

/**
 * Rotational light curves for all three modes in one pass.
 *
 * `spotonly` and `faconly` are not components of `both`: as in the Python
 * they are the star with the other kind of feature removed, so a facula
 * hidden under a spot reappears in `faconly`. The three do not add up.
 *
 * @param n phases over one rotation, sub-observer longitude 0 to 360 as in
 *   `rotate_lc`
 */
export function rotationCurves(s: Surface, ld: LimbDarkening, inc: number, n: number): RotationCurves {
  const cells = gather(s);
  const p = poly(ld.phot);
  const dS = polySub(poly(ld.spot), p);
  const dF = polySub(poly(ld.fac), p);
  const fq = quietFlux(ld.phot);
  const out: RotationCurves = {
    lon0: new Float64Array(n),
    both: new Float64Array(n),
    spotonly: new Float64Array(n),
    faconly: new Float64Array(n),
  };
  for (let i = 0; i < n; i++) {
    const lon0 = (360 * i) / n;
    const [ox, oy, oz] = view(lon0, inc).o;
    let both = 0;
    let spot = 0;
    let fac = 0;
    for (let a = 0; a < cells.n; a++) {
      const mu = cells.x[a] * ox + cells.y[a] * oy + cells.z[a] * oz;
      if (mu <= 0) continue;
      const m = cells.mask[a];
      const wmu = cells.w[a] * mu;
      const mu15 = mu * Math.sqrt(mu);
      const mu2 = mu * mu;
      if (m & SPOT) {
        const d = wmu * (dS[0] + dS[1] * mu + dS[2] * mu15 + dS[3] * mu2);
        spot += d;
        both += d;
      }
      if (m & FAC) {
        const d = wmu * (dF[0] + dF[1] * mu + dF[2] * mu15 + dF[3] * mu2);
        fac += d;
        if (!(m & SPOT)) both += d;
      }
    }
    out.lon0[i] = lon0;
    out.both[i] = 1 + both / fq;
    out.spotonly[i] = 1 + spot / fq;
    out.faconly[i] = 1 + fac / fq;
  }
  return out;
}

/** Disc flux at one orientation, relative to the featureless star. */
export function discFlux(s: Surface, ld: LimbDarkening, v: View, mode: Mode = 'both'): number {
  const p = poly(ld.phot);
  const dS = polySub(poly(ld.spot), p);
  const dF = polySub(poly(ld.fac), p);
  let sum = 0;
  let k = 0;
  for (let a = 0; a < s.active.length; a++) {
    const cell = s.active[a];
    const which = resolve(s.mask[cell], mode);
    if (!which) continue;
    while (s.offset[k + 1] <= cell) k++;
    const lon = ((cell - s.offset[k] + 0.5) / s.nLon[k]) * 2 * Math.PI;
    const mu =
      s.cosLat[k] * (Math.cos(lon) * v.o[0] + Math.sin(lon) * v.o[1]) + s.sinLat[k] * v.o[2];
    if (mu <= 0) continue;
    const d = which === SPOT ? dS : dF;
    sum += s.area[k] * mu * (d[0] + d[1] * mu + d[2] * mu * Math.sqrt(mu) + d[3] * mu * mu);
  }
  return 1 + sum / quietFlux(ld.phot);
}

/**
 * Fraction of the visible disc covered by each component at one orientation
 * (projected area, so foreshortened towards the limb).
 */
export function discFill(s: Surface, v: View): { spot: number; fac: number } {
  let spot = 0;
  let fac = 0;
  let k = 0;
  for (let a = 0; a < s.active.length; a++) {
    const cell = s.active[a];
    while (s.offset[k + 1] <= cell) k++;
    const lon = ((cell - s.offset[k] + 0.5) / s.nLon[k]) * 2 * Math.PI;
    const mu =
      s.cosLat[k] * (Math.cos(lon) * v.o[0] + Math.sin(lon) * v.o[1]) + s.sinLat[k] * v.o[2];
    if (mu <= 0) continue;
    if (s.mask[cell] & SPOT) spot += s.area[k] * mu;
    else fac += s.area[k] * mu;
  }
  return { spot: spot / Math.PI, fac: fac / Math.PI };
}

/** Specific intensity at a disc position, in the units of the coefficients. */
export function intensityAt(
  s: Surface,
  ld: LimbDarkening,
  v: View,
  X: number,
  Y: number,
  mode: Mode = 'both',
): number {
  const r2 = X * X + Y * Y;
  if (r2 >= 1) return 0;
  const mu = Math.sqrt(1 - r2);
  const which = resolve(
    s.maskAt(
      mu * v.o[0] + X * v.east[0] + Y * v.north[0],
      mu * v.o[1] + X * v.east[1] + Y * v.north[1],
      mu * v.o[2] + X * v.east[2] + Y * v.north[2],
    ),
    mode,
  );
  return nonlin3(mu, which === SPOT ? ld.spot : which === FAC ? ld.fac : ld.phot);
}
