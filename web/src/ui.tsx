import type { ReactNode } from 'react';

export function Card(props: { title?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-edge bg-panel p-4 ${props.className ?? ''}`}>
      {props.title && (
        <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
          {props.title}
        </div>
      )}
      {props.children}
    </div>
  );
}

export function BigValue(props: { label: string; value: string; sub?: string; tone?: 'good' | 'bad' | 'info' | 'accent' }) {
  const tone =
    props.tone === 'good'
      ? 'text-good'
      : props.tone === 'bad'
        ? 'text-bad'
        : props.tone === 'info'
          ? 'text-info'
          : props.tone === 'accent'
            ? 'text-accent'
            : 'text-slate-100';
  return (
    <div className="rounded-xl border border-edge bg-panel p-4">
      <div className="text-xs uppercase tracking-wider text-slate-400">{props.label}</div>
      <div className={`mt-1 text-3xl font-semibold ${tone}`}>{props.value}</div>
      {props.sub && <div className="mt-1 text-xs text-slate-500">{props.sub}</div>}
    </div>
  );
}

export const inputCls =
  'w-full rounded-lg border border-edge bg-panel2 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent';
export const labelCls = 'mb-1 block text-xs font-medium uppercase tracking-wide text-slate-400';
export const btnCls =
  'rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-black hover:brightness-110 disabled:opacity-50';
export const btnGhostCls =
  'rounded-lg border border-edge bg-panel2 px-3 py-2 text-sm text-slate-200 hover:border-slate-500 disabled:opacity-50';
export const btnDangerCls =
  'rounded-lg border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300 hover:border-red-700 disabled:opacity-50';

export function Field(props: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className={labelCls}>{props.label}</span>
      {props.children}
    </label>
  );
}

export function ErrorBox(props: { error: string | null }) {
  if (!props.error) return null;
  return (
    <div className="rounded-lg border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300">
      {props.error}
    </div>
  );
}

/** Minimal SVG area/line chart for a single series. */
export function MiniChart(props: {
  points: { ts: number; value: number }[];
  height?: number;
  color?: string;
  unit?: string;
}) {
  const { points } = props;
  const height = props.height ?? 180;
  const color = props.color ?? '#f5b942';
  if (points.length < 2) {
    return <div className="py-8 text-center text-sm text-slate-500">Date insuficiente pentru grafic.</div>;
  }
  const width = 900;
  const minTs = points[0].ts;
  const maxTs = points[points.length - 1].ts;
  const values = points.map((p) => p.value);
  let min = Math.min(...values, 0);
  let max = Math.max(...values, 0);
  if (max === min) max = min + 1;
  const pad = (max - min) * 0.08;
  min -= pad;
  max += pad;
  const x = (ts: number) => ((ts - minTs) / Math.max(1, maxTs - minTs)) * width;
  const y = (v: number) => height - ((v - min) / (max - min)) * height;
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.ts).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${width},${height} L0,${height} Z`;
  const zeroY = y(0);
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img">
        <path d={area} fill={color} opacity={0.15} />
        <path d={line} fill="none" stroke={color} strokeWidth={2} />
        {min < 0 && max > 0 && (
          <line x1={0} x2={width} y1={zeroY} y2={zeroY} stroke="#3a4656" strokeDasharray="4 4" />
        )}
      </svg>
      <div className="mt-1 flex justify-between text-xs text-slate-500">
        <span>
          min {min.toFixed(0)} · max {max.toFixed(0)} {props.unit ?? ''}
        </span>
        <span>
          {new Date(minTs).toLocaleString('ro-RO')} → {new Date(maxTs).toLocaleString('ro-RO')}
        </span>
      </div>
    </div>
  );
}
