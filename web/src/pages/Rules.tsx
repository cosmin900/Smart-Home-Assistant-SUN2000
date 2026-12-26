import { useCallback, useEffect, useState } from 'react';
import { api, type Rule, type RuleEvent } from '../api.js';
import { ago, parseSensor, splitId } from '../format.js';
import { useLive } from '../live.js';
import { RuleEditor } from '../rules/Editor.js';
import { describeRule, draftFromRule, TEMPLATES, toDefinition, type Draft, type Template } from '../rules/model.js';
import { Badge, btnCls, btnDangerCls, btnGhostCls, Card, Empty, ErrorBox, PageTitle, Toggle } from '../ui.js';

export function Rules({ isAdmin }: { isAdmin: boolean }) {
  const { connectors, latest, ruleTick } = useLive();
  const [rules, setRules] = useState<Rule[]>([]);
  const [events, setEvents] = useState<RuleEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: number | null; draft: Draft } | null>(null);
  const [choosing, setChoosing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, e] = await Promise.all([api.rules(), api.ruleEvents(200)]);
      setRules(r.rules);
      setEvents(e.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, ruleTick]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const start = (template: Template) => {
    const ids = Object.keys(latest).sort();
    const target = connectors.find((c) => c.access === 'control' && c.outputs.some((o) => o.kind === 'boolean'));
    const inverter = connectors.find((c) => c.type === 'huawei-modbus');
    setChoosing(false);
    setEditing({
      id: null,
      draft: template.build({
        temp: ids.find((id) => parseSensor(splitId(id).metric)?.kind === 'temp') ?? '',
        surplus: inverter ? `${inverter.key}.solar_surplus_w` : '',
        device: [target?.key ?? '', target?.outputs.find((o) => o.kind === 'boolean')?.id ?? ''],
      }),
    });
  };

  if (editing) {
    return (
      <RuleEditor
        initial={editing.draft}
        isNew={editing.id === null}
        onCancel={() => setEditing(null)}
        onSave={async (d) => {
          const body = { name: d.name, enabled: d.enabled, dryRun: d.dryRun, definition: toDefinition(d) };
          if (editing.id === null) await api.createRule(body);
          else await api.updateRule(editing.id, body);
          setEditing(null);
          await load();
        }}
      />
    );
  }

  return (
    <div className="space-y-5">
      <PageTitle title="Reguli" sub="Hub-ul pornește și oprește dispozitivele când condițiile sunt îndeplinite.">
        {isAdmin && (
          <button className={btnCls} onClick={() => setChoosing((v) => !v)}>
            + Regulă nouă
          </button>
        )}
      </PageTitle>
      <ErrorBox error={error} />

      {(choosing || (isAdmin && rules.length === 0)) && (
        <Card title="Pornește de la un model">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {TEMPLATES.map((t) => (
              <button key={t.id} onClick={() => start(t)} className="rounded-xl border border-edge bg-panel2 p-3 text-left hover:border-accent">
                <div className="font-medium">{t.title}</div>
                <div className="mt-1 text-xs text-slate-400">{t.about}</div>
              </button>
            ))}
          </div>
        </Card>
      )}

      {rules.length === 0 && !isAdmin && <Empty title="Nicio regulă încă" />}

      <div className="space-y-3">
        {rules.map((rule) => {
          const text = rule.definition ? describeRule(rule.definition, connectors) : null;
          const last = events.find((e) => e.ruleId === rule.id && e.kind !== 'action_ok');
          return (
            <Card key={rule.id} className={rule.enabled ? '' : 'opacity-60'}>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{rule.name}</span>
                    {rule.dryRun && <Badge tone="warn">mod test</Badge>}
                  </div>
                  {text ? (
                    <div className="mt-1 text-sm text-slate-300">
                      {text.when} → <b>{text.then}</b>
                      {text.otherwise && <span className="text-slate-500"> · altfel {text.otherwise}</span>}
                    </div>
                  ) : (
                    <div className="mt-1 text-sm text-bad">Definiție invalidă</div>
                  )}
                  {last && (
                    <div className="mt-1 text-xs text-slate-500">
                      {last.kind === 'fired' ? 'S-a declanșat' : last.kind === 'released' ? 'S-a oprit' : last.kind === 'skipped' ? 'În așteptare' : 'Eroare'}{' '}
                      {ago(last.ts)}
                      {last.kind === 'action_error' && <span className="text-bad"> · {String(last.detail.error ?? '')}</span>}
                    </div>
                  )}
                </div>
                {isAdmin && (
                  <Toggle label={`Activează ${rule.name}`} checked={rule.enabled}
                    onChange={(enabled) => void run(() => api.updateRule(rule.id, { enabled }))} />
                )}
              </div>
              {isAdmin && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button className={btnGhostCls} onClick={() => setEditing({ id: rule.id, draft: draftFromRule(rule) })}>
                    Editează
                  </button>
                  <button className={btnGhostCls} onClick={() => void run(() => api.updateRule(rule.id, { dryRun: !rule.dryRun }))}>
                    {rule.dryRun ? 'Treci pe real' : 'Treci pe test'}
                  </button>
                  <button className={`${btnDangerCls} ml-auto`}
                    onClick={() => {
                      if (window.confirm(`Ștergi regula „${rule.name}”?`)) void run(() => api.deleteRule(rule.id));
                    }}>
                    Șterge
                  </button>
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
