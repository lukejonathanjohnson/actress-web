import { DEG, type Feature, type Mode } from './types';

/** Bit flags in `Surface.mask`. A cell can carry both. */
export const FAC = 1;
export const SPOT = 2;

/**
 * The stellar surface as a reduced latitude-longitude grid.
 *
 * The Python paints features onto a HEALPix map and then projects that map
 * onto an 800 px disc for every phase. Here the surface is integrated
 * directly instead: a cell at viewing cosine mu contributes I(mu) mu dA to the
 * disc flux, so the light curve is a sum over the painted cells alone and
 * costs nothing for the quiet 95% of the star.
 *
 * Bands are uniform in latitude and each holds a number of cells
 * proportional to cos(lat), which keeps the cells near-square all the way to
 * the poles. A grid uniform in sin(lat) would be exactly equal-area and
 * simpler to index, but its polar bands are degrees tall: a 5 degree polar
 * spot would land in one and a half of them.
 */
export class Surface {
  readonly nLat: number;
  /** cells in each band */
  readonly nLon: Int32Array;
  /** index of each band's first cell; one extra entry holding the total */
  readonly offset: Int32Array;
  /** solid angle of one cell in each band */
  readonly area: Float64Array;
  readonly sinLat: Float64Array;
  readonly cosLat: Float64Array;
  readonly mask: Uint8Array;
  /** indices of the cells with a non-zero mask, valid after `paint` */
  active: Int32Array = new Int32Array(0);

  constructor(nLat = 720) {
    this.nLat = nLat;
    this.nLon = new Int32Array(nLat);
    this.offset = new Int32Array(nLat + 1);
    this.area = new Float64Array(nLat);
    this.sinLat = new Float64Array(nLat);
    this.cosLat = new Float64Array(nLat);
    const dLat = Math.PI / nLat;
    let total = 0;
    for (let k = 0; k < nLat; k++) {
      const lo = -Math.PI / 2 + k * dLat;
      const mid = lo + dLat / 2;
      const n = Math.max(4, Math.round(2 * nLat * Math.cos(mid)));
      this.nLon[k] = n;
      this.offset[k] = total;
      this.area[k] = ((Math.sin(lo + dLat) - Math.sin(lo)) * 2 * Math.PI) / n;
      this.sinLat[k] = Math.sin(mid);
      this.cosLat[k] = Math.cos(mid);
      total += n;
    }
    this.offset[nLat] = total;
    this.mask = new Uint8Array(total);
  }

  /**
   * Repaint the whole surface from a feature list. Cost scales with the
   * painted area, apart from one pass over the mask to clear and collect.
   */
  paint(features: readonly Feature[]): void {
    const { mask, nLat } = this;
    mask.fill(0);
    const dLat = Math.PI / nLat;
    for (const f of features) {
      const bit = f.type === 'spot' ? SPOT : FAC;
      const r = Math.min(Math.max(f.r, 0), 180) * DEG;
      const latC = f.lat * DEG;
      const lonC = f.lon * DEG;
      const cosR = Math.cos(r);
      const sinC = Math.sin(latC);
      const cosC = Math.cos(latC);
      const kLo = Math.max(0, Math.floor((latC - r + Math.PI / 2) / dLat));
      const kHi = Math.min(nLat - 1, Math.floor((latC + r + Math.PI / 2) / dLat));
      for (let k = kLo; k <= kHi; k++) {
        // A cell is inside when its centre is within r of the feature
        // centre; on one band that is a single interval in longitude.
        const den = this.cosLat[k] * cosC;
        const num = cosR - this.sinLat[k] * sinC;
        const n = this.nLon[k];
        const base = this.offset[k];
        if (num <= -den) {
          for (let j = 0; j < n; j++) mask[base + j] |= bit;
          continue;
        }
        if (num > den) continue;
        const half = Math.acos(num / den);
        const dLon = (2 * Math.PI) / n;
        const jLo = Math.ceil((lonC - half) / dLon - 0.5);
        const jHi = Math.floor((lonC + half) / dLon - 0.5);
        for (let j = jLo; j <= jHi; j++) mask[base + (((j % n) + n) % n)] |= bit;
      }
    }
    let count = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i]) count++;
    const active = new Int32Array(count);
    for (let i = 0, a = 0; i < mask.length; i++) if (mask[i]) active[a++] = i;
    this.active = active;
  }

  /** Band holding a cell index. */
  bandOf(cell: number): number {
    let lo = 0;
    let hi = this.nLat - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offset[mid] <= cell) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Mask at a point given as a unit vector (z towards the north pole). */
  maskAt(x: number, y: number, z: number): number {
    const lat = Math.asin(Math.max(-1, Math.min(1, z)));
    const k = Math.min(this.nLat - 1, Math.floor(((lat + Math.PI / 2) / Math.PI) * this.nLat));
    const n = this.nLon[k];
    let lon = Math.atan2(y, x);
    if (lon < 0) lon += 2 * Math.PI;
    const j = Math.min(n - 1, Math.floor((lon / (2 * Math.PI)) * n));
    return this.mask[this.offset[k] + j];
  }

  /**
   * Fraction of the whole surface covered, per component, with spots hiding
   * the faculae beneath them as they do in the Python's `both` map.
   */
  fill(): { spot: number; fac: number } {
    let spot = 0;
    let fac = 0;
    for (let a = 0; a < this.active.length; a++) {
      const cell = this.active[a];
      const w = this.area[this.bandOf(cell)];
      if (this.mask[cell] & SPOT) spot += w;
      else fac += w;
    }
    return { spot: spot / (4 * Math.PI), fac: fac / (4 * Math.PI) };
  }
}

/** Which component a mask shows as under a given mode: 0 phot, SPOT or FAC. */
export function resolve(mask: number, mode: Mode): number {
  if (mode !== 'faconly' && mask & SPOT) return SPOT;
  if (mode !== 'spotonly' && mask & FAC) return FAC;
  return 0;
}
