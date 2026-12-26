import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { btnGhostCls, Card, MiniChart } from '../ui.js';

type Range = 'today' | '7d' | '30d';

export function Energy() {
  const [range, setRange] = useState<Range>('today');
  const [production, setProduction] = useState<{ ts: number; value: number }[]>([]);
  const [grid, setGrid] = useState<{ ts: number; value: number }[]>([]);
  const [consumption, setConsumption] = useState<{ ts: number; value: number }[]>([]);
  const [error, setError] = useState<string | null>(null);

  const { from, to, resolution } = useMemo(() => {
    const now = Date.now();
    if (range === 'today') {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      return { from: start.getTime(), to: now, resolution: 'raw' as const };
    }
    const days = range === '7d' ? 7 : 30;
    return { from: now - days * 24 * 3600 * 1000, to: now, resolution: 'hour' as const };
  }, [range]);

  useEffect(() => {
    let alive = true;
    setError(null);
    Promise.all([
      api.history('inverter.solar_active_power_w', from, to, resolution),
      api.history('inverter.grid_power_w', from, to, resolution),
      api.history('inverter.house_consumption_w', from, to, resolution),
    ])
      .then(([p, g, c]) => {
        if (!alive) return;
        setProduction(p.points);
        setGrid(g.points);
        setConsumption(c.points);
      })
      .catch((err) => alive && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, [from, to, resolution]);

  return (
    <div className="space-y-6">
      <div className="flex gap-2">
        {(
          [
            ['today', 'Azi'],
            ['7d', '7 zile'],
            ['30d', '30 zile'],
          ] as [Range, string][]
        ).map(([r, label]) => (
          <button key={r} className={range === r ? 'rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-black' : btnGhostCls} onClick={() => setRange(r)}>
            {label}
          </button>
        ))}
      </div>
      {error && <div className="text-bad">Eroare: {error}</div>}
      <Card title="Producție solară (W)">
        <MiniChart points={production} color="#f5b942" unit="W" />
      </Card>
      <Card title="Consum casă (W)">
        <MiniChart points={consumption} color="#60a5fa" unit="W" />
      </Card>
      <Card title="Rețea (W) — pozitiv = import, negativ = export">
        <MiniChart points={grid} color="#4ade80" unit="W" />
      </Card>
    </div>
  );
}
