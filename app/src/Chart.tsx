import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

/** What a line shows picks its colour: the fixed rate in blue, xSTRK in silver. */
export type Tone = 'fixed' | 'float';

export type Line = {
  tone: Tone;
  /** One for each x of the chart. */
  values: number[];
  /** Fills the area under it. For a chart with one line. */
  filled?: boolean;
  /** Drawn in dashes, for an estimate. */
  dashed?: boolean;
};

/** Round tick step: 1, 2 or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
  const raw = span / count;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

// The plot is drawn in a 1000 x 1000 box stretched to the frame; lines keep their width.
const W = 1000;
const H = 1000;

/** Lines over a shared x axis, read with a finger, the pointer or the arrow keys. */
export function Chart(props: {
  xs: number[];
  lines: Line[];
  /** What it shows, for a screen reader. */
  label: string;
  /** What to say for one point. */
  tip: (i: number) => ReactNode;
  /** The same in words. */
  say: (i: number) => string;
  /** The text at the left and right end of the x axis. */
  ends: [string, string];
  /** Text for a value on the y axis, with the decimals its step needs. */
  yText?: (value: number, decimals: number) => string;
  /** A level to compare with. */
  level?: { value: number; label: string } | null;
  /** A place on the first line to point out. */
  mark?: { x: number; value: number; label: string } | null;
  /** Keeps a flat line from filling the frame with noise, as a share of its value. */
  leastSpan?: number;
  stale?: boolean;
  low?: boolean;
}) {
  const { xs, lines, level = null, mark = null, leastSpan = 0.002 } = props;
  const [at, setAt] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const last = xs.length - 1;

  const all = [...lines.flatMap((l) => l.values), ...(level ? [level.value] : []), ...(mark ? [mark.value] : [])];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const minSpan = Math.max(Math.abs(hi) * leastSpan, 0.0002);
  if (hi - lo < minSpan) {
    const mid = (hi + lo) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  const step = niceStep(hi - lo, 3);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
  const places = Math.min(6, Math.ceil(-Math.log10(step) - 1e-9));
  const yText = props.yText ?? ((v: number, decimals: number) => v.toFixed(decimals));

  const x = (v: number) => ((v - xs[0]) / Math.max(1e-9, xs[last] - xs[0])) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const pathOf = (values: number[]) => values.map((v, i) => `${i ? 'L' : 'M'}${x(xs[i]).toFixed(1)},${y(v).toFixed(1)}`).join('');

  // The first and last points sit on the corners of the area.
  const focus = Math.min(at ?? last, last);
  const fx = (x(xs[focus]) / W) * 100;

  function pick(e: PointerEvent<HTMLDivElement>) {
    const box = plot.current?.getBoundingClientRect();
    if (!box) return;
    const wanted = xs[0] + ((e.clientX - box.left) / box.width) * (xs[last] - xs[0]);
    let best = 0;
    for (let i = 1; i <= last; i++) if (Math.abs(xs[i] - wanted) < Math.abs(xs[best] - wanted)) best = i;
    setAt(best);
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setAt(Math.max(0, Math.min(last, focus + (e.key === 'ArrowLeft' ? -1 : 1))));
    } else if (e.key === 'Escape') setAt(null);
  }

  return (
    <figure className={['chart', props.stale && 'stale', props.low && 'low'].filter(Boolean).join(' ')}>
      <div className="chart-frame">
        <div className="y-ticks" aria-hidden="true">
          {ticks.map((v) => (
            <span key={v} style={{ top: `${(y(v) / H) * 100}%` }}>
              {yText(v, Math.max(0, places))}
            </span>
          ))}
        </div>
        <div
          className="plot"
          ref={plot}
          tabIndex={0}
          role="img"
          aria-label={`${props.label} Use the arrow keys to read values.`}
          onPointerMove={pick}
          onPointerDown={pick}
          // A finger lifts to look at what it pointed at, so that reading stays until the next touch elsewhere.
          onPointerLeave={(e) => e.pointerType === 'mouse' && setAt(null)}
          onKeyDown={onKey}
          onBlur={() => setAt(null)}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            {ticks.map((v) => (
              <line key={v} className="gridline" x1="0" x2={W} y1={y(v)} y2={y(v)} />
            ))}
            {level && <line className="ref-line" x1="0" x2={W} y1={y(level.value)} y2={y(level.value)} />}
            {lines.map((l) => l.filled && <path key={l.tone} className={`line-area ${l.tone}`} d={`${pathOf(l.values)}L${W},${H}L0,${H}Z`} />)}
            {lines.map((l) => (
              <path key={l.tone} className={`line ${l.tone}${l.dashed ? ' dashed' : ''}`} d={pathOf(l.values)} />
            ))}
            {at !== null && <line className="cross" x1={x(xs[focus])} x2={x(xs[focus])} y1="0" y2={H} />}
          </svg>
          {mark && at === null && (
            <span className="chart-mark" style={{ left: `${(x(mark.x) / W) * 100}%`, top: `${(y(mark.value) / H) * 100}%` }} aria-hidden="true">
              <span className={x(mark.x) > W * 0.6 ? 'chart-mark-label left' : 'chart-mark-label'}>{mark.label}</span>
            </span>
          )}
          {(at !== null || !mark) &&
            lines.map((l) => (
              <span
                key={l.tone}
                className={`end-dot ${l.tone}`}
                style={{ left: `${fx}%`, top: `${(y(l.values[focus]) / H) * 100}%` }}
                aria-hidden="true"
              />
            ))}
          <span
            className={at === null ? 'tip hidden' : fx > 75 ? 'tip left' : fx < 25 ? 'tip right' : 'tip'}
            style={{ left: `${fx}%` }}
            aria-hidden="true"
          >
            {at !== null && props.tip(focus)}
          </span>
          {level && (
            <span className="reference-label" style={{ top: `${(y(level.value) / H) * 100}%` }}>
              {level.label}
            </span>
          )}
        </div>
        <span className="sr-only" aria-live="polite">
          {at === null ? '' : props.say(focus)}
        </span>
        <div className="x-ticks" aria-hidden="true">
          <span>{props.ends[0]}</span>
          <span>{props.ends[1]}</span>
        </div>
      </div>
    </figure>
  );
}
