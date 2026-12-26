/**
 * Time-series chart without dependencies: one y axis, hover / touch / keyboard
 * crosshair with time and values, min / max / average, and a table view.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type History, type HistoryPoint } from './api.js';
import { fmtUnit } from './format.js';
import { btnGhostCls } from './ui.js';

/** Categorical slots, fixed order, validated against the dark panel surface. */
export const SERIES_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];

export type Range = '1h' | '6h' | '24h' | 'today' | '7d' | '30d';
export const RANGES: [Range, string][] = [
  ['1h', '1 oră'],
  ['6h', '6 ore'],
  ['24h', '24 ore'],
  ['today', 'Azi'],
  ['7d', '7 zile'],
  ['30d', '30 zile'],
];

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export function rangeBounds(range: Range, now = Date.now()): { from: number; to: number } {
  if (range === 'today') return { from: new Date(now).setHours(0, 0, 0, 0), to: now };
  const span = { '1h': HOUR, '6h': 6 * HOUR, '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY }[range];
  return { from: now - span, to: now };
}

export interface HistorySet {
  from: number;
  to: number;
  data: Record<string, History>;
  loading: boolean;
  error: string | null;
}

/** History for several metrics over a range, refreshed every 30 s. */
export function useHistory(ids: string[], range: Range, points = 360): HistorySet {
  const key = `${ids.join('|')}@${range}`;
  const [state, setState] = useState<HistorySet & { key: string }>({
    key: '',
    ...rangeBounds(range),
    data: {},
    loading: true,
    error: null,
  });

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const { from, to } = rangeBounds(range);
      try {
        const list = await Promise.all(ids.map((id) => api.history(id, from, to, points)));
        if (!alive) return;
        const data = Object.fromEntries(ids.map((id, i) => [id, list[i]]));
        setState({ key, from, to, data, loading: false, error: null });
      } catch (err) {
        if (alive) setState((s) => ({ ...s, loading: false, error: err instanceof Error ? err.message : String(err) }));
      }
    };
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // `key` covers ids and range.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, points]);

  return { ...state, loading: state.loading || state.key !== key };
}

export interface Series {
  id: string;
  name: string;
  color: string;
  points: HistoryPoint[];
  bucketMs: number;
}

export function Sparkline(props: { points: HistoryPoint[]; color?: string; className?: string }) {
  const { points } = props;
  if (points.length < 2) return <div className={props.className ?? 'h-10'} />;
  const min = Math.min(...points.map((p) => p.value));
  const max = Math.max(...points.map((p) => p.value));
  const t0 = points[0].ts;
  const span = points[points.length - 1].ts - t0 || 1;
  const d = points
    .map((p, i) => {
      const x = ((p.ts - t0) / span) * 100;
      const y = max === min ? 16 : 30 - ((p.value - min) / (max - min)) * 28;
      return `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join('');
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className={`w-full ${props.className ?? 'h-10'}`} aria-hidden="true">
      <path d={d} fill="none" stroke={props.color ?? SERIES_COLORS[0]} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function niceTicks(min: number, max: number, count = 4): number[] {
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const first = Math.floor(min / step) * step;
  const ticks = [first];
  while (ticks[ticks.length - 1] < max - step * 1e-9) ticks.push(first + step * ticks.length);
  return ticks;
}

function timeTicks(from: number, to: number, maxTicks: number): number[] {
  const steps = [5, 10, 15, 30, 60, 120, 180, 360, 720].map((m) => m * 60_000);
  steps.push(DAY, 2 * DAY, 3 * DAY, 5 * DAY, 7 * DAY);
  const step = steps.find((s) => (to - from) / s <= maxTicks) ?? 10 * DAY;
  // Align to local wall-clock time, not to UTC.
  const offset = new Date(from).getTimezoneOffset() * 60_000;
  const out: number[] = [];
  for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) out.push(t);
  return out;
}

const hhmm = (ts: number) => new Date(ts).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit' });
const dayMonth = (ts: number) => new Date(ts).toLocaleDateString('ro-RO', { day: '2-digit', month: 'short' });
export const stamp = (ts: number) =>
  new Date(ts).toLocaleString('ro-RO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

function nearest(points: HistoryPoint[], ts: number): HistoryPoint | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].ts < ts) lo = mid;
    else hi = mid;
  }
  return ts - points[lo].ts <= points[hi].ts - ts ? points[lo] : points[hi];
}

/** Longest silence that still counts as a continuous line. */
function gapLimit(s: Series): number {
  const steps = s.points.slice(1).map((p, i) => p.ts - s.points[i].ts).sort((a, b) => a - b);
  const median = steps[Math.floor(steps.length / 2)] ?? 0;
  return Math.max(3 * s.bucketMs, 3 * median, 180_000);
}

export function TimeChart(props: {
  series: Series[];
  unit: string;
  digits: number;
  from: number;
  to: number;
  loading?: boolean;
  height?: number;
}) {
  const { unit, digits, from, to } = props;
  const height = props.height ?? 240;
  const series = props.series.filter((s) => s.points.length > 0);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [cursor, setCursor] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const empty = series.length === 0;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [empty, table]);

  const times = useMemo(
    () => [...new Set(props.series.flatMap((s) => s.points.map((p) => p.ts)))].sort((a, b) => a - b),
    [props.series],
  );

  if (empty) {
    return (
      <div className="flex items-center justify-center text-sm text-slate-500" style={{ height }}>
        {props.loading ? 'Se încarcă…' : 'Nu există date în acest interval.'}
      </div>
    );
  }

  const values = series.flatMap((s) => s.points.map((p) => p.value));
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  // Power and energy are read from zero; temperature and humidity are not.
  if (unit === 'W' || unit === 'kWh') {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (hi - lo < 1) {
    lo -= 0.5;
    hi += 0.5;
  }
  const ticks = niceTicks(lo, hi);
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const kilo = unit === 'W' && Math.max(Math.abs(yMin), Math.abs(yMax)) >= 2000;
  const tickLabel = (v: number) =>
    new Intl.NumberFormat('ro-RO', { maximumFractionDigits: 2 }).format(kilo ? v / 1000 : v);

  const left = 46;
  const right = 10;
  const top = 18;
  const bottom = 24;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const x = (ts: number) => left + ((ts - from) / Math.max(1, to - from)) * plotW;
  const y = (v: number) => top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
  const xTicks = timeTicks(from, to, Math.max(2, Math.floor(plotW / 70)));
  const xLabel = (ts: number) => (to - from > 2 * DAY ? dayMonth(ts) : hhmm(ts));

  const paths = series.map((s) => {
    const limit = gapLimit(s);
    const runs: HistoryPoint[][] = [];
    for (const p of s.points) {
      const run = runs[runs.length - 1];
      if (run && p.ts - run[run.length - 1].ts <= limit) run.push(p);
      else runs.push([p]);
    }
    return runs.map((run) => ({
      single: run.length === 1 ? run[0] : null,
      line: run.map((p, i) => `${i ? 'L' : 'M'}${x(p.ts).toFixed(1)},${y(p.value).toFixed(1)}`).join(''),
      first: x(run[0].ts),
      last: x(run[run.length - 1].ts),
    }));
  });
  const base = y(Math.min(Math.max(0, yMin), yMax));

  const at = cursor === null ? null : (times[cursor] ?? null);
  const readings =
    at === null
      ? []
      : series.flatMap((s) => {
          const p = nearest(s.points, at);
          return p && Math.abs(p.ts - at) <= gapLimit(s) ? [{ s, p }] : [];
        });

  const move = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return;
    const ts = from + ((clientX - rect.left - left) / plotW) * (to - from);
    let best = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - ts) < Math.abs(times[best] - ts)) best = i;
    setCursor(best);
  };

  const stats = series.map((s) => {
    let min = s.points[0];
    let max = s.points[0];
    let sum = 0;
    for (const p of s.points) {
      if ((p.min ?? p.value) < (min.min ?? min.value)) min = p;
      if ((p.max ?? p.value) > (max.max ?? max.value)) max = p;
      sum += p.value;
    }
    return { s, last: s.points[s.points.length - 1], min, max, avg: sum / s.points.length };
  });
  const fmt = (v: number) => fmtUnit(v, unit, digits);

  const csv = () => {
    const rows = [['timp', ...series.map((s) => `${s.name}${unit ? ` (${unit})` : ''}`)].join(';')];
    const maps = series.map((s) => new Map(s.points.map((p) => [p.ts, p.value])));
    for (const t of times) {
      rows.push([new Date(t).toLocaleString('ro-RO'), ...maps.map((m) => m.get(t)?.toFixed(2) ?? '')].join(';'));
    }
    const url = URL.createObjectURL(new Blob([`﻿${rows.join('\r\n')}`], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'grafic.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className={props.loading ? 'opacity-60' : ''}>
      {series.length > 1 && (
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-300">
          {series.map((s) => (
            <span key={s.id} className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded" style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </div>
      )}

      {table ? (
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="sticky top-0 bg-panel text-left text-xs text-slate-400">
              <tr>
                <th className="py-1 pr-3 font-medium">Timp</th>
                {series.map((s) => (
                  <th key={s.id} className="py-1 pr-3 text-right font-medium">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...times].reverse().map((t) => (
                <tr key={t} className="border-t border-edge">
                  <td className="py-1 pr-3 text-slate-400">{stamp(t)}</td>
                  {series.map((s) => {
                    const p = nearest(s.points, t);
                    return (
                      <td key={s.id} className="py-1 pr-3 text-right">
                        {p && p.ts === t ? fmt(p.value) : '—'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          ref={box}
          className="relative touch-pan-y select-none outline-none focus-visible:ring-1 focus-visible:ring-accent"
          tabIndex={0}
          role="img"
          aria-label={`Grafic ${series.map((s) => s.name).join(', ')}. Săgețile stânga/dreapta citesc valorile.`}
          onPointerMove={(e) => move(e.clientX)}
          onPointerDown={(e) => move(e.clientX)}
          // On touch screens the reading stays after the finger lifts.
          onPointerLeave={(e) => e.pointerType === 'mouse' && setCursor(null)}
          onBlur={() => setCursor(null)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const step = e.key === 'ArrowLeft' ? -1 : 1;
            setCursor((c) => Math.min(times.length - 1, Math.max(0, (c ?? times.length) + step)));
          }}
        >
          <svg width={width} height={height} className="block">
            {ticks.map((t) => (
              <g key={t}>
                <line x1={left} x2={width - right} y1={y(t)} y2={y(t)} stroke={t === 0 ? '#474f5b' : '#232d38'} />
                <text x={left - 8} y={y(t) + 4} textAnchor="end" className="fill-slate-400 text-[11px] tabular-nums">
                  {tickLabel(t)}
                </text>
              </g>
            ))}
            <text x={left - 8} y={9} textAnchor="end" className="fill-slate-500 text-[10px]">
              {kilo ? 'kW' : unit}
            </text>
            {xTicks.map((t) => (
              <text key={t} x={x(t)} y={height - 6} textAnchor="middle" className="fill-slate-400 text-[11px] tabular-nums">
                {xLabel(t)}
              </text>
            ))}
            {series.map((s, i) => (
              <g key={s.id}>
                {paths[i].map((run, j) =>
                  run.single ? (
                    <circle key={j} cx={x(run.single.ts)} cy={y(run.single.value)} r="2.5" fill={s.color} />
                  ) : (
                    <g key={j}>
                      {series.length === 1 && (
                        <path d={`${run.line}L${run.last},${base}L${run.first},${base}Z`} fill={s.color} opacity="0.12" />
                      )}
                      <path d={run.line} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                    </g>
                  ),
                )}
              </g>
            ))}
            {at !== null && (
              <g>
                <line x1={x(at)} x2={x(at)} y1={top} y2={top + plotH} stroke="#8b96a5" />
                {readings.map(({ s, p }) => (
                  <circle key={s.id} cx={x(p.ts)} cy={y(p.value)} r="4.5" fill={s.color} stroke="#12181f" strokeWidth="2" />
                ))}
              </g>
            )}
          </svg>
          {at !== null && readings.length > 0 && (
            <div
              className="pointer-events-none absolute top-1 z-10 whitespace-nowrap rounded-xl border border-edge bg-panel2/95 px-3 py-2 text-xs shadow-xl"
              style={x(at) > width / 2 ? { right: width - x(at) + 10 } : { left: x(at) + 10 }}
            >
              <div className="mb-1 text-slate-400">{stamp(at)}</div>
              {readings.map(({ s, p }) => (
                <div key={s.id} className="flex items-center gap-2">
                  <span className="h-0.5 w-3 rounded" style={{ background: s.color }} />
                  <span className="text-sm font-semibold text-white">{fmt(p.value)}</span>
                  <span className="text-slate-400">{s.name}</span>
                </div>
              ))}
              {series.length === 1 && readings[0].p.min !== undefined && readings[0].p.min !== readings[0].p.max && (
                <div className="mt-1 text-slate-500">
                  între {fmt(readings[0].p.min)} și {fmt(readings[0].p.max ?? readings[0].p.value)}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="mt-3 space-y-1">
        {stats.map(({ s, last, min, max, avg }) => (
          <div key={s.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs text-slate-400">
            {series.length > 1 && (
              <span className="inline-flex min-w-28 items-center gap-1.5 text-slate-300">
                <span className="h-0.5 w-3 rounded" style={{ background: s.color }} />
                {s.name}
              </span>
            )}
            <span>
              Ultima <b className="text-slate-100">{fmt(last.value)}</b> · {stamp(last.ts)}
            </span>
            <span>
              Min <b className="text-slate-100">{fmt(min.min ?? min.value)}</b> · {stamp(min.ts)}
            </span>
            <span>
              Max <b className="text-slate-100">{fmt(max.max ?? max.value)}</b> · {stamp(max.ts)}
            </span>
            <span>
              Medie <b className="text-slate-100">{fmt(avg)}</b>
            </span>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <button className={`${btnGhostCls} !min-h-0 !py-1 text-xs`} onClick={() => setTable((t) => !t)}>
          {table ? 'Vezi graficul' : 'Vezi tabel'}
        </button>
        <button className={`${btnGhostCls} !min-h-0 !py-1 text-xs`} onClick={csv}>
          Descarcă CSV
        </button>
      </div>
    </div>
  );
}
