/** Quick on/off and number controls for devices with control access. */
import { useState } from 'react';
import { api, type Connector, type ConnectorOutput } from './api.js';
import { useLive } from './live.js';
import { btnGhostCls, ErrorBox, inputCls, Toggle } from './ui.js';

function Control(props: { connector: Connector; output: ConnectorOutput; disabled: boolean }) {
  const { connector, output } = props;
  const { latest, refresh } = useLive();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const current = output.stateMetric ? latest[`${connector.key}.${output.stateMetric}`]?.value : undefined;

  const send = async (value: boolean | number) => {
    setBusy(true);
    setError(null);
    try {
      await api.actConnector(connector.key, output.id, value);
      await refresh();
      setText(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-sm text-slate-300">{output.label}</span>
        {output.kind === 'boolean' ? (
          <>
            <span className="text-xs text-slate-500">{current === undefined ? '?' : current >= 1 ? 'pornit' : 'oprit'}</span>
            <Toggle
              label={`${connector.name}: ${output.label}`}
              checked={(current ?? 0) >= 1}
              disabled={props.disabled || busy}
              onChange={(v) => void send(v)}
            />
          </>
        ) : (
          <>
            <input
              className={`${inputCls} !w-24`}
              type="number"
              aria-label={output.label}
              min={output.min}
              max={output.max}
              value={text ?? (current === undefined ? '' : String(Math.round(current)))}
              onChange={(e) => setText(e.target.value)}
              disabled={props.disabled}
            />
            <span className="text-xs text-slate-500">{output.unit}</span>
            <button
              className={btnGhostCls}
              disabled={props.disabled || busy || text === null || text === ''}
              onClick={() => void send(Number(text))}
            >
              Setează
            </button>
          </>
        )}
      </div>
      <ErrorBox error={error} />
    </div>
  );
}

export function Controls({ connector, isAdmin }: { connector: Connector; isAdmin: boolean }) {
  if (connector.access !== 'control' || connector.outputs.length === 0) return null;
  return (
    <div className="space-y-3">
      {connector.outputs.map((o) => (
        <Control key={o.id} connector={connector} output={o} disabled={!isAdmin || !connector.enabled} />
      ))}
    </div>
  );
}
