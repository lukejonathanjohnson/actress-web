import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Surface,
  discFill,
  rotationCurves,
  transitCurve,
  transitPositions,
  unit,
  unproject,
  view,
  type Feature,
} from '../kernel';
import { BLANK, LIMITS, OPENING, PRESETS, activeStar, clamp, wrapLon, type Scene, type Tab } from '../lib/scene';
import { decode, encode, toPython } from '../lib/share';
import {
  derive,
  placeholder,
  loadManifest,
  loadStar,
  tint,
  type Derived,
  type Manifest,
  type Setup,
} from '../lib/spectra';
import LightCurve, { type CurveHandle, type Series } from './LightCurve';
import StarView, { MAX_FEATURES, type StarHandle } from './StarView';

/** Seconds per rotation, and per transit, at 1x. */
const PERIOD = 14;
const N_TRANSIT = 161;
const STORE_KEY = 'actress:scene';
const OPEN = PRESETS.find((p) => p.id === OPENING) ?? PRESETS[0];
/** Disc radius as a fraction of the canvas half-width. Transit needs room for the chord. */
const SCALE: Record<Tab, number> = { rotate: 0.8, transit: 0.6 };

/*
 * Two grids: the fine one matches the Python to a few parts in 1e5 and is
 * what the tests run against; the coarse one is a quarter of the cells and is
 * used only while something is being dragged, where its ~1% error on the
 * signal is invisible and the curve has to keep up with the pointer.
 */
let grids: { fine: Surface; coarse: Surface; blank: Surface } | null = null;
const getGrids = () => (grids ??= { fine: new Surface(720), coarse: new Surface(360), blank: new Surface(90) });

const fmt = (v: number, dp = 1) => v.toFixed(dp);
const pct = (v: number) => (v * 100 < 0.1 && v > 0 ? '<0.1' : (v * 100).toFixed(1));
/** Long enough to read: a base of five seconds plus one for every 14 characters. */
const toastSeconds = (text: string) => Math.round(5 + text.length / 14);

/** While the star turns, the disc-coverage readout is refreshed every this many frames. */
const DISC_EVERY = 6;

/** Index of the grid wavelength nearest to one in nm. */
function nearest(m: Manifest, nm: number): number {
  let best = 0;
  for (let i = 1; i < m.wavelengths.length; i++) {
    if (Math.abs(m.wavelengths[i] - nm) < Math.abs(m.wavelengths[best] - nm)) best = i;
  }
  return best;
}

function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  dp?: number;
  onChange(v: number): void;
}) {
  return (
    <label className="slider">
      <span className="slider__label">{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <output className="slider__value">
        {fmt(props.value, props.dp ?? 1)}
        {props.unit}
      </output>
    </label>
  );
}

export default function Instrument() {
  const [scene, setScene] = useState<Scene>(OPEN.scene);
  const [selected, setSelected] = useState(-1);
  const [playing, setPlaying] = useState(true);
  const [fine, setFine] = useState(true);
  const [gain, setGain] = useState(true);
  const [grid, setGrid] = useState(true);
  const [split, setSplit] = useState(true);
  const [note, setNote] = useState(OPEN.note);
  /** bumped on every experiment, so picking the same one again restarts its caption */
  const [noteKey, setNoteKey] = useState(0);
  const [copied, setCopied] = useState('');
  /** the region list shows one line until opened */
  const [listOpen, setListOpen] = useState(false);
  /** how many regions the closed list is hiding */
  const [hidden, setHidden] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  /** the drag hint on the star goes away once the star has been touched */
  const [touched, setTouched] = useState(false);
  const [ready, setReady] = useState(false);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [spectra, setSpectra] = useState<{ id: string; data: Float32Array } | null>(null);
  const [dataError, setDataError] = useState('');

  const starRef = useRef<StarHandle>(null);
  const curveRef = useRef<CurveHandle>(null);
  const hudRef = useRef<HTMLSpanElement>(null);
  /** Rotation phase and transit progress live here, not in state: they move every frame. */
  const phaseRef = useRef(scene.phase);
  const transitRef = useRef(0);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const holdRef = useRef(false);
  const fineTimer = useRef(0);

  const { tab, features, inc, rp, b, angle, setup } = scene;

  // ---- star, passband and the coefficients they give ---------------------

  useEffect(() => {
    loadManifest().then(setManifest, (e) => setDataError(String(e)));
  }, []);

  const starMeta = manifest?.stars.find((s) => s.id === setup.star);

  // A link can name a star or band this build does not have.
  useEffect(() => {
    if (!manifest) return;
    const okStar = manifest.stars.some((s) => s.id === setup.star);
    const okBand = setup.band.startsWith('n') || manifest.bands.some((x) => x.id === setup.band);
    const okField = manifest.fields.includes(setup.field);
    if (okStar && okBand && okField) return;
    setScene((s) => ({
      ...s,
      setup: {
        star: okStar ? s.setup.star : 'G2',
        band: okBand ? s.setup.band : manifest.bands[0].id,
        field: okField ? s.setup.field : manifest.fields[0],
        dT: okStar ? s.setup.dT : null,
      },
    }));
  }, [manifest, setup]);

  useEffect(() => {
    if (!starMeta) return;
    let live = true;
    loadStar(starMeta).then(
      (data) => live && setSpectra({ id: starMeta.id, data }),
      (e) => live && setDataError(String(e)),
    );
    return () => {
      live = false;
    };
  }, [starMeta]);

  // Until a star's spectra arrive, keep showing the previous coefficients
  // rather than flashing to a different star and back.
  const lastDerived = useRef<Derived>(placeholder());
  const hasData = useRef(false);
  const derived = useMemo(() => {
    if (manifest && starMeta && spectra?.id === starMeta.id) {
      hasData.current = true;
      return (lastDerived.current = derive(manifest, starMeta, spectra.data, setup));
    }
    return lastDerived.current;
  }, [manifest, starMeta, spectra, setup]);
  const loading = spectra?.id !== setup.star && !dataError;
  const ld = derived.ld;
  const ldRef = useRef(ld);
  ldRef.current = ld;
  const tintRef = useRef<[number, number, number]>([1, 1, 1]);
  tintRef.current = tint(derived.tphot);

  /** Any edit drops to the coarse grid, and a pause restores the fine one. */
  const edit = useCallback((fn: (s: Scene) => Scene) => {
    setScene(fn);
    setFine(false);
    window.clearTimeout(fineTimer.current);
    fineTimer.current = window.setTimeout(() => setFine(true), 180);
  }, []);

  // The address bar stays clean. A scene only goes into a URL when the
  // reader asks for a link ("Copy link to this star"); a link that is opened
  // is read once and then removed from the address bar. Writing every change
  // to the URL made it hundreds of characters long after a few edits.
  //
  // So that a reload does not throw the work away, the scene is also kept in
  // sessionStorage, which lasts for the tab. A link always wins over it.
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = sessionStorage.getItem(STORE_KEY);
    } catch {
      /* storage can be blocked; the page works without it */
    }
    const fromLink = decode(window.location.hash);
    const start = fromLink ?? (stored ? decode(stored) : null);
    if (start) {
      setScene(start);
      phaseRef.current = start.phase;
      setNote('');
    }
    if (window.location.hash) history.replaceState(null, '', window.location.pathname + window.location.search);
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready || !fine) return;
    const id = window.setTimeout(() => {
      try {
        sessionStorage.setItem(STORE_KEY, encode({ ...scene, phase: phaseRef.current }));
      } catch {
        /* see above */
      }
    }, 300);
    return () => window.clearTimeout(id);
  }, [scene, fine, ready]);

  const surface = useMemo(() => {
    if (!ready) return null;
    const g = getGrids();
    const s = fine ? g.fine : g.coarse;
    s.paint(features);
    // a fresh object each time, so everything downstream recomputes
    return { s };
  }, [features, fine, ready]);

  const surfaceRef = useRef(surface);
  surfaceRef.current = surface;
  const discRef = useRef<HTMLElement>(null);
  const discKey = useRef<{ surf: object | null; phase: number; inc: number; frame: number }>({
    surf: null,
    phase: -1,
    inc: -1,
    frame: 0,
  });

  const rotation = useMemo(() => {
    if (!surface || tab !== 'rotate') return null;
    const n = fine ? 180 : 120;
    const c = rotationCurves(surface.s, ld, inc, n);
    // The kernel samples sub-observer longitude 0 to 360 as rotate_lc does.
    // On screen the star turns left to right, which is that longitude
    // falling, so time runs through the samples backwards.
    const flip = (a: Float64Array) => Float64Array.from(a, (_, i) => a[(n - i) % n]);
    return { both: flip(c.both), spotonly: flip(c.spotonly), faconly: flip(c.faconly) };
  }, [surface, inc, tab, fine, ld]);

  const chord = useMemo(() => {
    // transitPositions is in the Python's mirrored array frame; flip x into
    // this one, and reverse so the planet crosses left to right.
    return transitPositions(b, angle, N_TRANSIT)
      .map(([x, y]) => [-x, y] as [number, number])
      .reverse();
  }, [b, angle]);

  const transit = useMemo(() => {
    if (!surface || tab !== 'transit') return null;
    const v = view(-scene.phase * 360, inc);
    return {
      star: transitCurve(surface.s, ld, v, rp, chord, 'both', fine ? 14 : 8),
      quiet: transitCurve(getGrids().blank, ld, v, rp, chord, 'both', fine ? 14 : 8),
    };
  }, [surface, tab, scene.phase, inc, rp, chord, fine, ld]);

  const series: Series[] = useMemo(() => {
    // nothing is plotted from the placeholder coefficients
    if (!hasData.current) return [];
    if (rotation) {
      const out: Series[] = [{ key: 'both', label: 'Spots + faculae', values: rotation.both, tone: 'main' }];
      if (split) {
        out.push({ key: 'spot', label: 'Spots only', values: rotation.spotonly, tone: 'spot' });
        out.push({ key: 'fac', label: 'Faculae only', values: rotation.faconly, tone: 'fac' });
      }
      return out;
    }
    if (transit) {
      return [
        { key: 'star', label: 'This star', values: transit.star, tone: 'main' },
        { key: 'quiet', label: 'Featureless star', values: transit.quiet, tone: 'ref' },
      ];
    }
    return [];
  }, [rotation, transit, split]);

  const stats = useMemo(() => {
    if (!surface) return null;
    const fill = surface.s.fill();
    let lo = Infinity;
    let hi = -Infinity;
    const main = rotation?.both ?? transit?.star;
    if (main) {
      for (const v of main) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    return { fill, range: main ? hi - lo : 0 };
  }, [surface, rotation, transit]);

  // ---- drawing -----------------------------------------------------------

  const paintFrame = useCallback(() => {
    const s = sceneRef.current;
    const star = starRef.current;
    if (!star) return;
    const lon0 = -phaseRef.current * 360;
    let planet = null;
    let line: [number, number, number, number] | null = null;
    if (s.tab === 'transit') {
      const pts = chordRef.current;
      const f = transitRef.current * (pts.length - 1);
      const i = Math.min(Math.floor(f), pts.length - 2);
      const t = f - i;
      planet = {
        x: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
        y: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t,
        r: s.rp,
      };
      const a = pts[0];
      const z = pts[pts.length - 1];
      line = [a[0], a[1], z[0], z[1]];
    }
    star.draw({
      features: s.features,
      ld: ldRef.current,
      tint: tintRef.current,
      selected: selRef.current,
      lon0,
      inc: s.inc,
      scale: SCALE[s.tab],
      gain: gainRef.current ? 6 : 1,
      grid: gridRef.current,
      planet,
      chord: line,
    });
    curveRef.current?.setPlayhead(s.tab === 'transit' ? transitRef.current : phaseRef.current);
    if (hudRef.current) {
      hudRef.current.textContent =
        s.tab === 'transit'
          ? `rot ${Math.round(phaseRef.current * 360) % 360}°  i ${fmt(s.inc, 0)}°`
          : `phase ${phaseRef.current.toFixed(3)}  i ${fmt(s.inc, 0)}°`;
    }

    // Coverage of the visible disc. It walks every painted cell, so while the
    // star is turning it is refreshed every few frames, which is as fast as
    // a number can be read. Whenever the star is not turning (paused, being
    // dragged, or in transit mode) the first stale frame recomputes it, so a
    // paused readout is always exact for the frame on screen.
    const surf = surfaceRef.current;
    const el = discRef.current;
    if (surf && el) {
      const last = discKey.current;
      const stale = last.surf !== surf || last.phase !== phaseRef.current || last.inc !== s.inc;
      const turning = playRef.current && !holdRef.current && s.tab === 'rotate';
      discKey.current.frame++;
      if (stale && (!turning || last.frame % DISC_EVERY === 0)) {
        const d = discFill(surf.s, view(lon0, s.inc));
        el.textContent = `spots ${pct(d.spot)}% · faculae ${pct(d.fac)}%`;
        discKey.current = { surf, phase: phaseRef.current, inc: s.inc, frame: last.frame };
      }
    }
  }, []);

  const chordRef = useRef(chord);
  chordRef.current = chord;
  const selRef = useRef(selected);
  selRef.current = selected;
  const gainRef = useRef(gain);
  gainRef.current = gain;
  const gridRef = useRef(grid);
  gridRef.current = grid;
  const playRef = useRef(playing);
  playRef.current = playing;

  // One loop for the life of the component. It always paints: the frame is a
  // single full-screen triangle, and painting unconditionally removes a whole
  // class of "forgot to mark it dirty" bugs.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduce.matches) setPlaying(false);
    const tick = (now: number) => {
      // A frame's timestamp is when the frame began, which can be just before
      // the performance.now() the loop was started with: never step backwards.
      const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
      last = now;
      if (playRef.current && !holdRef.current) {
        if (sceneRef.current.tab === 'transit') {
          transitRef.current = (transitRef.current + dt / (PERIOD * 0.6)) % 1;
        } else {
          phaseRef.current = (phaseRef.current + dt / PERIOD) % 1;
        }
      }
      paintFrame();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [paintFrame]);

  // ---- pointer on the star ----------------------------------------------

  const drag = useRef<{ kind: 'feature' | 'turn'; x: number; y: number; moved: boolean } | null>(null);

  const hit = (X: number, Y: number): number => {
    const s = sceneRef.current;
    const p = unproject(view(-phaseRef.current * 360, s.inc), X, Y);
    if (!p) return -1;
    const [px, py, pz] = unit(p.lon, p.lat);
    // spots sit on top of faculae, so they win; among equals, the smallest
    let best = -1;
    for (let i = 0; i < s.features.length; i++) {
      const f = s.features[i];
      const [fx, fy, fz] = unit(f.lon, f.lat);
      if (px * fx + py * fy + pz * fz < Math.cos((f.r * Math.PI) / 180)) continue;
      const cur = best < 0 ? null : s.features[best];
      if (!cur || (f.type === 'spot' && cur.type !== 'spot') || (f.type === cur.type && f.r < cur.r)) best = i;
    }
    return best;
  };

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const [X, Y] = starRef.current!.toDisc(e.clientX, e.clientY, SCALE[sceneRef.current.tab]);
    const i = hit(X, Y);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is a nicety here */
    }
    holdRef.current = true;
    setSelected(i);
    drag.current = { kind: i >= 0 ? 'feature' : 'turn', x: X, y: Y, moved: false };
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const s = sceneRef.current;
    const [X, Y] = starRef.current!.toDisc(e.clientX, e.clientY, SCALE[s.tab]);
    if (!d.moved && Math.hypot(X - d.x, Y - d.y) < 0.012) return;
    d.moved = true;
    if (d.kind === 'feature') {
      const p = unproject(view(-phaseRef.current * 360, s.inc), X, Y);
      if (!p) return;
      const i = selRef.current;
      edit((sc) => ({
        ...sc,
        features: sc.features.map((f, k) =>
          k === i ? { ...f, lon: +wrapLon(p.lon).toFixed(2), lat: +p.lat.toFixed(2) } : f,
        ),
      }));
    } else {
      // Dragging right carries the surface right, which is the phase
      // advancing; dragging up tips the star the same way.
      phaseRef.current = (((phaseRef.current + (X - d.x) / (2 * Math.PI)) % 1) + 1) % 1;
      const nextInc = clamp(s.inc - ((Y - d.y) * 180) / Math.PI, LIMITS.inc);
      d.x = X;
      d.y = Y;
      edit((sc) => ({ ...sc, inc: +nextInc.toFixed(1), phase: phaseRef.current }));
    }
  };

  const onUp = () => {
    drag.current = null;
    holdRef.current = false;
  };

  // ---- actions -----------------------------------------------------------

  const add = (type: Feature['type']) => {
    if (features.length >= MAX_FEATURES) return;
    // at the centre of the disc as it is now, so the new feature is in view
    const c = unproject(view(-phaseRef.current * 360, inc), 0, 0)!;
    const f: Feature = {
      type,
      r: type === 'spot' ? 6 : 14,
      lon: +wrapLon(c.lon).toFixed(1),
      lat: +c.lat.toFixed(1),
    };
    edit((s) => ({ ...s, features: [...s.features, f] }));
    setSelected(features.length);
    setNote('');
  };

  const patch = (i: number, p: Partial<Feature>) =>
    edit((s) => ({ ...s, features: s.features.map((f, k) => (k === i ? { ...f, ...p } : f)) }));

  const remove = useCallback(
    (i: number) => {
      edit((s) => ({ ...s, features: s.features.filter((_, k) => k !== i) }));
      setSelected(-1);
    },
    [edit],
  );

  const load = (s: Scene, text: string) => {
    phaseRef.current = s.phase;
    transitRef.current = 0;
    setScene(s);
    setSelected(-1);
    setNote(text);
    setNoteKey((k) => k + 1);
    // The caption appears on the star. On a phone the experiment buttons are
    // a screen below it, so bring the star back into view to be read.
    if (text) stageRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    setPlaying(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  };

  const setTab = (next: Tab) => {
    transitRef.current = 0;
    setScene((s) => ({ ...s, tab: next, phase: phaseRef.current }));
  };

  const copy = async (what: 'link' | 'python') => {
    const current = { ...scene, phase: phaseRef.current };
    const text =
      what === 'link'
        ? `${location.origin}${location.pathname}#${encode(current)}`
        : toPython(current, ld);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setCopied('failed');
    }
    window.setTimeout(() => setCopied(''), 1600);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, button, a')) return;
      if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selRef.current >= 0) {
        e.preventDefault();
        remove(selRef.current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [remove]);

  // Count the regions that fall below the first line of the list. Measured,
  // not estimated: it depends on the column width and on each label's length.
  useEffect(() => {
    const ul = listRef.current;
    if (!ul) {
      setHidden(0);
      return;
    }
    const measure = () => {
      const items = Array.from(ul.children) as HTMLElement[];
      const top = items[0]?.offsetTop ?? 0;
      setHidden(items.filter((li) => li.offsetTop > top + 2).length);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ul);
    return () => ro.disconnect();
  }, [features, listOpen]);

  const setSetup = (p: Partial<Setup>) => edit((s) => ({ ...s, setup: { ...s.setup, ...p } }));
  const mono = setup.band.startsWith('n');
  const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%`;
  const sel = selected >= 0 ? features[selected] : undefined;
  const range = stats?.range ?? 0;

  // Controls drawn over the star must not start a drag of the star beneath them.
  const stop = (e: React.PointerEvent) => e.stopPropagation();

  /*
   * Two columns, by subject. The left is the surface: the picture of the
   * star, how it is viewed, and the regions on it. The right is the light:
   * the curve, the planet that crosses it, and the star and passband that set
   * the intensities. On a narrow screen the four blocks interleave (star,
   * curve, regions, the rest) so the picture and the curve stay together.
   */
  return (
    <div className="rig">
      <div className="col">
        <section className="blk blk--star" aria-label="Star">
          <div
            ref={stageRef}
            className="star__stage"
            onPointerDown={(e) => {
              setTouched(true);
              onDown(e);
            }}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            <StarView
              ref={starRef}
              label={`Model star with ${features.length} active region${features.length === 1 ? '' : 's'}`}
            />
            <span ref={hudRef} className="star__hud" />
            <div className="star__opts" onPointerDown={stop}>
              <button
                type="button"
                className="chip"
                aria-pressed={gain}
                title="Exaggerate the contrast of faculae six-fold. This changes the picture only, never the light curve."
                onClick={() => setGain((g) => !g)}
              >
                Boost faculae ×6
              </button>
              <button
                type="button"
                className="chip"
                aria-pressed={grid}
                title="Lines of latitude and longitude every 30°"
                onClick={() => setGrid((g) => !g)}
              >
                Graticule
              </button>
            </div>
            <button
              type="button"
              className="btn btn--play star__play"
              onPointerDown={stop}
              onClick={() => setPlaying((p) => !p)}
              aria-pressed={playing}
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <span className="star__hint" data-seen={touched || !!note || undefined}>
              drag a region to move it · drag the star to turn it
            </span>
            {note && (
              // The caption for an experiment. It times itself out: the bar's
              // CSS animation is the clock, and its end dismisses the box, so
              // hovering (which pauses the animation) pauses the countdown too.
              <div
                key={noteKey}
                className="toast"
                role="status"
                onPointerDown={stop}
                style={{ '--toast-time': `${toastSeconds(note)}s` } as React.CSSProperties}
              >
                <button type="button" className="toast__x" aria-label="Dismiss" onClick={() => setNote('')}>
                  ×
                </button>
                <p>{note}</p>
                <span className="toast__bar" onAnimationEnd={() => setNote('')} />
              </div>
            )}
          </div>
          <div className="star__view">
            <Slider
              label="Inclination"
              value={inc}
              min={0}
              max={180}
              step={1}
              unit="°"
              dp={0}
              onChange={(v) => edit((s) => ({ ...s, inc: v }))}
            />
            {tab === 'transit' && (
              <Slider
                label="Star rotation"
                value={scene.phase * 360}
                min={0}
                max={359}
                step={1}
                unit="°"
                dp={0}
                onChange={(v) => {
                  phaseRef.current = v / 360;
                  edit((s) => ({ ...s, phase: v / 360 }));
                }}
              />
            )}
          </div>
        </section>

        <section className="blk blk--surface" aria-label="Active regions and experiments">
          <fieldset className="group">
            <legend>Active regions ({features.length})</legend>
            <div className="regions__bar">
              <button type="button" className="btn" onClick={() => add('spot')}>
                + Spot
              </button>
              <button type="button" className="btn" onClick={() => add('fac')}>
                + Facula
              </button>
              <button
                type="button"
                className="btn btn--quiet"
                onClick={() => load({ ...scene, features: [] }, '')}
                disabled={!features.length}
              >
                Clear
              </button>
            </div>
            <dl className="cover">
              <div>
                <dt>Of the whole surface</dt>
                <dd>
                  spots {pct(stats?.fill.spot ?? 0)}% · faculae {pct(stats?.fill.fac ?? 0)}%
                </dd>
              </div>
              <div>
                <dt>On the disc now</dt>
                {/* written from the frame loop; React never gives it children */}
                <dd ref={discRef} />
              </div>
            </dl>
            {features.length === 0 && <p className="group__empty">None yet.</p>}
            {features.length > 0 && (
              <div className="regions__row">
                <ul ref={listRef} className="regions" data-open={listOpen || undefined}>
                  {features.map((f, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        className="region"
                        data-type={f.type}
                        aria-pressed={i === selected}
                        onClick={() => setSelected(i === selected ? -1 : i)}
                      >
                        {f.type === 'spot' ? 'Spot' : 'Facula'} {fmt(f.r)}°
                      </button>
                    </li>
                  ))}
                </ul>
                {(hidden > 0 || listOpen) && (
                  <button
                    type="button"
                    className="regions__more"
                    aria-expanded={listOpen}
                    title={listOpen ? 'Show one line' : 'Show every region'}
                    onClick={() => setListOpen((o) => !o)}
                  >
                    {listOpen ? '−' : `+${hidden}`}
                  </button>
                )}
              </div>
            )}
            {sel && (
              <div className="editor">
                <Slider label="Radius" value={sel.r} min={LIMITS.r[0]} max={LIMITS.r[1]} step={0.5} unit="°" onChange={(v) => patch(selected, { r: v })} />
                <Slider label="Latitude" value={sel.lat} min={-90} max={90} step={0.5} unit="°" onChange={(v) => patch(selected, { lat: v })} />
                <Slider label="Longitude" value={sel.lon} min={-180} max={180} step={0.5} unit="°" onChange={(v) => patch(selected, { lon: v })} />
                <div className="editor__row">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => patch(selected, { type: sel.type === 'spot' ? 'fac' : 'spot' })}
                  >
                    Make it a {sel.type === 'spot' ? 'facula' : 'spot'}
                  </button>
                  <button type="button" className="btn btn--quiet" onClick={() => remove(selected)}>
                    Delete
                  </button>
                </div>
              </div>
            )}
          </fieldset>

          <fieldset className="group">
            <legend>Experiments</legend>
            <div className="presets">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="btn"
                  // an experiment sets the surface and the view, not the star
                  onClick={() => load({ ...p.scene, setup: scene.setup }, p.note)}
                >
                  {p.name}
                </button>
              ))}
              <button
                type="button"
                className="btn"
                onClick={() =>
                  load(
                    {
                      ...BLANK,
                      features: activeStar(Math.floor(Math.random() * 1e6)),
                      inc: scene.inc,
                      tab: scene.tab,
                      setup: scene.setup,
                    },
                    '',
                  )
                }
              >
                Random star
              </button>
            </div>
          </fieldset>
        </section>
      </div>

      <div className="col">
        <section className="blk blk--curve" aria-label="Light curve">
          <div className="tabs" role="tablist" aria-label="Mode">
            {(['rotate', 'transit'] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className="tab" onClick={() => setTab(t)}>
                {t === 'rotate' ? 'Rotation' : 'Transit'}
              </button>
            ))}
            {tab === 'rotate' && (
              <label className="tabs__opt">
                <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} /> show spots-only
                and faculae-only curves
              </label>
            )}
          </div>

          <LightCurve
            ref={curveRef}
            series={series}
            periodic={tab === 'rotate'}
            xLabel={tab === 'rotate' ? 'Rotation phase' : 'Planet position along the chord'}
            xTicks={
              tab === 'rotate'
                ? [0, 0.25, 0.5, 0.75, 1].map((at) => ({ at, label: at.toFixed(2) }))
                : [
                    { at: 0, label: 'ingress side', anchor: 'start' as const },
                    { at: 0.5, label: 'mid' },
                    { at: 1, label: 'egress side', anchor: 'end' as const },
                  ]
            }
            onScrub={(t) => {
              setPlaying(false);
              if (tab === 'rotate') phaseRef.current = t % 1;
              else transitRef.current = t;
            }}
            headline={`${tab === 'rotate' ? 'peak to peak' : 'depth'} ${
              range > 4e-3 ? `${(range * 100).toFixed(3)} %` : `${(range * 1e6).toFixed(0)} ppm`
            }`}
          />
        </section>

        <section className="blk blk--light" aria-label="Planet, star and passband">
          {tab === 'transit' && (
            <fieldset className="group">
              <legend>Planet</legend>
              <Slider
                label="Radius ratio"
                value={rp}
                min={LIMITS.rp[0]}
                max={LIMITS.rp[1]}
                step={0.005}
                dp={3}
                onChange={(v) => edit((s) => ({ ...s, rp: v }))}
              />
              <Slider
                label="Impact parameter"
                value={b}
                min={LIMITS.b[0]}
                max={LIMITS.b[1]}
                step={0.01}
                dp={2}
                onChange={(v) => edit((s) => ({ ...s, b: v }))}
              />
              <Slider
                label="Chord angle"
                value={angle}
                min={LIMITS.angle[0]}
                max={LIMITS.angle[1]}
                step={1}
                unit="°"
                dp={0}
                onChange={(v) => edit((s) => ({ ...s, angle: v }))}
              />
            </fieldset>
          )}

          <fieldset className="group">
            <legend>Star and passband</legend>
            <label className="pick">
              <span className="slider__label">Star</span>
              <select value={setup.star} onChange={(e) => setSetup({ star: e.target.value, dT: null })}>
                {manifest?.stars.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} · {s.teff[0]} K
                  </option>
                ))}
              </select>
            </label>
            {manifest && (
              <>
                <label className="pick">
                  <span className="slider__label">Passband</span>
                  <select
                    value={mono ? 'mono' : setup.band}
                    onChange={(e) =>
                      setSetup({ band: e.target.value === 'mono' ? `n${nearest(manifest, derived.wavelength)}` : e.target.value })
                    }
                  >
                    {manifest.bands.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label} · {x.mean < 1000 ? `${x.mean.toFixed(0)} nm` : `${(x.mean / 1000).toFixed(2)} µm`}
                      </option>
                    ))}
                    <option value="mono">Single wavelength…</option>
                  </select>
                </label>
                {mono && (
                  <label className="slider">
                    <span className="slider__label">Wavelength</span>
                    <input
                      type="range"
                      min={0}
                      max={manifest.wavelengths.length - 1}
                      step={1}
                      value={Number(setup.band.slice(1))}
                      onChange={(e) => setSetup({ band: `n${e.target.value}` })}
                    />
                    <output className="slider__value">
                      {derived.wavelength < 1000
                        ? `${derived.wavelength.toFixed(0)} nm`
                        : `${(derived.wavelength / 1000).toFixed(2)} µm`}
                    </output>
                  </label>
                )}
                <div className="pick">
                  <span className="slider__label">Facular field</span>
                  <div className="seg" role="group" aria-label="Facular field">
                    {manifest.fields.map((f) => (
                      <button key={f} type="button" aria-pressed={setup.field === f} onClick={() => setSetup({ field: f })}>
                        {f} G
                      </button>
                    ))}
                  </div>
                </div>
                {starMeta && (
                  <>
                    <Slider
                      label="Spot ΔT"
                      value={derived.dT}
                      min={0}
                      max={starMeta.spotDtMax}
                      step={10}
                      unit=" K"
                      dp={0}
                      onChange={(v) => setSetup({ dT: v })}
                    />
                    <p className="group__hint">
                      Spots at {derived.tspot.toFixed(0)} K on a {derived.tphot.toFixed(0)} K photosphere.{' '}
                      {setup.dT !== null && setup.dT !== starMeta.spotDtDefault && (
                        <>
                          <button type="button" className="link" onClick={() => setSetup({ dT: null })}>
                            Reset to {starMeta.spotDtDefault} K
                          </button>
                          .
                        </>
                      )}
                      {!starMeta.spotDtCalibrated && setup.dT === null && ' This default is extrapolated.'}
                      {derived.spotModel === 'phoenix' && (
                        <em className="warn"> Below 3500 K the spot contrast comes from PHOENIX models.</em>
                      )}
                      {derived.spotModel === 'shifted' && (
                        <em className="warn">
                          {' '}
                          The spot models for this temperature stop at 2.6 µm, so the contrast in this passband is
                          approximate.
                        </em>
                      )}
                    </p>
                  </>
                )}
              </>
            )}
            <dl className="contrast">
              <div>
                <dt>Spot contrast</dt>
                <dd>
                  {signed(derived.contrast.spot[0])} centre · {signed(derived.contrast.spot[1])} limb
                </dd>
              </div>
              <div>
                <dt>Facular contrast</dt>
                <dd>
                  {signed(derived.contrast.fac[0])} centre · {signed(derived.contrast.fac[1])} limb
                </dd>
              </div>
            </dl>
            {loading && <p className="group__hint">Loading spectra…</p>}
            {dataError && <p className="group__hint">Could not load the spectral data ({dataError}).</p>}
          </fieldset>

          <div className="export">
            <button type="button" className="btn" onClick={() => copy('link')}>
              {copied === 'link' ? 'Link copied' : 'Copy link to this star'}
            </button>
            <button type="button" className="btn" onClick={() => copy('python')}>
              {copied === 'python' ? 'Python copied' : 'Copy as Python'}
            </button>
            {copied === 'failed' && <span role="status">Could not reach the clipboard.</span>}
          </div>
        </section>
      </div>
    </div>
  );
}
