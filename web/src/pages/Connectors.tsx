import { useState } from 'react';
import { api, type Connector } from '../api.js';
import { Controls } from '../controls.js';
import { ago, describeMetric, fmtMetric } from '../format.js';
import { useLive } from '../live.js';
import { go } from '../route.js';
import { btnCls, btnDangerCls, btnGhostCls, Card, Empty, ErrorBox, Field, inputCls, PageTitle, Status, Toggle } from '../ui.js';

interface FieldSpec {
  name: string;
  label: string;
  type?: 'number' | 'password' | 'checkbox' | 'sign' | 'select';
  options?: [value: string, label: string][];
  hint?: string;
  fallback?: string | number | boolean;
  required?: boolean;
}

const HOST: FieldSpec = { name: 'host', label: 'Adresă IP', required: true, hint: 'ex. 192.168.1.50' };

const TYPES: Record<string, { title: string; about: string; fields: FieldSpec[] }> = {
  'xiaomi-mqtt': {
    title: 'Senzori Xiaomi (gateway)',
    about: 'Temperatură, umiditate și baterie prin Multimode Gateway cu openmiio_agent.',
    fields: [
      { ...HOST, label: 'Adresa IP a gateway-ului' },
      { name: 'port', label: 'Port MQTT', type: 'number', fallback: 1883 },
      { name: 'username', label: 'Utilizator MQTT (dacă are)' },
      { name: 'password', label: 'Parolă MQTT (dacă are)', type: 'password' },
    ],
  },
  tuya: {
    title: 'Priză Gosund / Tuya',
    about: 'Prize din aplicațiile Tuya, Smart Life sau Gosund, controlate local.',
    fields: [
      { ...HOST, label: 'Adresa IP a prizei', hint: 'O găsești în router, în lista de dispozitive' },
      { name: 'deviceId', label: 'Device ID', required: true },
      { name: 'localKey', label: 'Local Key', type: 'password', required: true, hint: '16 caractere, din platforma Tuya' },
      {
        name: 'version',
        label: 'Versiune protocol',
        type: 'select',
        fallback: 'auto',
        options: [['auto', 'Automat'], ['3.3', '3.3'], ['3.4', '3.4'], ['3.5', '3.5'], ['3.1', '3.1']],
      },
    ],
  },
  shelly: {
    title: 'Priză / releu Shelly',
    about: 'Poate fi pornită și oprită, manual sau din reguli.',
    fields: [
      HOST,
      { name: 'port', label: 'Port', type: 'number', fallback: 80 },
      { name: 'channel', label: 'Canal', type: 'number', fallback: 0 },
      { name: 'username', label: 'Utilizator (dacă are)' },
      { name: 'password', label: 'Parolă (dacă are)', type: 'password' },
    ],
  },
  'govee-cloud': {
    title: 'Aerotermă Govee',
    about: 'Pornire, oprire și temperatură țintă, prin contul Govee.',
    fields: [
      { name: 'apiKey', label: 'Cheie API Govee', type: 'password', required: true },
      { name: 'sku', label: 'Model', fallback: 'H713C' },
      { name: 'deviceId', label: 'ID dispozitiv (se completează singur)' },
    ],
  },
  'huawei-modbus': {
    title: 'Invertor Huawei SUN2000',
    about: 'Producție, consum, rețea și surplus solar.',
    fields: [
      HOST,
      { name: 'port', label: 'Port Modbus', type: 'number', fallback: 6607 },
      { name: 'unit', label: 'Slave ID', type: 'number', fallback: 0 },
      { name: 'meterSign', label: 'Semn contor', type: 'sign', fallback: 1 },
    ],
  },
  'lg-webos': {
    title: 'Televizor LG (webOS)',
    about: 'Pornire, oprire, volum.',
    fields: [
      HOST,
      { name: 'port', label: 'Port', type: 'number', fallback: 3000 },
      { name: 'mac', label: 'Adresă MAC (pentru pornire)' },
      { name: 'secure', label: 'Conexiune securizată (port 3001)', type: 'checkbox', fallback: false },
    ],
  },
  truenas: {
    title: 'TrueNAS',
    about: 'Spațiu, alerte și stare NAS.',
    fields: [
      { name: 'baseUrl', label: 'Adresă (URL)', required: true, hint: 'ex. https://nas.local' },
      { name: 'apiKey', label: 'Cheie API', type: 'password', required: true },
      { name: 'verifyTls', label: 'Verifică certificatul TLS', type: 'checkbox', fallback: false },
    ],
  },
};

interface Draft {
  editing: Connector | null;
  key: string;
  type: string;
  name: string;
  intervalS: number;
  control: boolean;
  config: Record<string, unknown>;
  /** Non-null while the raw JSON editor is open. */
  json: string | null;
}

function slug(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

function Editor(props: { initial: Draft; onClose: () => void }) {
  const [draft, setDraft] = useState(props.initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { refresh } = useLive();
  const spec = TYPES[draft.type];
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const setConfig = (name: string, value: unknown) => set({ config: { ...draft.config, [name]: value } });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      let config: Record<string, unknown>;
      if (draft.json !== null) {
        config = JSON.parse(draft.json) as Record<string, unknown>;
      } else {
        config = { ...draft.config };
        for (const f of spec?.fields ?? []) {
          const v = config[f.name];
          if (f.type === 'number' || f.type === 'sign') {
            if (v === '' || v === undefined) config[f.name] = f.fallback;
            else config[f.name] = Number(v);
          } else if (f.type === 'checkbox') config[f.name] = v ?? f.fallback;
          else if (v === '' || v === undefined) {
            if (f.fallback !== undefined) config[f.name] = f.fallback;
            else if (!draft.editing) delete config[f.name];
          }
        }
      }
      const common = {
        name: draft.name.trim(),
        intervalS: draft.intervalS,
        access: draft.control ? 'control' : 'read',
        config,
      };
      const key = draft.key || slug(draft.name);
      if (draft.editing) {
        await api.updateConnector(draft.editing.key, {
          ...common,
          ...(key !== draft.editing.key ? { newKey: key } : {}),
        });
      } else {
        await api.createConnector({ ...common, key, type: draft.type, enabled: true });
      }
      await refresh();
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={draft.editing ? `Editează ${draft.editing.name}` : `Adaugă: ${spec?.title ?? draft.type}`}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nume">
            <input className={inputCls} required value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          {draft.json === null &&
            spec?.fields.map((f) =>
              f.type === 'checkbox' ? (
                <label key={f.name} className="flex items-center gap-2 self-end pb-2 text-sm">
                  <input type="checkbox" checked={Boolean(draft.config[f.name] ?? f.fallback)} onChange={(e) => setConfig(f.name, e.target.checked)} />
                  {f.label}
                </label>
              ) : (
                <Field key={f.name} label={f.label} hint={f.hint}>
                  {f.type === 'sign' ? (
                    <select className={inputCls} value={String(draft.config[f.name] ?? 1)} onChange={(e) => setConfig(f.name, Number(e.target.value))}>
                      <option value="1">Normal (pozitiv = import)</option>
                      <option value="-1">Inversat</option>
                    </select>
                  ) : f.type === 'select' ? (
                    <select className={inputCls} value={String(draft.config[f.name] ?? f.fallback)} onChange={(e) => setConfig(f.name, e.target.value)}>
                      {f.options?.map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      className={inputCls}
                      type={f.type ?? 'text'}
                      required={f.required}
                      autoComplete={f.type === 'password' ? 'new-password' : 'off'}
                      placeholder={f.fallback !== undefined ? String(f.fallback) : ''}
                      value={String(draft.config[f.name] ?? '')}
                      onChange={(e) => setConfig(f.name, e.target.value)}
                    />
                  )}
                </Field>
              ),
            )}
        </div>
        {draft.json !== null && (
          <Field label="Config (JSON)">
            <textarea className={`${inputCls} font-mono`} rows={8} value={draft.json} onChange={(e) => set({ json: e.target.value })} />
          </Field>
        )}
        <label className="flex items-center gap-3 text-sm">
          <Toggle label="Permite comenzi" checked={draft.control} onChange={(control) => set({ control })} />
          Permite comenzi (butoane și reguli pot porni / opri)
        </label>
        <details className="rounded-xl border border-edge p-3 text-sm">
          <summary className="cursor-pointer text-slate-400">Setări avansate</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field label="Citește la fiecare (secunde)">
              <input className={inputCls} type="number" min={5} max={3600} value={draft.intervalS} onChange={(e) => set({ intervalS: Number(e.target.value) })} />
            </Field>
            <Field label="Cheie (ID folosit în valori)" hint="Gol = se face din nume">
              <input className={inputCls} value={draft.key} placeholder={slug(draft.name)} onChange={(e) => set({ key: e.target.value })} />
            </Field>
          </div>
          <button
            type="button"
            className={`${btnGhostCls} mt-3`}
            onClick={() => {
              if (draft.json === null) set({ json: JSON.stringify(draft.config, null, 2) });
              else {
                try {
                  set({ config: JSON.parse(draft.json) as Record<string, unknown>, json: null });
                  setError(null);
                } catch {
                  setError('JSON invalid');
                }
              }
            }}
          >
            {draft.json === null ? 'Editează ca JSON' : 'Înapoi la formular'}
          </button>
        </details>
        <ErrorBox error={error} />
        <div className="flex gap-2">
          <button className={btnCls} disabled={busy}>
            {busy ? 'Se salvează…' : 'Salvează'}
          </button>
          <button type="button" className={btnGhostCls} onClick={props.onClose}>
            Anulează
          </button>
        </div>
      </form>
    </Card>
  );
}

export function Connectors({ isAdmin }: { isAdmin: boolean }) {
  const { connectors, types, latest, refresh } = useLive();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const create = (type: string) => {
    setChoosing(false);
    setDraft({
      editing: null,
      key: '',
      type,
      name: TYPES[type]?.title ?? type,
      intervalS: 30,
      control: type === 'tuya' || type === 'shelly' || type === 'govee-cloud',
      config: {},
      json: TYPES[type] ? null : '{}',
    });
  };

  if (draft) {
    return (
      <div className="space-y-5">
        <Editor initial={draft} onClose={() => setDraft(null)} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageTitle title="Dispozitive" sub="Senzori, prize și aparate conectate la hub.">
        {isAdmin && (
          <button className={btnCls} onClick={() => setChoosing((v) => !v)}>
            + Adaugă dispozitiv
          </button>
        )}
      </PageTitle>
      <ErrorBox error={error} />

      {choosing && (
        <Card title="Ce vrei să adaugi?">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {types.map((t) => (
              <button key={t} onClick={() => create(t)} className="rounded-xl border border-edge bg-panel2 p-3 text-left hover:border-accent">
                <div className="font-medium">{TYPES[t]?.title ?? t}</div>
                <div className="mt-1 text-xs text-slate-400">{TYPES[t]?.about}</div>
              </button>
            ))}
          </div>
        </Card>
      )}

      {connectors.length === 0 && !choosing && <Empty title="Niciun dispozitiv">Apasă „Adaugă dispozitiv” ca să începi.</Empty>}

      <div className="grid gap-4 lg:grid-cols-2">
        {connectors.map((c) => {
          const values = Object.entries(latest)
            .filter(([id]) => id.startsWith(`${c.key}.`))
            .slice(0, 4);
          return (
            <Card key={c.key}>
              <div className="flex flex-wrap items-center gap-2">
                <button className="min-w-0 flex-1 text-left" onClick={() => go('device', c.key)}>
                  <div className="truncate font-semibold hover:text-accent">{c.name}</div>
                  <div className="text-xs text-slate-500">
                    {TYPES[c.type]?.title ?? c.type}
                    {c.health?.lastOkAt ? ` · ${ago(c.health.lastOkAt)}` : ''}
                  </div>
                </button>
                <Status status={c.enabled ? c.health?.status : 'disabled'} />
              </div>
              {c.health?.status === 'error' && <div className="mt-2 text-xs text-bad">{c.health.lastError}</div>}
              {values.length > 0 && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {values.map(([id, v]) => {
                    const metric = id.slice(c.key.length + 1);
                    return (
                      <div key={id} className="rounded-lg bg-panel2 px-2 py-1">
                        <div className="truncate text-[11px] text-slate-500">{describeMetric(metric).label}</div>
                        <div className="text-sm font-semibold">{fmtMetric(metric, v.value)}</div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="mt-3">
                <Controls connector={c} isAdmin={isAdmin} />
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className={btnGhostCls} onClick={() => go('device', c.key)}>
                  Deschide
                </button>
                {isAdmin && (
                  <>
                    <button
                      className={btnGhostCls}
                      onClick={() =>
                        setDraft({
                          editing: c,
                          key: c.key,
                          type: c.type,
                          name: c.name,
                          intervalS: c.intervalS,
                          control: c.access === 'control',
                          config: c.config,
                          json: TYPES[c.type] ? null : JSON.stringify(c.config, null, 2),
                        })
                      }
                    >
                      Editează
                    </button>
                    <button
                      className={btnDangerCls}
                      onClick={() => {
                        if (window.confirm(`Ștergi „${c.name}”? Regulile care îl folosesc nu vor mai funcționa.`)) {
                          void run(() => api.deleteConnector(c.key));
                        }
                      }}
                    >
                      Șterge
                    </button>
                  </>
                )}
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
