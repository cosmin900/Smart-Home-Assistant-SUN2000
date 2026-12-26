import { useCallback, useEffect, useState } from 'react';
import { api, fmtTime, type Connector } from '../api.js';
import { btnCls, btnDangerCls, btnGhostCls, Card, ErrorBox, Field, inputCls } from '../ui.js';

interface Draft {
  json: string;
}

function fullTemplate(type: string): string {
  return JSON.stringify(
    {
      key: '',
      type,
      name: '',
      intervalS: 30,
      access: 'read',
      config: CONFIG_TEMPLATES[type] ?? {},
    },
    null,
    2,
  );
}

function connectorJson(c: Connector): string {
  return JSON.stringify(
    { key: c.key, type: c.type, name: c.name, intervalS: c.intervalS, access: c.access, config: c.config },
    null,
    2,
  );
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
  const [templateType, setTemplateType] = useState<string>('huawei-modbus');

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
      const parsed = JSON.parse(draft.json) as {
        key?: unknown;
        type?: unknown;
        name?: unknown;
        intervalS?: unknown;
        access?: unknown;
        config?: unknown;
      };
      const config = parsed.config;
      if (typeof config !== 'object' || config === null || Array.isArray(config)) {
        throw new Error('Câmpul "config" trebuie să fie un obiect JSON.');
      }
      const name = typeof parsed.name === 'string' ? parsed.name : '';
      if (name.length === 0) throw new Error('Câmpul "name" este obligatoriu.');
      const intervalS = typeof parsed.intervalS === 'number' ? parsed.intervalS : NaN;
      if (!Number.isFinite(intervalS) || intervalS < 1) {
        throw new Error('Câmpul "intervalS" trebuie să fie un număr ≥ 1.');
      }
      const access = parsed.access === 'control' ? 'control' : 'read';
      if (editingKey) {
        const original = connectors.find((c) => c.key === editingKey);
        if (parsed.key !== editingKey || (original !== undefined && parsed.type !== original.type)) {
          throw new Error('Câmpurile "key" și "type" nu se pot schimba la editare.');
        }
        await api.updateConnector(editingKey, {
          name,
          intervalS,
          access,
          config: config as Record<string, unknown>,
        });
      } else {
        if (typeof parsed.key !== 'string' || parsed.key.length === 0) {
          throw new Error('Câmpul "key" este obligatoriu.');
        }
        if (typeof parsed.type !== 'string' || parsed.type.length === 0) {
          throw new Error('Câmpul "type" este obligatoriu.');
        }
        await api.createConnector({
          key: parsed.key,
          type: parsed.type,
          name,
          intervalS,
          access,
          config: config as Record<string, unknown>,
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
                          setDraft({ json: connectorJson(c) });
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
              setTemplateType(type);
              setDraft({ json: fullTemplate(type) });
            }}
          >
            + Conector nou
          </button>
        )}
      </Card>

      {draft && (
        <Card title={editingKey ? `Editează ${editingKey}` : 'Conector nou'}>
          {!editingKey && (
            <div className="mb-3 max-w-xs">
              <Field label="Șablon după tip (regenerează JSON-ul)">
                <select
                  className={inputCls}
                  value={templateType}
                  onChange={(e) => {
                    setTemplateType(e.target.value);
                    setDraft({ json: fullTemplate(e.target.value) });
                  }}
                >
                  {types.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          <Field label="Totul se configurează din acest JSON: key (id-ul conectorului), type, name, intervalS (secunde), access (read/control) și config — setările conectorului (ex. apiKey, host)">
            <textarea className={`${inputCls} font-mono`} rows={14} value={draft.json} onChange={(e) => setDraft({ json: e.target.value })} />
          </Field>
          <div className="mt-4 flex gap-2">
            <button className={btnCls} onClick={() => void save()}>Salvează</button>
            <button className={btnGhostCls} onClick={() => { setDraft(null); setEditingKey(null); }}>Anulează</button>
          </div>
        </Card>
      )}
    </div>
  );
}
