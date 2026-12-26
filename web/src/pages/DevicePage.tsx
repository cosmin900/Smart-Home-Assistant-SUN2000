import { useState } from 'react';
import { api, type Connector } from '../api.js';
import { RANGES, SERIES_COLORS, TimeChart, useHistory, type Range } from '../chart.js';
import { Controls } from '../controls.js';
import { ago, describeMetric, fmtMetric, splitId } from '../format.js';
import { useLive } from '../live.js';
import { go } from '../route.js';
import { findSensors, type Sensor } from '../sensors.js';
import { btnCls, btnGhostCls, Card, ErrorBox, inputCls, PageTitle, Segmented, Status } from '../ui.js';

function MetricChart({ id }: { id: string }) {
  const [range, setRange] = useState<Range>('24h');
  const history = useHistory([id], range);
  const info = describeMetric(splitId(id).metric);
  return (
    <Card title={info.label}>
      <div className="mb-3">
        <Segmented value={range} options={RANGES} onChange={setRange} />
      </div>
      <TimeChart
        series={[
          {
            id,
            name: info.label,
            color: SERIES_COLORS[0],
            points: history.data[id]?.points ?? [],
            bucketMs: history.data[id]?.bucketMs ?? 0,
          },
        ]}
        unit={info.unit}
        digits={info.digits}
        from={history.from}
        to={history.to}
        loading={history.loading}
      />
    </Card>
  );
}

function SensorName({ connector, sensor }: { connector: Connector; sensor: Sensor }) {
  const { refresh } = useLive();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.nameSensor(connector.key, sensor.slug, name.trim());
      setName('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void save();
        }}
      >
        <span className="w-40 truncate text-sm">
          {sensor.name}
          <span className="ml-2 text-slate-500">{fmtMetric(`temp_${sensor.slug}_c`, sensor.temp?.value)}</span>
        </span>
        <input className={`${inputCls} !w-48`} placeholder="Nume nou (ex. Living)" value={name} onChange={(e) => setName(e.target.value)} />
        <button className={btnGhostCls} disabled={busy || !name.trim()}>
          Redenumește
        </button>
      </form>
      <ErrorBox error={error} />
    </div>
  );
}

export function DevicePage(props: { connectorKey: string; isAdmin: boolean }) {
  const { connectors, latest, loaded, refresh } = useLive();
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connector = connectors.find((c) => c.key === props.connectorKey);

  const back = (
    <button className={btnGhostCls} onClick={() => go('devices')}>
      ← Dispozitive
    </button>
  );
  if (!connector) {
    return (
      <div className="space-y-4">
        {back}
        <div className="text-sm text-slate-400">{loaded ? 'Dispozitivul nu există.' : 'Se încarcă…'}</div>
      </div>
    );
  }

  const prefix = `${connector.key}.`;
  const mine = Object.entries(latest)
    .filter(([id]) => id.startsWith(prefix))
    .map(([id, v]) => ({ id, ...v, label: describeMetric(id.slice(prefix.length)).label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ro'));
  const sensors = findSensors(latest).filter((s) => s.connector === connector.key);
  const h = connector.health;
  const shown = selected && mine.some((x) => x.id === selected) ? selected : null;

  return (
    <div className="space-y-5">
      {back}
      <PageTitle title={connector.name} sub={`${connector.type} · citește la ${connector.intervalS} s`}>
        {props.isAdmin && (
          <button
            className={btnCls}
            onClick={async () => {
              setError(null);
              try {
                await api.pollConnector(connector.key);
                await refresh();
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            Citește acum
          </button>
        )}
      </PageTitle>
      <ErrorBox error={error ?? (h?.status === 'error' ? h.lastError : null)} />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-slate-400">
        <Status status={connector.enabled ? h?.status : 'disabled'} />
        {h?.lastOkAt && <span>Ultima citire: {ago(h.lastOkAt)}</span>}
        {Object.entries(h?.info ?? {}).map(([k, v]) => (
          <span key={k}>
            {k}: <span className="text-slate-200">{v}</span>
          </span>
        ))}
      </div>

      {connector.access === 'control' && connector.outputs.length > 0 && (
        <Card title="Control">
          <Controls connector={connector} isAdmin={props.isAdmin} />
        </Card>
      )}

      <Card title="Valori — apasă pe una pentru grafic">
        {mine.length === 0 && <div className="text-sm text-slate-500">Nicio valoare încă.</div>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {mine.map((x) => (
            <button
              key={x.id}
              aria-pressed={shown === x.id}
              onClick={() => setSelected(shown === x.id ? null : x.id)}
              className={`rounded-xl border bg-panel2 px-3 py-2 text-left ${shown === x.id ? 'border-accent' : 'border-transparent hover:border-slate-500'}`}
            >
              <div className="text-xs text-slate-400">{x.label}</div>
              <div className="text-xl font-semibold">{fmtMetric(splitId(x.id).metric, x.value)}</div>
              <div className="text-[11px] text-slate-500">{ago(x.ts)}</div>
            </button>
          ))}
        </div>
      </Card>

      {shown && <MetricChart id={shown} />}

      {props.isAdmin && connector.type === 'xiaomi-mqtt' && sensors.length > 0 && (
        <Card title="Numele senzorilor">
          <p className="mb-3 text-sm text-slate-400">Istoricul și regulile urmează automat noul nume.</p>
          <div className="space-y-3">
            {sensors.map((s) => (
              <SensorName key={s.slug} connector={connector} sensor={s} />
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
