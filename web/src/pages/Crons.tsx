import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Card } from '../ui.js';

export function Crons() {
  const [jobs, setJobs] = useState<{ name: string; expr: string; description: string; nextRun: string | null }[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .crons()
      .then((res) => setJobs(res.jobs))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  return (
    <Card title="Joburi programate (sistem + pollere + motor reguli)">
      {error && <div className="mb-3 text-bad">{error}</div>}
      <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-slate-400">
            <th className="py-2 pr-4 font-medium">Job</th>
            <th className="py-2 pr-4 font-medium">Program</th>
            <th className="py-2 pr-4 font-medium">Descriere</th>
            <th className="py-2 font-medium">Următoarea rulare</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.name} className="border-t border-edge">
              <td className="py-2 pr-4 font-mono">{j.name}</td>
              <td className="py-2 pr-4 font-mono text-slate-400">{j.expr}</td>
              <td className="py-2 pr-4 text-slate-300">{j.description}</td>
              <td className="py-2 text-slate-400">{j.nextRun ? new Date(j.nextRun).toLocaleString('ro-RO') : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </Card>
  );
}
