import { useCallback, useEffect, useState } from 'react';
import { api, fmtTime, type Connector } from '../api.js';
import { btnCls, btnGhostCls, Card, ErrorBox, Field, inputCls } from '../ui.js';

const METRIC_LABELS: Record<string, string> = {
  heater_online: 'Online',
  heater_on: 'Pornită',
  heater_target_temp_c: 'Temperatură țintă (°C)',
  heater_current_temp_c: 'Temperatură curentă (°C)',
  heater_mode: 'Mod de lucru',
  tv_power_on: 'Pornit',
  tv_screen_on: 'Ecran pornit',
  tv_volume: 'Volum',
  tv_muted: 'Fără sunet',
  relay_on: 'Pornit',
  relay_power_w: 'Putere (W)',
  relay_current_a: 'Curent (A)',
  relay_voltage_v: 'Tensiune (V)',
};

function fmtVal(metric: string, value: number): string {
  if (/_on$|_online$|_muted$|_healthy$/.test(metric)) return value >= 1 ? 'Da' : 'Nu';
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function ageText(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 5) return 'chiar acum';
  if (s < 60) return `acum ${s} s`;
  const min = Math.floor(s / 60);
  return min < 60 ? `acum ${min} min` : `acum ${Math.floor(min / 60)} h`;
}

export function DevicePage(props: { connectorKey: string; isAdmin: boolean; onBack: () => void }) {
  const [connector, setConnector] = useState<Connector | null>(null);
  const [latest, setLatest] = useState<Record<string, { value: number; ts: number }>>({});
  const [error, setError] = useState<string | null>(null);
  const [targetTemp, setTargetTemp] = useState('');
  const [volume, setVolume] = useState('');

  const load = useCallback(async () => {
    try {
      const [conns, status] = await Promise.all([api.connectors(), api.status()]);
      setConnector(conns.connectors.find((c) => c.key === props.connectorKey) ?? null);
      setLatest(status.latest);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [props.connectorKey]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [load]);

  const prefix = `${props.connectorKey}.`;
  const mine = Object.entries(latest)
    .filter(([id]) => id.startsWith(prefix))
    .map(([id, v]) => ({ metric: id.slice(prefix.length), value: v.value, ts: v.ts }))
    .sort((a, b) => a.metric.localeCompare(b.metric));
  const m = (name: string) => mine.find((x) => x.metric === name)?.value;

  useEffect(() => {
    const v = m('heater_target_temp_c');
    if (v !== undefined && targetTemp === '') setTargetTemp(String(Math.round(v)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latest]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!connector) {
    return (
      <div className="space-y-4">
        <button className={btnGhostCls} onClick={props.onBack}>
          ← Conectori
        </button>
        <ErrorBox error={error} />
        <div className="text-sm text-slate-400">Se încarcă…</div>
      </div>
    );
  }

  const h = connector.health;
  const canControl = connector.access === 'control' && props.isAdmin;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <button className={btnGhostCls} onClick={props.onBack}>
          ← Conectori
        </button>
        <div>
          <div className="text-lg font-semibold">{connector.name}</div>
          <div className="text-xs text-slate-400">
            {connector.type} • {connector.access === 'control' ? 'citire + control' : 'doar citire'} •
            citește la {connector.intervalS} s{connector.enabled ? '' : ' • oprit'}
          </div>
        </div>
      </div>

      <ErrorBox error={error} />

      <Card title="Stare">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className="inline-flex items-center gap-2">
            <span
              className={`inline-block h-2.5 w-2.5 rounded-full ${h?.status === 'ok' ? 'bg-good' : h?.status === 'error' ? 'bg-bad' : 'bg-slate-500'}`}
            />
            {h?.status === 'ok' ? 'OK' : h?.status === 'error' ? 'Eroare' : (h?.status ?? '—')}
          </span>
          {h?.lastOkAt && <span className="text-slate-400">Ultima citire bună: {fmtTime(h.lastOkAt)}</span>}
          {h?.info &&
            Object.entries(h.info).map(([k, v]) => (
              <span key={k} className="text-slate-400">
                {k}: <span className="text-slate-200">{v}</span>
              </span>
            ))}
          {props.isAdmin && (
            <button className={btnGhostCls} onClick={() => void run(() => api.pollConnector(connector.key))}>
              Citește acum
            </button>
          )}
        </div>
        {h?.status === 'error' && h.lastError && <div className="mt-2 text-sm text-bad">{h.lastError}</div>}
      </Card>

      <Card title="Valori">
        {mine.length === 0 && <div className="text-sm text-slate-500">Nicio valoare încă.</div>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {mine.map((x) => (
            <div key={x.metric} className="rounded-lg bg-panel2 px-3 py-2">
              <div className="text-xs text-slate-400">{METRIC_LABELS[x.metric] ?? x.metric}</div>
              <div className="text-xl font-semibold">{fmtVal(x.metric, x.value)}</div>
              <div className="text-[11px] text-slate-500">{ageText(x.ts)}</div>
            </div>
          ))}
        </div>
      </Card>

      {connector.access === 'control' && (
        <Card title="Control">
          {!props.isAdmin && <div className="text-sm text-slate-400">Contul tău are doar vizualizare.</div>}
          {canControl && connector.type === 'govee-cloud' && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <button className={btnCls} onClick={() => void run(() => api.actConnector(connector.key, 'power', true))}>
                  Pornește aeroterma
                </button>
                <button className={btnGhostCls} onClick={() => void run(() => api.actConnector(connector.key, 'power', false))}>
                  Oprește aeroterma
                </button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-44">
                  <Field label="Temperatură țintă (°C)">
                    <input
                      className={inputCls}
                      type="number"
                      min={5}
                      max={40}
                      step={1}
                      value={targetTemp}
                      onChange={(e) => setTargetTemp(e.target.value)}
                    />
                  </Field>
                </div>
                <button
                  className={btnCls}
                  disabled={targetTemp === ''}
                  onClick={() => void run(() => api.actConnector(connector.key, 'setTargetTemp', Number(targetTemp)))}
                >
                  Setează temperatura
                </button>
              </div>
            </div>
          )}
          {canControl && connector.type === 'lg-webos' && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                <button className={btnCls} onClick={() => void run(() => api.actConnector(connector.key, 'power', true))}>
                  Pornește TV
                </button>
                <button className={btnGhostCls} onClick={() => void run(() => api.actConnector(connector.key, 'power', false))}>
                  Oprește TV
                </button>
                <button
                  className={btnGhostCls}
                  onClick={() => void run(() => api.actConnector(connector.key, 'mute', (m('tv_muted') ?? 0) < 1))}
                >
                  {(m('tv_muted') ?? 0) >= 1 ? 'Pornește sunetul' : 'Oprește sunetul'}
                </button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="w-44">
                  <Field label="Volum (0–100)">
                    <input
                      className={inputCls}
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      value={volume}
                      placeholder={m('tv_volume') !== undefined ? String(Math.round(m('tv_volume') as number)) : ''}
                      onChange={(e) => setVolume(e.target.value)}
                    />
                  </Field>
                </div>
                <button
                  className={btnCls}
                  disabled={volume === ''}
                  onClick={() => void run(() => api.actConnector(connector.key, 'volume', Number(volume)))}
                >
                  Setează volumul
                </button>
              </div>
            </div>
          )}
          {canControl && connector.type === 'shelly' && (
            <div className="flex flex-wrap gap-2">
              <button className={btnCls} onClick={() => void run(() => api.actConnector(connector.key, 'switch', true))}>
                Pornește
              </button>
              <button className={btnGhostCls} onClick={() => void run(() => api.actConnector(connector.key, 'switch', false))}>
                Oprește
              </button>
            </div>
          )}
          {canControl && !['govee-cloud', 'lg-webos', 'shelly'].includes(connector.type) && (
            <div className="text-sm text-slate-400">
              Acest tip nu are controale rapide aici; îl poți comanda din reguli.
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
