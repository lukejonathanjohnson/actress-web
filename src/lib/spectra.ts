import { DEFAULT_LD, type LdCoeffs, type LimbDarkening } from '../kernel';

/** `public/data/manifest.json`, written by `data/build.py`. */
export interface Manifest {
  /** nm, vacuum */
  wavelengths: number[];
  /** ascending, 0.1 to 1.0 */
  mu: number[];
  /** mean vertical field of the facular runs, G */
  fields: number[];
  /** coolest model in the MPS-ATLAS grid, K */
  spotFloor: number;
  /** wavelengths [0, phoenixWl) are covered by PHOENIX, which ends at 2.6 um */
  phoenixWl: number;
  bands: Band[];
  stars: StarMeta[];
}

export interface Band {
  id: string;
  label: string;
  /** index of the first wavelength with weight */
  start: number;
  /** photon-weighted response, summing to 1 */
  weights: number[];
  /** response-weighted mean wavelength, nm */
  mean: number;
}

export interface StarMeta {
  id: string;
  label: string;
  file: string;
  /** effective temperature of [hydro, 100 G, 200 G, 300 G], K */
  teff: number[];
  logg: number;
  mh: number;
  /** temperatures of the 1D models shipped for the spot ratio, K */
  spotNodes: number[];
  /** PHOENIX models for spots below `spotFloor`; empty where none can be */
  phoenixNodes: number[];
  spotDtMax: number;
  spotDtDefault: number;
  /** false where the default is extrapolated beyond the stars it was fitted to */
  spotDtCalibrated: boolean;
}

/** What the reader has chosen. */
export interface Setup {
  star: string;
  /** a band id, or `n<index>` for the single wavelength at that grid index */
  band: string;
  field: number;
  /** spot temperature deficit in K; null takes the star's default */
  dT: number | null;
}

export const DEFAULT_SETUP: Setup = { star: 'G2', band: 'kepler-k', field: 100, dT: null };

export interface Derived {
  ld: LimbDarkening;
  /** worst fractional misfit of the limb-darkening law to the ten angles */
  residual: number;
  tphot: number;
  tspot: number;
  dT: number;
  /**
   * Which 1D models gave the spot ratio. `mps-atlas` whenever the spot is at
   * or above 3500 K; `phoenix` below that; `shifted` is the fallback where
   * the spot is below 3500 K but the passband reaches past PHOENIX's 2.6 um,
   * and the contrast is taken from a hotter MPS-ATLAS pair the same number
   * of kelvin apart. Only `shifted` is approximate.
   */
  spotModel: 'mps-atlas' | 'phoenix' | 'shifted';
  /** nm: the band's mean wavelength, or the single wavelength */
  wavelength: number;
  /** I_feature / I_phot - 1 at disc centre and at mu = 0.2 */
  contrast: { spot: [number, number]; fac: [number, number] };
}

const law = (mu: number, [I0, a, b, c]: LdCoeffs) =>
  I0 * (1 - a * (1 - mu) - b * (1 - mu * Math.sqrt(mu)) - c * (1 - mu * mu));

function contrasts(ld: LimbDarkening): Derived['contrast'] {
  const at = (c: LdCoeffs, mu: number) => law(mu, c) / law(mu, ld.phot) - 1;
  return { spot: [at(ld.spot, 1), at(ld.spot, 0.2)], fac: [at(ld.fac, 1), at(ld.fac, 0.2)] };
}

/**
 * Stand-in until the first star's spectra arrive: the coefficients built
 * into the Python package. It only colours the picture of the star for the
 * moment before real data loads; no light curve is drawn from it.
 */
export function placeholder(): Derived {
  return {
    ld: DEFAULT_LD,
    residual: 0,
    tphot: 5825,
    tspot: 5150,
    dT: 675,
    spotModel: 'mps-atlas',
    wavelength: 630,
    contrast: contrasts(DEFAULT_LD),
  };
}

/**
 * Least-squares fit of the three-parameter non-linear law to intensities at
 * the tabulated angles. The law is linear in the basis {1, mu, mu^1.5, mu^2},
 * so this is a 4x4 solve. Below the smallest tabulated mu (0.1) the result is
 * an extrapolation, as it is in the paper (there from 0.2).
 */
export function fitLaw(mu: readonly number[], inten: ArrayLike<number>): { c: LdCoeffs; residual: number } {
  const scale = inten[inten.length - 1];
  const A = Array.from({ length: 4 }, () => new Float64Array(5));
  const basis = (m: number) => [1, m, m * Math.sqrt(m), m * m];
  for (let j = 0; j < mu.length; j++) {
    const f = basis(mu[j]);
    const y = inten[j] / scale;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) A[r][c] += f[r] * f[c];
      A[r][4] += f[r] * y;
    }
  }
  for (let i = 0; i < 4; i++) {
    let p = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]];
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const f = A[r][i] / A[i][i];
      for (let c = i; c < 5; c++) A[r][c] -= f * A[i][c];
    }
  }
  const k = A.map((row, i) => row[4] / row[i]);
  const I0 = k[0] + k[1] + k[2] + k[3];
  const c: LdCoeffs = [I0 * scale, k[1] / I0, k[2] / I0, k[3] / I0];
  let residual = 0;
  for (let j = 0; j < mu.length; j++) {
    residual = Math.max(residual, Math.abs(law(mu[j], c) / inten[j] - 1));
  }
  return { c, residual };
}

/** Weights over the wavelength grid for a band id or a `n<index>` wavelength. */
function weightsFor(m: Manifest, band: string): { start: number; w: number[]; wavelength: number } {
  if (band.startsWith('n')) {
    const i = Math.min(Math.max(Number(band.slice(1)) || 0, 0), m.wavelengths.length - 1);
    return { start: i, w: [1], wavelength: m.wavelengths[i] };
  }
  const b = m.bands.find((x) => x.id === band) ?? m.bands[0];
  return { start: b.start, w: b.weights, wavelength: b.mean };
}

/**
 * The pair of MPS-ATLAS temperatures whose ratio stands for the spot
 * contrast. Normally (T_phot, T_phot - dT). That grid stops at `floor`; a
 * cooler spot is handled by PHOENIX instead (see `derive`), and only where
 * PHOENIX has no data does this fall back to the coolest pair the same dT
 * apart: the right temperature difference on a slightly hotter star.
 */
export function spotPair(tphot: number, dT: number, floor: number): { hi: number; lo: number; shifted: boolean } {
  if (tphot - dT >= floor) return { hi: tphot, lo: tphot - dT, shifted: false };
  return { hi: floor + dT, lo: floor, shifted: true };
}

/**
 * Limb-darkening coefficients for the three surface components.
 *
 * Photosphere and faculae are the band-integrated 3D intensities. Spots
 * follow section 2.3 of Johnson et al. 2021: the ratio of two 1D model
 * atmospheres, one at the spot temperature and one at the photosphere's,
 * multiplied onto the 3D quiet-star intensity, so that differences between
 * the 1D and 3D models cancel.
 *
 * Both temperatures of a ratio always come from the same family of models.
 *
 * @param data the star's binary: [4 runs][wavelength][mu] intensities, then
 *   [spot node][wavelength][mu] of ln I for the MPS-ATLAS models, then
 *   [phoenix node][phoenixWl][mu] of ln I for the PHOENIX ones
 */
export function derive(m: Manifest, star: StarMeta, data: Float32Array, setup: Setup): Derived {
  const nW = m.wavelengths.length;
  const nMu = m.mu.length;
  const plane = nW * nMu;
  const { start, w, wavelength } = weightsFor(m, setup.band);
  const fieldIx = Math.max(0, m.fields.indexOf(setup.field)) + 1;
  const dT = Math.min(Math.max(setup.dT ?? star.spotDtDefault, 0), star.spotDtMax);
  const tphot = star.teff[0];
  // PHOENIX takes over when the spot is below the MPS-ATLAS floor, provided
  // the passband lies inside its wavelength range.
  const below = tphot - dT < m.spotFloor;
  const usePhoenix = below && star.phoenixNodes.length >= 4 && start + w.length <= m.phoenixWl;
  const pair = usePhoenix ? { hi: tphot, lo: tphot - dT, shifted: false } : spotPair(tphot, dT, m.spotFloor);

  // Cubic (four-point Lagrange) interpolation in ln I across the 1D models,
  // which are 100 K apart. Linear is not enough for cool stars, where
  // molecular bands make ln I curve with temperature: tested at twice this
  // spacing it is wrong by up to 3% in a band, against under 2% for cubic,
  // and cubic error falls sixteen-fold on halving the spacing.
  const nodes = usePhoenix ? star.phoenixNodes : star.spotNodes;
  // size of one model plane, and where this family's planes start
  const planeLen = usePhoenix ? m.phoenixWl * nMu : plane;
  const base = usePhoenix ? (4 + star.spotNodes.length) * plane : 4 * plane;
  const stencil = (t: number) => {
    const n = nodes.length;
    const tc = Math.min(Math.max(t, nodes[0]), nodes[n - 1]);
    const step = nodes[1] - nodes[0];
    const s = Math.min(Math.max(Math.floor((tc - nodes[0]) / step) - 1, 0), n - 4);
    const x = (tc - nodes[s]) / step;
    return {
      s,
      w: [
        (-(x - 1) * (x - 2) * (x - 3)) / 6,
        (x * (x - 2) * (x - 3)) / 2,
        (-x * (x - 1) * (x - 3)) / 2,
        (x * (x - 1) * (x - 2)) / 6,
      ],
    };
  };
  const hi = stencil(pair.hi);
  const lo = stencil(pair.lo);
  const lnI = (at: { s: number; w: number[] }, k: number) => {
    const o = base + at.s * planeLen + k;
    return (
      at.w[0] * data[o] +
      at.w[1] * data[o + planeLen] +
      at.w[2] * data[o + 2 * planeLen] +
      at.w[3] * data[o + 3 * planeLen]
    );
  };

  const phot = new Float64Array(nMu);
  const fac = new Float64Array(nMu);
  const spot = new Float64Array(nMu);
  for (let i = 0; i < w.length; i++) {
    const row = (start + i) * nMu;
    for (let j = 0; j < nMu; j++) {
      const k = row + j;
      const q = w[i] * data[k];
      phot[j] += q;
      fac[j] += w[i] * data[fieldIx * plane + k];
      spot[j] += q * Math.exp(lnI(lo, k) - lnI(hi, k));
    }
  }
  const fp = fitLaw(m.mu, phot);
  const ff = fitLaw(m.mu, fac);
  const fs = fitLaw(m.mu, spot);
  const ld = { phot: fp.c, fac: ff.c, spot: fs.c };
  return {
    ld,
    residual: Math.max(fp.residual, ff.residual, fs.residual),
    tphot,
    tspot: tphot - dT,
    dT,
    spotModel: usePhoenix ? 'phoenix' : pair.shifted ? 'shifted' : 'mps-atlas',
    wavelength,
    contrast: contrasts(ld),
  };
}

// ---- loading -------------------------------------------------------------

let manifestP: Promise<Manifest> | null = null;
const starP = new Map<string, Promise<Float32Array>>();

export function loadManifest(): Promise<Manifest> {
  return (manifestP ??= fetch('/data/manifest.json').then((r) => {
    if (!r.ok) throw new Error(`manifest: ${r.status}`);
    return r.json();
  }));
}

export function loadStar(star: StarMeta): Promise<Float32Array> {
  let p = starP.get(star.id);
  if (!p) {
    p = fetch(`/data/${star.file}`).then(async (r) => {
      if (!r.ok) throw new Error(`${star.file}: ${r.status}`);
      // The files are little-endian float32, which is every platform a
      // browser runs on; a typed-array view reads them without a copy.
      return new Float32Array(await r.arrayBuffer());
    });
    starP.set(star.id, p);
  }
  return p;
}

/**
 * Approximate colour of a black body, as a multiplier relative to the Sun.
 * Used only to tint the picture of the star by spectral type.
 */
export function tint(teff: number): [number, number, number] {
  const rgb = (t: number): [number, number, number] => {
    const x = t / 100;
    const r = x <= 66 ? 255 : 329.698727446 * (x - 60) ** -0.1332047592;
    const g = x <= 66 ? 99.4708025861 * Math.log(x) - 161.1195681661 : 288.1221695283 * (x - 60) ** -0.0755148492;
    const b = x >= 66 ? 255 : x <= 19 ? 0 : 138.5177312231 * Math.log(x - 10) - 305.0447927307;
    return [r, g, b].map((v) => Math.min(Math.max(v, 0), 255) / 255) as [number, number, number];
  };
  const a = rgb(teff);
  const sun = rgb(5778);
  return [a[0] / sun[0], a[1] / sun[1], a[2] / sun[2]];
}
