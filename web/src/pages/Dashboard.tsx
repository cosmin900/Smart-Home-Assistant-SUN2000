import { useEffect, useState } from 'react';
import { api, type Rule } from '../api.js';
import { SERIES_COLORS, Sparkline, useHistory } from '../chart.js';
import { Controls } from '../controls.js';
import { ago, fmtMetric, fmtNumber } from '../format.js';
import { Icon, type IconName } from '../icons.js';
import { useLive } from '../live.js';
import { go } from '../route.js';
import { findSensors, type Sensor } from '../sensors.js';
import { Badge, btnCls, Card, Empty, PageTitle, Status } from '../ui.js';

/** A sensor that has not reported for this long is shown as old. */
const OLD_MS = 15 * 60_000;

function SensorCard({ sensor }: { sensor: Sensor }) {
  const main = sensor.temp ?? sensor.humidity ?? sensor.battery!;
  const history = useHistory([main.id], '24h', 96);
  const points = history.data[main.id]?.points ?? [];
  const old = Date.now() - main.ts > OLD_MS;
  const min = points.length ? Math.min(...points.map((p) => p.min ?? p.value)) : undefined;
  const max = points.length ? Math.max(...points.map((p) => p.max ?? p.value)) : undefined;
  const low = sensor.battery !== undefined && sensor.battery.value <= 15;
  return (
    <button
      onClick={() => go('graphs', main.id)}
      className={`rounded-2xl border border-edge bg-panel p-4 text-left transition-colors hover:border-slate-500 ${old ? 'opacity-60' : ''}`}
    >
      <div className="flex items-center gap-2 text-sm text-slate-300">
        <Icon name="temp" className="h-4 w-4 text-slate-500" />
        <span className="truncate font-medium">{sensor.name}</span>
        {low && <Badge tone="warn">baterie slabă</Badge>}
      </div>
      <div className="mt-2 flex items-baseline gap-3">
        <span className="text-4xl font-semibold tracking-tight">
          {sensor.temp ? `${fmtNumber(sensor.temp.value, 1)}°` : fmtMetric(main.id.split('.')[1], main.value)}
        </span>
        {sensor.humidity && sensor.temp && (
          <span className="inline-flex items-center gap-1 text-slate-400">
            <Icon name="drop" className="h-4 w-4" />
            {fmtNumber(sensor.humidity.value, 0)}%
          </span>
        )}
      </div>
      <Sparkline points={points} className="mt-2 h-10" />
      <div className="mt-2 flex justify-between gap-2 text-xs text-slate-500">
        <span>
          24h: {min === undefined ? '—' : fmtNumber(min, 1)} / {max === undefined ? '—' : fmtNumber(max, 1)}
        </span>
        <span>{ago(main.ts)}</span>
      </div>
    </button>
  );
}

function EnergyTile(props: { id: string; label: string; icon: IconName; color: string; sub?: string; abs?: boolean }) {
  const { latest } = useLive();
  const history = useHistory([props.id], '6h', 72);
  const metric = props.id.split('.')[1];
  const value = latest[props.id]?.value;
  return (
    <button onClick={() => go('graphs', props.id)} className="rounded-2xl border border-edge bg-panel p-4 text-left hover:border-slate-500">
      <div className="flex items-center gap-2 text-sm text-slate-400">
        <Icon name={props.icon} className="h-4 w-4" />
        {props.label}
      </div>
      <div className="mt-1 text-2xl font-semibold sm:text-3xl">
        {fmtMetric(metric, value !== undefined && props.abs ? Math.abs(value) : value)}
      </div>
      <Sparkline points={history.data[props.id]?.points ?? []} color={props.color} className="mt-2 h-8" />
      {props.sub && <div className="mt-1 text-xs text-slate-500">{props.sub}</div>}
    </button>
  );
}

export function Dashboard({ isAdmin }: { isAdmin: boolean }) {
  const { latest, connectors, loaded, error, ruleTick } = useLive();
  const [rules, setRules] = useState<Rule[]>([]);
  useEffect(() => {
    void api.rules().then((r) => setRules(r.rules)).catch(() => undefined);
  }, [ruleTick]);

  if (!loaded) return <div className="text-slate-400">Se încarcă datele…</div>;
  if (error && connectors.length === 0) return <div className="text-bad">Eroare: {error}</div>;

  const sensors = findSensors(latest);
  const inverter = connectors.find((c) => c.type === 'huawei-modbus' && c.enabled);
  const controllable = connectors.filter((c) => c.access === 'control' && c.outputs.length > 0 && c.enabled);
  const problems = connectors.filter((c) => c.health?.status === 'error');
  const m = (name: string) => latest[`${inverter?.key}.${name}`]?.value;
  const grid = m('grid_power_w');

  return (
    <div className="space-y-6">
      <PageTitle title="Acasă" sub={new Date().toLocaleDateString('ro-RO', { weekday: 'long', day: 'numeric', month: 'long' })} />

      {connectors.length === 0 && (
        <Empty title="Niciun dispozitiv încă">
          <p>Adaugă primul dispozitiv: gateway-ul cu senzori, invertorul sau o priză.</p>
          {isAdmin && (
            <button className={`${btnCls} mt-3`} onClick={() => go('devices')}>
              Adaugă dispozitiv
            </button>
          )}
        </Empty>
      )}

      {problems.map((c) => (
        <button
          key={c.key}
          onClick={() => go('device', c.key)}
          className="block w-full rounded-xl border border-red-900 bg-red-950/60 px-4 py-2 text-left text-sm text-red-300"
        >
          <b>{c.name}</b> nu răspunde: {c.health?.lastError}
        </button>
      ))}

      {sensors.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-slate-200">Temperaturi</h2>
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {sensors.map((s) => (
              <SensorCard key={`${s.connector}.${s.slug}`} sensor={s} />
            ))}
          </div>
        </section>
      )}

      {inverter && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-slate-200">Energie</h2>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <EnergyTile id={`${inverter.key}.solar_active_power_w`} label="Producție" icon="sun" color={SERIES_COLORS[3]}
              sub={`Azi: ${fmtMetric('solar_daily_yield_kwh', m('solar_daily_yield_kwh'))}`} />
            <EnergyTile id={`${inverter.key}.house_consumption_w`} label="Consum casă" icon="home" color={SERIES_COLORS[0]} />
            <EnergyTile id={`${inverter.key}.grid_power_w`} abs icon="grid" color={SERIES_COLORS[2]}
              label={grid === undefined ? 'Rețea' : grid >= 0 ? 'Import din rețea' : 'Export în rețea'} />
            <EnergyTile id={`${inverter.key}.solar_surplus_w`} label="Surplus solar" icon="rules" color={SERIES_COLORS[5]} />
          </div>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        {controllable.length > 0 && (
          <Card title="Comenzi rapide">
            <div className="space-y-4">
              {controllable.map((c) => (
                <div key={c.key}>
                  <button className="mb-1 text-sm font-medium hover:text-accent" onClick={() => go('device', c.key)}>
                    {c.name}
                  </button>
                  <Controls connector={c} isAdmin={isAdmin} />
                </div>
              ))}
            </div>
          </Card>
        )}

        <Card
          title="Automatizări"
          actions={
            <button className="text-sm text-accent" onClick={() => go('rules')}>
              {rules.length ? 'Vezi toate' : 'Creează prima regulă'}
            </button>
          }
        >
          {rules.length === 0 && <div className="text-sm text-slate-500">De exemplu: pornește încălzirea când e sub 20°.</div>}
          <div className="space-y-2">
            {rules.slice(0, 6).map((r) => (
              <div key={r.id} className="flex items-center gap-2 text-sm">
                <span className={`h-2 w-2 rounded-full ${r.enabled ? 'bg-good' : 'bg-slate-600'}`} />
                <span className="min-w-0 flex-1 truncate">{r.name}</span>
                <Badge tone={!r.enabled ? 'muted' : r.dryRun ? 'warn' : 'good'}>
                  {!r.enabled ? 'oprită' : r.dryRun ? 'test' : 'activă'}
                </Badge>
              </div>
            ))}
          </div>
        </Card>

        {connectors.length > 0 && (
          <Card title="Dispozitive">
            <div className="space-y-2">
              {connectors.map((c) => (
                <button key={c.key} onClick={() => go('device', c.key)} className="flex w-full items-center gap-3 text-left text-sm hover:text-accent">
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <Status status={c.enabled ? c.health?.status : 'disabled'} />
                </button>
              ))}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
