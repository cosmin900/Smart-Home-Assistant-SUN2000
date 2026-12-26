import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { RANGES, SERIES_COLORS, TimeChart, useHistory, type Range, type Series } from '../chart.js';
import { describeId, fmtUnit, fullLabel, parseSensor, roomName, splitId } from '../format.js';
import { useLive } from '../live.js';
import { go } from '../route.js';
import { btnGhostCls, Card, Empty, ErrorBox, inputCls, PageTitle, Segmented } from '../ui.js';

interface Line {
  id: string;
  name: string;
  color: string;
}

function ChartCard(props: { title: string; lines: Line[]; range: Range; energy?: boolean }) {
  const ids = props.lines.map((l) => l.id);
  const history = useHistory(ids, props.range);
  const info = describeId(ids[0]);
  const series: Series[] = useMemo(
    () =>
      props.lines.map((l) => ({
        ...l,
        points: history.data[l.id]?.points ?? [],
        bucketMs: history.data[l.id]?.bucketMs ?? 0,
      })),
    // Lines are derived from ids; history.data changes on every load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [history.data, ids.join('|')],
  );

  // Energy estimated from average power per bucket.
  const totals = props.energy
    ? series.map((s) => {
        const kwh = (sign: 1 | -1) =>
          s.points.reduce((sum, p) => sum + Math.max(0, sign * p.value) * s.bucketMs, 0) / 3.6e9;
        return { s, plus: kwh(1), minus: kwh(-1) };
      })
    : [];

  return (
    <Card title={props.title}>
      <ErrorBox error={history.error} />
      <TimeChart series={series} unit={info.unit} digits={info.digits} from={history.from} to={history.to} loading={history.loading} />
      {totals.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {totals.flatMap(({ s, plus, minus }) =>
            splitId(s.id).metric === 'grid_power_w'
              ? [
                  <Total key="in" label="Importat" kwh={plus} />,
                  <Total key="out" label="Exportat" kwh={minus} />,
                ]
              : [<Total key={s.id} label={s.name} kwh={plus} />],
          )}
        </div>
      )}
    </Card>
  );
}

function Total(props: { label: string; kwh: number }) {
  return (
    <div className="rounded-xl bg-panel2 px-3 py-2">
      <div className="text-xs text-slate-400">{props.label} (estimat)</div>
      <div className="text-lg font-semibold">{fmtUnit(props.kwh, 'kWh', 2)}</div>
    </div>
  );
}

export function Graphs({ focus }: { focus: string | null }) {
  const { latest, connectors } = useLive();
  const [range, setRange] = useState<Range>('24h');
  const [known, setKnown] = useState<string[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    void api.metrics().then((r) => setKnown(r.metrics)).catch(() => undefined);
  }, []);

  const all = [...new Set([...known, ...Object.keys(latest)])].sort();
  const sensorLines = (kind: 'temp' | 'humidity'): Line[] =>
    all
      .filter((id) => parseSensor(splitId(id).metric)?.kind === kind)
      // Colour follows the room: fixed by position in the sorted list.
      .slice(0, SERIES_COLORS.length)
      .map((id, i) => ({ id, name: roomName(parseSensor(splitId(id).metric)!.slug), color: SERIES_COLORS[i] }));
  const temps = sensorLines('temp');
  const humidity = sensorLines('humidity');

  const inverter = connectors.find((c) => c.type === 'huawei-modbus');
  const inv = (metric: string, name: string, slot: number): Line => ({
    id: `${inverter?.key}.${metric}`,
    name,
    color: SERIES_COLORS[slot],
  });

  // One axis per chart: picked values are grouped by unit.
  const custom = new Map<string, Line[]>();
  picked.forEach((id, i) => {
    const unit = describeId(id).unit;
    custom.set(unit, [...(custom.get(unit) ?? []), { id, name: fullLabel(id, connectors), color: SERIES_COLORS[i % 8] }]);
  });

  return (
    <div className="space-y-5">
      <PageTitle title="Grafice" sub="Atinge sau treci cu mouse-ul peste grafic ca să vezi ora și valoarea." />
      <div className="sticky top-0 z-20 -mx-1 bg-bg/95 px-1 py-2">
        <Segmented value={range} options={RANGES} onChange={setRange} />
      </div>

      {focus ? (
        <>
          <button className={btnGhostCls} onClick={() => go('graphs')}>
            ← Toate graficele
          </button>
          <ChartCard title={fullLabel(focus, connectors)} range={range} lines={[{ id: focus, name: fullLabel(focus, connectors), color: SERIES_COLORS[0] }]} />
        </>
      ) : (
        <>
          {all.length === 0 && <Empty title="Încă nu există date de afișat">Adaugă un dispozitiv și revino după prima citire.</Empty>}
          {temps.length > 0 && <ChartCard title="Temperatură" range={range} lines={temps} />}
          {humidity.length > 0 && <ChartCard title="Umiditate" range={range} lines={humidity} />}
          {inverter && (
            <>
              <ChartCard title="Producție și consum" range={range} energy
                lines={[inv('solar_active_power_w', 'Producție', 3), inv('house_consumption_w', 'Consum', 0)]} />
              <ChartCard title="Rețea (+ import / − export)" range={range} energy lines={[inv('grid_power_w', 'Rețea', 2)]} />
            </>
          )}
          {all.length > 0 && (
            <Card title="Grafic ales de tine">
              <select
                className={`${inputCls} max-w-md`}
                value=""
                aria-label="Adaugă o valoare în grafic"
                onChange={(e) => e.target.value && setPicked([...picked, e.target.value].slice(0, 8))}
              >
                <option value="">+ Adaugă o valoare…</option>
                {all.filter((id) => !picked.includes(id)).map((id) => (
                  <option key={id} value={id}>
                    {fullLabel(id, connectors)}
                  </option>
                ))}
              </select>
              <div className="mt-2 flex flex-wrap gap-2">
                {picked.map((id) => (
                  <button key={id} className={`${btnGhostCls} !min-h-0 !py-1 text-xs`} onClick={() => setPicked(picked.filter((x) => x !== id))}>
                    {fullLabel(id, connectors)} ✕
                  </button>
                ))}
              </div>
            </Card>
          )}
          {[...custom.entries()].map(([unit, lines]) => (
            <ChartCard key={unit} title={unit ? `Valori în ${unit}` : 'Valori'} range={range} lines={lines} />
          ))}
        </>
      )}
    </div>
  );
}
