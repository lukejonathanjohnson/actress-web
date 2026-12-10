import type { Feature } from '../kernel';
import { DEFAULT_SETUP, type Setup } from './spectra';

export type Tab = 'rotate' | 'transit';

/** Everything that defines what is on screen, and so everything a link carries. */
export interface Scene {
  tab: Tab;
  features: Feature[];
  inc: number;
  /** rotation phase in [0, 1); in transit mode, where the star is frozen */
  phase: number;
  rp: number;
  b: number;
  angle: number;
  /** star, passband, facular field and spot temperature */
  setup: Setup;
}

export const LIMITS = {
  r: [0.5, 40],
  inc: [0, 180],
  rp: [0.02, 0.25],
  b: [-1.2, 1.2],
  angle: [-60, 60],
} as const;

export const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(Math.max(v, lo), hi);

/** Longitude folded into (-180, 180]. */
export const wrapLon = (lon: number) => {
  const l = ((((lon + 180) % 360) + 360) % 360) - 180;
  return l === -180 ? 180 : l;
};

// Time runs with sub-observer longitude falling, so a region at longitude
// 180 crosses disc centre at phase 0.5: the middle of the plot.
export const BLANK: Scene = {
  tab: 'rotate',
  features: [],
  inc: 90,
  phase: 0,
  rp: 0.1,
  b: 0,
  angle: 0,
  setup: DEFAULT_SETUP,
};

export interface Preset {
  id: string;
  name: string;
  /** what to look for; plain statements, no flourishes */
  note: string;
  scene: Scene;
}

/** Small deterministic generator, so "active star" is the same star for everyone. */
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RAD = Math.PI / 180;
/** Area of a cap of angular radius r (degrees), as a fraction of a hemisphere. */
const capArea = (r: number) => 1 - Math.cos(r * RAD);
const capRadius = (area: number) => Math.acos(1 - Math.min(area, 2)) / RAD;

/**
 * The distributions of Johnson et al. (2021), section 3, with the numbers
 * the Python package uses (`lognormalSU`, `rackrf`).
 */
export const SUNLIKE = {
  /** latitude bands, degrees: mean and standard deviation (section 3.1) */
  band: 16,
  spotSigma: 8,
  facSigma: 12,
  /**
   * Spot areas in millionths of a hemisphere (section 3.2): dN/dA is
   * lognormal about 5 x 0.57 with a width parameter of 3.95, cut off below
   * 7.5. The upper cut is ours; the package grid runs to 1000.
   */
  mean: 5 * 0.57,
  width: 3.95,
  minArea: 7.5,
  maxArea: 200,
  /** a facular region has 2.5 times the area of a draw from the spot sizes */
  facArea: 2.5,
  /** facular-to-spot area ratio at solar maximum, half of it around spots (section 3.3) */
  Q: 25,
  /**
   * NOT from the paper. Real spots are a fraction of a degree across and an
   * active star has hundreds of them. So that a few regions can be seen and
   * edited, every radius is multiplied by this.
   */
  magnify: 5.5,
} as const;

/**
 * An active star laid out as in the paper. Every spot sits at the centre of
 * a facular region whose area beyond the spot is Q/2 times the spot's. Lone
 * facular regions are then added until they cover the same area again, so
 * that half the facular area is around spots and the total is Q times the
 * spot area. Latitudes are drawn from the two Gaussian bands, wider for the
 * lone faculae than for spots; longitudes are random.
 *
 * Sizes follow the paper's lognormal distribution, magnified (see SUNLIKE).
 */
export function activeStar(seed: number, spots = 10): Feature[] {
  const rnd = mulberry(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const S = SUNLIKE;
  // dN/dA is lognormal in A, so ln A is normal about ln(mean) + s^2
  const s2 = Math.log(S.width);
  const area = () => {
    for (;;) {
      const A = Math.exp(Math.log(S.mean) + s2 + Math.sqrt(s2) * gauss());
      if (A >= S.minArea && A <= S.maxArea) return A * 1e-6;
    }
  };
  const lat = (sigma: number) => {
    for (;;) {
      const l = (rnd() < 0.5 ? -1 : 1) * S.band + sigma * gauss();
      if (Math.abs(l) < 80) return l;
    }
  };
  const lon = () => wrapLon(rnd() * 360);
  const out: Feature[] = [];
  let around = 0;
  for (let i = 0; i < spots; i++) {
    const r = capRadius(area()) * S.magnify;
    const at = { lon: +lon().toFixed(1), lat: +lat(S.spotSigma).toFixed(1) };
    // the package's rackrf: the region's radius is the spot's times sqrt(Q/2 + 1)
    const rf = r * Math.sqrt(S.Q / 2 + 1);
    around += capArea(rf) - capArea(r);
    out.push({ type: 'fac', r: +rf.toFixed(1), ...at });
    out.push({ type: 'spot', r: +r.toFixed(1), ...at });
  }
  for (let alone = 0; alone < around; ) {
    const r = capRadius(S.facArea * area()) * S.magnify;
    if (alone + capArea(r) / 2 > around) break;
    alone += capArea(r);
    out.push({ type: 'fac', r: +r.toFixed(1), lon: +lon().toFixed(1), lat: +lat(S.facSigma).toFixed(1) });
  }
  return out;
}

/** The experiment the page opens on. */
export const OPENING = 'active';

export const PRESETS: Preset[] = [
  {
    id: 'spot',
    name: 'One spot',
    note: "One spot on the equator. The dip is deepest when the spot is at the centre of the disc.",
    scene: { ...BLANK, features: [{ type: 'spot', r: 10, lon: 180, lat: 0 }], phase: 0.3 },
  },
  {
    id: 'facula',
    name: 'One facular region',
    note: "One facular region and no spots. Its contrast increases towards the limb while its projected area shrinks. For weak fields this flattens the top of the brightening, and for stronger fields it splits it into two peaks.",
    scene: { ...BLANK, features: [{ type: 'fac', r: 18, lon: 180, lat: 0 }], phase: 0.3 },
  },
  {
    id: 'region',
    name: 'Spot in faculae',
    note: "A spot inside a facular region. The dashed lines show the light curve each would give without the other.",
    scene: {
      ...BLANK,
      features: [
        { type: 'fac', r: 22, lon: 180, lat: 15 },
        { type: 'spot', r: 5, lon: 180, lat: 15 },
      ],
      phase: 0.3,
    },
  },
  {
    id: 'active',
    name: 'Active star',
    note: "Spots and facular regions in two latitude bands centred on ±16°, as on the Sun. Every spot is inside a facular region. Other facular regions have no spot and are spread over a wider range of latitude. Switch to Transit: at this inclination the planet crosses both spots and faculae.",
    // The seed and inclination are chosen together. At 74 degrees the central
    // transit chord runs along the middle of the southern band, and with this
    // seed it crosses at least one spot and one facula at every rotation
    // phase, so switching to Transit at any moment shows both. scene.test.ts
    // holds it.
    scene: { ...BLANK, features: activeStar(660), inc: 74 },
  },
  {
    id: 'crossing',
    name: 'Spot-crossing transit',
    note: "A planet transiting across a spot. The spot is darker than the photosphere, so the planet blocks less light while it is in front of it and the light curve bumps upward. The dashed grey line is the same transit on a star with no features.",
    scene: {
      ...BLANK,
      tab: 'transit',
      features: [
        { type: 'spot', r: 9, lon: -18, lat: 0 },
        { type: 'spot', r: 6, lon: 55, lat: 30 },
      ],
      rp: 0.1,
    },
  },
];
