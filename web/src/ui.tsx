import type { ReactNode } from 'react';

export function Card(props: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-edge bg-panel p-4 sm:p-5 ${props.className ?? ''}`}>
      {(props.title || props.actions) && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {props.title && <h2 className="text-sm font-semibold text-slate-200">{props.title}</h2>}
          {props.actions && <div className="ml-auto flex flex-wrap gap-2">{props.actions}</div>}
        </div>
      )}
      {props.children}
    </section>
  );
}

export function PageTitle(props: { title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{props.title}</h1>
        {props.sub && <p className="text-sm text-slate-400">{props.sub}</p>}
      </div>
      {props.children && <div className="ml-auto flex flex-wrap gap-2">{props.children}</div>}
    </div>
  );
}

export const inputCls =
  'w-full min-h-[40px] rounded-xl border border-edge bg-panel2 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent';
export const labelCls = 'mb-1 block text-xs font-medium text-slate-400';
export const btnCls =
  'min-h-[40px] rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-black hover:brightness-110 disabled:opacity-50';
export const btnGhostCls =
  'min-h-[40px] rounded-xl border border-edge bg-panel2 px-3 py-2 text-sm text-slate-200 hover:border-slate-500 disabled:opacity-50';
export const btnDangerCls =
  'min-h-[40px] rounded-xl border border-red-900/70 bg-transparent px-3 py-2 text-sm text-red-300 hover:bg-red-950 disabled:opacity-50';

export function Field(props: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={props.className}>
      <label className="block">
        <span className={labelCls}>{props.label}</span>
        {props.children}
      </label>
      {props.hint && <span className="mt-1 block text-xs text-slate-500">{props.hint}</span>}
    </div>
  );
}

export function ErrorBox(props: { error: string | null }) {
  if (!props.error) return null;
  return (
    <div role="alert" className="rounded-xl border border-red-900 bg-red-950 px-3 py-2 text-sm text-red-300">
      {props.error}
    </div>
  );
}

export function Empty(props: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-edge px-4 py-8 text-center">
      <div className="font-medium text-slate-300">{props.title}</div>
      {props.children && <div className="mt-2 text-sm text-slate-500">{props.children}</div>}
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
        props.checked ? 'bg-accent' : 'bg-slate-700'
      }`}
    >
      <span
        className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${props.checked ? 'left-6' : 'left-1'}`}
      />
    </button>
  );
}

export function Segmented<T extends string>(props: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex flex-wrap rounded-xl border border-edge bg-panel2 p-1">
      {props.options.map(([v, label]) => (
        <button
          type="button"
          key={v}
          aria-pressed={props.value === v}
          onClick={() => props.onChange(v)}
          className={`rounded-lg px-3 py-1.5 text-sm ${
            props.value === v ? 'bg-accent font-semibold text-black' : 'text-slate-300 hover:text-white'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Status is never colour alone: the dot always sits next to a word. */
export function Status(props: { status: string | undefined }) {
  const [cls, text] =
    props.status === 'ok'
      ? ['bg-good', 'Conectat']
      : props.status === 'error'
        ? ['bg-bad', 'Eroare']
        : props.status === 'pending'
          ? ['bg-slate-500', 'Se conectează']
          : ['bg-slate-600', 'Oprit'];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
      <span className={`inline-block h-2 w-2 rounded-full ${cls}`} />
      {text}
    </span>
  );
}

export function Badge(props: { tone?: 'warn' | 'good' | 'muted'; children: ReactNode }) {
  const tone =
    props.tone === 'warn'
      ? 'bg-amber-900/40 text-amber-300'
      : props.tone === 'good'
        ? 'bg-emerald-900/40 text-emerald-300'
        : 'bg-slate-800 text-slate-300';
  return <span className={`rounded-full px-2.5 py-0.5 text-xs ${tone}`}>{props.children}</span>;
}
