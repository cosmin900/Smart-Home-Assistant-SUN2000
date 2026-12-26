import { useCallback, useEffect, useState } from 'react';
import { api, fmtTime, type Connector } from '../api.js';
import { btnCls, btnDangerCls, btnGhostCls, Card, ErrorBox, Field, inputCls } from '../ui.js';

interface Draft {
  key: string;
  type: string;
  name: string;
  intervalS: number;
  access: 'read' | 'control';
  configJson: string;
}

const CONFIG_TEMPLATES: Record<string, Record<string, unknown>> = {
  'huawei-modbus': { host: '', port: 6607, unit: 0, settleMs: 1000, meterSign: 1 },
  shelly: { host: '', port: 80, channel: 0 },
  'lg-webos': { host: '', port: 3000, secure: false, mac: '' },
  truenas: { baseUrl: '', apiKey: '', verifyTls: false },
  'govee-cloud': { apiKey: '', sku: 'H713C', deviceId: '', baseUrl: 'https://openapi.api.govee.com' },
};

export function Connectors(props: { isAdmin: boolean }) {
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.connectors();
      setConnectors(res.connectors);
      setTypes(res.types);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const save = async () => {
    if (!draft) return;
    setError(null);
    try {
      const config = JSON.parse(draft.configJson) as Record<string, unknown>;
      if (editingKey) {
        const original = connectors.find((c) => c.key === editingKey);
        await api.updateConnector(editingKey, {
          name: draft.name,
          intervalS: draft.intervalS,
          access: draft.access,
          config,
          ...(draft.key !== editingKey ? { newKey: draft.key } : {}),
          ...(original && draft.type !== original.type ? { type: draft.type } : {}),
        });
      } else {
        await api.createConnector({
          key: draft.key,
          type: draft.type,
          name: draft.name,
          intervalS: draft.intervalS,
          access: draft.access,
          config,
          enabled: true,
        });
      }
      setDraft(null);
      setEditingKey(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-6">
      <ErrorBox error={error} />
      <Card title="Conectori">
        <div className="space-y-3">
          {connectors.map((c) => (
            <div key={c.key} className="rounded-lg border border-edge bg-panel2 px-3 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className={`inline-block h-2.5 w-2.5 rounded-full ${c.health?.status === 'ok' ? 'bg-good' : c.health?.status === 'error' ? 'bg-bad' : 'bg-slate-500'}`} />
                <div>
                  <div className="font-medium">
                    {c.name} <span className="text-slate-500">({c.key})</span>
                  </div>
                  <div className="text-xs text-slate-500">
                    {c.type} · la {c.intervalS}s · acces {c.access === 'control' ? 'control' : 'doar citire'}
                    {c.health?.info?.['model'] ? ` · ${c.health.info['model']}` : ''}
                    {c.health?.lastOkAt ? ` · ultima citire ${fmtTime(c.health.lastOkAt)}` : ''}
                  </div>
                  {c.health?.status === 'error' && <div className="text-xs text-bad">{c.health.lastError}</div>}
                </div>
                <div className="ml-auto flex flex-wrap gap-2">
                  {props.isAdmin && (
                    <>
                      <button className={btnGhostCls} onClick={() => void runAction(() => api.pollConnector(c.key))}>
                        Citește acum
                      </button>
                      {c.type === 'shelly' && c.access === 'control' && (
                        <>
                          <button className={btnGhostCls} onClick={() => void runAction(() => api.actConnector(c.key, 'switch', true))}>
                            Pornește
                          </button>
                          <button className={btnGhostCls} onClick={() => void runAction(() => api.actConnector(c.key, 'switch', false))}>
                            Oprește
                          </button>
                        </>
                      )}
                      {c.type === 'lg-webos' && c.access === 'control' && (
                        <>
                          <button className={btnGhostCls} onClick={() => void runAction(() => api.actConnector(c.key, 'power', true))}>
                            Pornește TV
                          </button>
                          <button className={btnGhostCls} onClick={() => void runAction(() => api.actConnector(c.key, 'power', false))}>
                            Oprește TV
                          </button>
                        </>
                      )}
                      {c.type === 'govee-cloud' && c.access === 'control' && (
                        <>
                          <button className={btnGhostCls} onClick={() => void runAction(() => api.actConnector(c.key, 'power', true))}>
                            Pornește aeroterma
                          </button>
                          <button className={btnGhostCls} onClick={() => void runAction(() => api.actConnector(c.key, 'power', false))}>
                            Oprește aeroterma
                          </button>
                        </>
                      )}
                      <button
                        className={btnGhostCls}
                        onClick={() => {
                          setEditingKey(c.key);
                          setDraft({
                            key: c.key,
                            type: c.type,
                            name: c.name,
                            intervalS: c.intervalS,
                            access: c.access,
                            configJson: JSON.stringify(c.config, null, 2),
                          });
                        }}
                      >
                        Editează
                      </button>
                      <button
                        className={btnDangerCls}
                        onClick={() => void runAction(() => api.deleteConnector(c.key))}
                      >
                        Șterge
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          ))}
          {connectors.length === 0 && <div className="text-sm text-slate-500">Niciun conector.</div>}
        </div>
        {props.isAdmin && !draft && (
          <button
            className={`${btnCls} mt-4`}
            onClick={() => {
              const type = types[0] ?? 'huawei-modbus';
              setEditingKey(null);
              setDraft({
                key: '',
                type,
                name: '',
                intervalS: 30,
                access: 'read',
                configJson: JSON.stringify(CONFIG_TEMPLATES[type] ?? {}, null, 2),
              });
            }}
          >
            + Conector nou
          </button>
        )}
      </Card>

      {draft && (
        <Card title={editingKey ? `Editează ${editingKey}` : 'Conector nou'}>
          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Cheie conector (ID unic)">
              <input className={inputCls} value={draft.key} onChange={(e) => setDraft({ ...draft, key: e.target.value })} placeholder="aeroterma, inverter…" />
            </Field>
            <Field label="Tip">
              <select
                className={inputCls}
                value={draft.type}
                onChange={(e) =>
                  setDraft({ ...draft, type: e.target.value, configJson: JSON.stringify(CONFIG_TEMPLATES[e.target.value] ?? {}, null, 2) })
                }
              >
                {types.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Nume">
              <input className={inputCls} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label="Interval citire (secunde)">
              <input className={inputCls} type="number" value={draft.intervalS} onChange={(e) => setDraft({ ...draft, intervalS: Number(e.target.value) })} />
            </Field>
            <Field label="Acces">
              <select className={inputCls} value={draft.access} onChange={(e) => setDraft({ ...draft, access: e.target.value as 'read' | 'control' })}>
                <option value="read">Doar citire</option>
                <option value="control">Control (regulile îl pot comanda)</option>
              </select>
            </Field>
          </div>
          <div className="mt-4">
            <Field label="Config (JSON) — setările tipului (ex. apiKey, host, port)">
              <textarea className={`${inputCls} font-mono`} rows={7} value={draft.configJson} onChange={(e) => setDraft({ ...draft, configJson: e.target.value })} />
            </Field>
          </div>
          <div className="mt-4 flex gap-2">
            <button className={btnCls} onClick={() => void save()}>Salvează</button>
            <button className={btnGhostCls} onClick={() => { setDraft(null); setEditingKey(null); }}>Anulează</button>
          </div>
        </Card>
      )}
    </div>
  );
}
