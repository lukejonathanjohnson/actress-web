import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';

export interface Series {
  key: string;
  label: string;
  /** relative flux, 1 = the featureless star */
  values: ArrayLike<number>;
  tone: 'main' | 'spot' | 'fac' | 'ref';
}

export interface CurveHandle {
  /** Move the playhead to a position in [0, 1] along the x axis. */
  setPlayhead(t: number): void;
}

interface Props {
  series: Series[];
  /** true when the last sample wraps round to the first */
  periodic: boolean;
  xLabel: string;
  xTicks: { at: number; label: string; anchor?: 'start' | 'middle' | 'end' }[];
  onScrub(t: number): void;
  /** a figure for the whole curve, shown at the top left of the plot */
  headline?: string;
}

// Tall enough that the curve's column roughly matches the star's.
const H = 320;
// The top margin holds the playhead readout, clear of the curves.
const M = { top: 26, right: 16, bottom: 34, left: 62 };

/** A "nice" step for about `count` ticks across `span`. */
function niceStep(span: number, count: number): number {
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
}

const LightCurve = forwardRef<CurveHandle, Props>(function LightCurve(
  { series, periodic, xLabel, xTicks, onScrub, headline },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<SVGLineElement>(null);
  const dotRef = useRef<SVGCircleElement>(null);
  const readRef = useRef<SVGTextElement>(null);
  const lastT = useRef(0);
  const [width, setWidth] = useState(640);

  useEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => setWidth(Math.max(280, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const plot = useMemo(() => {
    // Deviations from the quiet star. Parts per million until the range gets
    // past a few thousand, then per cent: a transit in ppm is unreadable.
    let lo = 0;
    let hi = 0;
    for (const s of series) {
      for (let i = 0; i < s.values.length; i++) {
        const d = s.values[i] - 1;
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
    }
    // A floor on the range, so numerical dust on a featureless star is not
    // stretched to fill the plot and read as signal.
    const span = Math.max(hi - lo, 4e-4);
    const mid = (hi + lo) / 2;
    lo = mid - span * 0.58;
    hi = mid + span * 0.58;
    const percent = span > 4e-3;
    const unit = percent ? 1e-2 : 1e-6;
    const step = niceStep((hi - lo) / unit, 5);
    const ticks: number[] = [];
    for (let v = Math.ceil(lo / unit / step) * step; v <= hi / unit + 1e-9; v += step) ticks.push(v);
    const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    return { lo, hi, unit, percent, ticks, decimals };
  }, [series]);

  const iw = width - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const X = (t: number) => M.left + t * iw;
  const Y = (v: number) => M.top + (1 - (v - 1 - plot.lo) / (plot.hi - plot.lo)) * ih;

  const paths = useMemo(
    () =>
      series.map((s) => {
        const n = s.values.length;
        const last = periodic ? n : n - 1;
        let d = '';
        for (let i = 0; i <= last; i++) {
          d += `${i ? 'L' : 'M'}${X(i / last).toFixed(1)} ${Y(s.values[i % n]).toFixed(1)}`;
        }
        return d;
      }),
    // X and Y close over width and the y range, which are both listed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [series, periodic, width, plot],
  );

  const main = series[0];
  const place = (t: number) => {
    lastT.current = t;
    if (!main || !lineRef.current) return;
    const n = main.values.length;
    const last = periodic ? n : n - 1;
    const f = Math.min(Math.max(t, 0), 1) * last;
    const i = Math.floor(f);
    const a = main.values[i % n];
    const b = main.values[Math.min(i + 1, periodic ? i + 1 : n - 1) % n];
    const v = a + (b - a) * (f - i);
    const x = X(Math.min(Math.max(t, 0), 1));
    lineRef.current.setAttribute('x1', String(x));
    lineRef.current.setAttribute('x2', String(x));
    dotRef.current!.setAttribute('cx', String(x));
    dotRef.current!.setAttribute('cy', String(Y(v)));
    const d = (v - 1) / plot.unit;
    readRef.current!.textContent =
      `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(plot.percent ? 3 : 0)} ${plot.percent ? '%' : 'ppm'}`;
  };

  useImperativeHandle(ref, () => ({ setPlayhead: place }));
  // Re-place after every render: the scales the playhead was drawn against
  // have just changed under it.
  useEffect(() => place(lastT.current));

  const scrub = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    onScrub(Math.min(Math.max((e.clientX - rect.left - M.left) / iw, 0), 1));
  };

  return (
    <div ref={wrapRef} className="curve">
      <svg
        width={width}
        height={H}
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label="Light curve"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          scrub(e);
        }}
        onPointerMove={(e) => {
          if (e.buttons & 1) scrub(e);
        }}
      >
        {plot.ticks.map((v) => (
          <g key={v}>
            <line
              className={Math.abs(v) < 1e-9 ? 'curve__zero' : 'curve__grid'}
              x1={M.left}
              x2={width - M.right}
              y1={Y(1 + v * plot.unit)}
              y2={Y(1 + v * plot.unit)}
            />
            <text className="curve__tick" x={M.left - 8} y={Y(1 + v * plot.unit)} dy="0.32em" textAnchor="end">
              {Math.abs(v) < 1e-9 ? '0' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(plot.decimals)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t.at} className="curve__tick" x={X(t.at)} y={H - M.bottom + 16} textAnchor={t.anchor ?? 'middle'}>
            {t.label}
          </text>
        ))}
        <text className="curve__axis" x={M.left + iw / 2} y={H - 4} textAnchor="middle">
          {xLabel}
        </text>
        <text
          className="curve__axis"
          transform={`translate(13 ${M.top + ih / 2}) rotate(-90)`}
          textAnchor="middle"
        >
          Δ flux / {plot.percent ? '%' : 'ppm'}
        </text>
        <rect className="curve__frame" x={M.left} y={M.top} width={iw} height={ih} />
        {series.map((s, i) => (
          <path key={s.key} className="curve__line" data-tone={s.tone} d={paths[i]} />
        )).reverse()}
        <line ref={lineRef} className="curve__playhead" y1={M.top} y2={M.top + ih} />
        <circle ref={dotRef} className="curve__dot" r={4.5} />
        {headline && (
          <text className="curve__headline" x={M.left} y={M.top - 9}>
            {headline}
          </text>
        )}
        <text ref={readRef} className="curve__read" x={width - M.right} y={M.top - 9} textAnchor="end" />
      </svg>
      <div className="curve__foot">
        <ul className="curve__legend">
          {series.map((s) => (
            <li key={s.key} data-tone={s.tone}>
              <span aria-hidden="true" />
              {s.label}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
});

export default LightCurve;
