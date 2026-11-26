import { quietFlux } from './ld';
import { discFlux, intensityAt } from './lightcurve';
import type { Surface } from './surface';
import { DEG, type LimbDarkening, type Mode } from './types';
import type { View } from './view';

/**
 * Planet centres along the transit chord, in stellar radii.
 *
 * A port of `transitpos`, including the signs `transit_lc` applies before
 * calling it (it negates both the angle and the impact parameter because its
 * disc array has an inverted y axis). The result is in that array's frame:
 * negate x to get this kernel's east-right disc coordinates.
 *
 * @param pad how far beyond the limb the chord runs, in stellar radii.
 *   The Python default is an eighth of the disc diameter: 0.25.
 */
export function transitPositions(b: number, angle: number, n: number, pad = 0.25): [number, number][] {
  const half = 1 + pad;
  const theta = -angle;
  const c = -b;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const lin = (i: number, lo: number, hi: number) => (n === 1 ? lo : lo + ((hi - lo) * i) / (n - 1));
  if (theta === 0) {
    for (let i = 0; i < n; i++) {
      xs[i] = lin(i, -half, half);
      ys[i] = c;
    }
  } else if (Math.abs(theta) === 90) {
    for (let i = 0; i < n; i++) {
      xs[i] = 0;
      ys[i] = lin(i, -half, half);
    }
  } else {
    const m = Math.tan(theta * DEG);
    const x0 = (-half - c) / m;
    const x1 = (half - c) / m;
    const inside = (x: number) => x >= -half && x <= half;
    let lo = inside(x0) ? x0 : theta >= 0 ? -half : half;
    let hi = inside(x1) ? x1 : theta >= 0 ? half : -half;
    if (lo > hi) [lo, hi] = [hi, lo];
    for (let i = 0; i < n; i++) {
      xs[i] = lin(i, lo, hi);
      ys[i] = m * xs[i] + c;
    }
  }
  return Array.from(xs, (x, i) => [x, ys[i]] as [number, number]);
}

/**
 * Light blocked by a planet disc, as the integral of the stellar intensity
 * under it. Sampled on equal-area rings, which is where the Python uses
 * photutils' exact aperture photometry on the pixel image.
 */
function blocked(
  s: Surface,
  ld: LimbDarkening,
  v: View,
  cx: number,
  cy: number,
  rp: number,
  mode: Mode,
  rings: number,
): number {
  if (Math.hypot(cx, cy) >= 1 + rp) return 0;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < rings; i++) {
    const r = (rp * (i + 0.5)) / rings;
    const m = 6 * (i + 1) - 3; // samples per ring grow with radius: equal area each
    for (let j = 0; j < m; j++) {
      const t = ((j + 0.5 * (i % 2)) / m) * 2 * Math.PI;
      sum += intensityAt(s, ld, v, cx + r * Math.cos(t), cy + r * Math.sin(t), mode);
      count++;
    }
  }
  return (sum / count) * Math.PI * rp * rp;
}

/**
 * Transit light curve over a frozen stellar disc, normalised to the
 * out-of-transit level as `transit_lc` does.
 *
 * @param positions planet centres in this kernel's disc frame (east right,
 *   north up), in stellar radii
 */
export function transitCurve(
  s: Surface,
  ld: LimbDarkening,
  v: View,
  radratio: number,
  positions: readonly (readonly [number, number])[],
  mode: Mode = 'both',
  rings = 14,
): Float64Array {
  const fq = quietFlux(ld.phot);
  const star = discFlux(s, ld, v, mode) * fq;
  const out = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i++) {
    const [x, y] = positions[i];
    out[i] = (star - blocked(s, ld, v, x, y, radratio, mode, rings)) / star;
  }
  return out;
}
