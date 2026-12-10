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

/**
 * An active star: spots that each sit inside a larger facular region, in two
 * latitude belts, plus facular regions with no spot over a slightly wider
 * range of latitude.
 *
 * Longitudes are stratified (one region to each equal slice of the star,
 * jittered within it) and the hemispheres alternate, so the regions are
 * spread round the star instead of clumping by chance. That is what keeps
 * something on the transit chord at every rotation phase.
 *
 * This is a quick stand-in for the look of an active star, not the size and
 * latitude distributions the Python package uses for its published work.
 */
export function activeStar(seed: number, regions = 9, lone = 6): Feature[] {
  const rnd = mulberry(seed);
  const out: Feature[] = [];
  const spread = (i: number, n: number, offset: number) => wrapLon(offset + ((i + 0.15 + 0.7 * rnd()) * 360) / n);
  const start = rnd() * 360;
  for (let i = 0; i < regions; i++) {
    const lat = (i % 2 ? 1 : -1) * (6 + rnd() * 26);
    const lon = spread(i, regions, start);
    const r = 1.5 + 4.5 * rnd() ** 2;
    out.push({ type: 'fac', r: +(r * (2.2 + rnd())).toFixed(1), lon: +lon.toFixed(1), lat: +lat.toFixed(1) });
    out.push({
      type: 'spot',
      r: +r.toFixed(1),
      lon: +wrapLon(lon + (rnd() - 0.5) * r).toFixed(1),
      lat: +(lat + (rnd() - 0.5) * r).toFixed(1),
    });
  }
  const start2 = rnd() * 360;
  for (let i = 0; i < lone; i++) {
    out.push({
      type: 'fac',
      r: +(3 + 6 * rnd()).toFixed(1),
      lon: +spread(i, lone, start2).toFixed(1),
      lat: +((i % 2 ? -1 : 1) * (3 + rnd() * 39)).toFixed(1),
    });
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
    note: "Nine spots, each inside a facular region, in two latitude bands, plus six facular regions on their own. Try changing the inclination, or switch to Transit: at this inclination the planet crosses both spots and faculae.",
    // The seed and inclination are chosen together. At 74 degrees the central
    // transit chord runs through the southern belt, and with this seed it
    // crosses at least one spot and one facula at every rotation phase, so
    // switching to Transit at any moment shows both. scene.test.ts holds it.
    scene: { ...BLANK, features: activeStar(382), inc: 74 },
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
