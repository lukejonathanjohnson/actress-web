import type { Feature, LimbDarkening } from '../kernel';
import { BLANK, LIMITS, clamp, wrapLon, type Scene } from './scene';

const MAX = 256;
const num = (v: number, dp = 2) => String(+v.toFixed(dp));

/**
 * A scene as a URL hash:
 * `v1;t=r;i=70;p=0.25;k=0.1,0,0;s=G2;w=kepler-k;B=100;d=950;f=s,10,0,0|f,18,0,15`.
 * Plain text rather than base64 so a link can be read and edited by hand.
 */
export function encode(s: Scene): string {
  const parts = [
    'v1',
    `t=${s.tab === 'transit' ? 't' : 'r'}`,
    `i=${num(s.inc, 1)}`,
    `p=${num(s.phase, 4)}`,
    `k=${num(s.rp, 3)},${num(s.b)},${num(s.angle, 1)}`,
    `s=${s.setup.star}`,
    `w=${s.setup.band}`,
    `B=${s.setup.field}`,
  ];
  if (s.setup.dT !== null) parts.push(`d=${num(s.setup.dT, 0)}`);
  if (s.features.length) {
    parts.push(
      'f=' +
        s.features
          .map((f) => `${f.type === 'spot' ? 's' : 'f'},${num(f.r)},${num(f.lon)},${num(f.lat)}`)
          .join('|'),
    );
  }
  return parts.join(';');
}

/** Returns null for anything that is not a v1 scene; clamps what it accepts. */
export function decode(hash: string): Scene | null {
  const raw = decodeURIComponent(hash.replace(/^#/, ''));
  if (!raw.startsWith('v1')) return null;
  const s: Scene = { ...BLANK, features: [], setup: { ...BLANK.setup } };
  for (const part of raw.split(';').slice(1)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq);
    const val = part.slice(eq + 1);
    const n = val.split(',').map(Number);
    if (key === 't') s.tab = val === 't' ? 'transit' : 'rotate';
    // star, band and field are checked against the manifest when it loads
    else if (key === 's' && /^[\w-]{1,16}$/.test(val)) s.setup.star = val;
    else if (key === 'w' && /^[\w-]{1,24}$/.test(val)) s.setup.band = val;
    else if (key === 'B' && Number.isFinite(n[0])) s.setup.field = n[0];
    else if (key === 'd' && Number.isFinite(n[0])) s.setup.dT = Math.max(0, n[0]);
    else if (key === 'i' && Number.isFinite(n[0])) s.inc = clamp(n[0], LIMITS.inc);
    else if (key === 'p' && Number.isFinite(n[0])) s.phase = ((n[0] % 1) + 1) % 1;
    else if (key === 'k' && n.length === 3 && n.every(Number.isFinite)) {
      s.rp = clamp(n[0], LIMITS.rp);
      s.b = clamp(n[1], LIMITS.b);
      s.angle = clamp(n[2], LIMITS.angle);
    } else if (key === 'f') {
      for (const item of val.split('|').slice(0, MAX)) {
        const [kind, ...rest] = item.split(',');
        const [r, lon, lat] = rest.map(Number);
        if ((kind !== 's' && kind !== 'f') || ![r, lon, lat].every(Number.isFinite)) continue;
        const f: Feature = {
          type: kind === 's' ? 'spot' : 'fac',
          r: clamp(r, LIMITS.r),
          lon: wrapLon(lon),
          lat: clamp(lat, [-90, 90]),
        };
        s.features.push(f);
      }
    }
  }
  return s;
}

/**
 * The scene as a script for the Python package. `rot` and the sign of the
 * phase follow `stellarmodel`, which centres the disc on longitude `-rot`.
 */
export function toPython(s: Scene, ld: LimbDarkening): string {
  const coeffs = (c: readonly number[]) =>
    `[${c[0].toExponential(6)}, ${c.slice(1).map((v) => v.toFixed(6)).join(', ')}]`;
  const lines = [
    'import actress as ac',
    '',
    '# pass every list explicitly: the defaults are shared between instances',
    'sim = ac.Simulator(faculae=[], spots=[], fac_strips=[], spot_strips=[])',
    ...s.features.map(
      (f) => `sim.addfeature(${num(f.r)}, ${num(f.lon)}, ${num(f.lat)}, '${f.type}')`,
    ),
    '',
  ];
  // Without this the package would use its own built-in G2 coefficients.
  lines.splice(
    4,
    0,
    `# ${s.setup.star}, band ${s.setup.band}, ${s.setup.field} G faculae; I0 in arbitrary units`,
    'sim.setld({',
    `    'phot': ${coeffs(ld.phot)},`,
    `    'spot': ${coeffs(ld.spot)},`,
    `    'fac': ${coeffs(ld.fac)},`,
    "    'func': ac.nonlin3,",
    '})',
  );
  if (s.tab === 'transit') {
    lines.push(
      `lc = sim.transit_lc(${num(s.rp, 3)}, N=101, rot=${num(s.phase * 360, 1)}, inc=${num(s.inc, 1)}, b=${num(s.b)}, angle=${num(s.angle, 1)})`,
    );
  } else {
    lines.push(`lc = sim.rotate_lc(inc=${num(s.inc, 1)}, N=90)`);
  }
  return lines.join('\n') + '\n';
}
