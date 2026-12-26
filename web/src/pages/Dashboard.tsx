import { useEffect, useState } from 'react';
import { api, fmtTime, fmtW, subscribeLive, type ConnectorHealth, type StatusResponse } from '../api.js';
import { BigValue, Card } from '../ui.js';

export function Dashboard() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .status()
      .then((s) => alive && setStatus(s))
      .catch((err) => alive && setError(err instanceof Error ? err.message : String(err)));
    const unsub = subscribeLive((msg) => {
      if (msg.type === 'samples') {
        const values = msg.values as Record<string, number>;
        const ts = msg.ts as number;
        setStatus((prev) => {
          if (!prev) return prev;
          const latest = { ...prev.latest };
          for (const [k, v] of Object.entries(values)) latest[k] = { value: v, ts };
          return { ...prev, latest };
        });
      } else if (msg.type === 'connector_state') {
        const connectors = msg.connectors as Record<string, ConnectorHealth>;
        setStatus((prev) => (prev ? { ...prev, connectors } : prev));
      }
    });
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  if (error) return <div className="text-bad">Eroare: {error}</div>;
  if (!status) return <div className="text-slate-400">Se încarcă datele live…</div>;

  const v = (id: string) => status.latest[id]?.value;
  const grid = v('inverter.grid_power_w');
  const gridLabel = grid === undefined ? 'Rețea' : grid >= 0 ? 'Rețea (import)' : 'Rețea (export)';
  const inverterHealth = status.connectors['inverter'];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <BigValue label="Producție solară" value={fmtW(v('inverter.solar_active_power_w'))} tone="accent"
          sub={`Intrare DC ${fmtW(v('inverter.solar_input_power_w'))} · vârf azi ${fmtW(v('inverter.solar_peak_power_today_w'))}`} />
        <BigValue label="Consum casă" value={fmtW(v('inverter.house_consumption_w'))} tone="info" />
        <BigValue label={gridLabel} value={fmtW(grid !== undefined ? Math.abs(grid) : undefined)}
          tone={grid !== undefined && grid < 0 ? 'good' : undefined}
          sub={grid !== undefined && grid < 0 ? 'Excedentul merge în rețea' : undefined} />
        <BigValue label="Surplus solar" value={fmtW(v('inverter.solar_surplus_w'))} tone="good"
          sub="Disponibil pentru consumatori mari (ex. centrala)" />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <BigValue label="Producție azi" value={`${v('inverter.solar_daily_yield_kwh')?.toFixed(2) ?? '—'} kWh`} />
        <BigValue label="Producție totală" value={`${v('inverter.solar_total_yield_kwh')?.toLocaleString('ro-RO') ?? '—'} kWh`} />
        <BigValue label="Tensiune rețea" value={`${v('inverter.grid_voltage_v')?.toFixed(1) ?? '—'} V`}
          sub={`Frecvență ${v('inverter.grid_frequency_hz')?.toFixed(2) ?? '—'} Hz`} />
        <BigValue label="Temperatură invertor" value={`${v('inverter.inverter_temp_c')?.toFixed(1) ?? '—'} °C`}
          sub={inverterHealth?.info?.['device_status'] ?? undefined} />
      </div>

      <Card title="Stare conectori">
        <div className="space-y-2">
          {Object.entries(status.connectors).map(([key, h]) => (
            <div key={key} className="flex flex-wrap items-center gap-3 text-sm">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  h.status === 'ok' ? 'bg-good' : h.status === 'error' ? 'bg-bad' : 'bg-slate-500'
                }`}
              />
              <span className="font-medium">{key}</span>
              <span className="text-slate-400">
                {h.info?.['model'] ?? ''} {h.info?.['serial'] ? `· SN ${h.info['serial']}` : ''}
              </span>
              {h.status === 'error' && <span className="text-bad">{h.lastError}</span>}
              {h.lastOkAt && <span className="ml-auto text-slate-500">ultima citire {fmtTime(h.lastOkAt)}</span>}
            </div>
          ))}
          {Object.keys(status.connectors).length === 0 && (
            <div className="text-sm text-slate-500">Niciun conector pornit.</div>
          )}
        </div>
      </Card>
    </div>
  );
}
