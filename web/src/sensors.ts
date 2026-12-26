/** Temperature / humidity sensors found among the latest values. */
import { parseSensor, roomName, splitId } from './format.js';

export interface Sensor {
  connector: string;
  slug: string;
  name: string;
  temp?: { id: string; value: number; ts: number };
  humidity?: { id: string; value: number; ts: number };
  battery?: { id: string; value: number; ts: number };
}

export function findSensors(latest: Record<string, { value: number; ts: number }>): Sensor[] {
  const out = new Map<string, Sensor>();
  for (const [id, v] of Object.entries(latest)) {
    const { connector, metric } = splitId(id);
    const parsed = parseSensor(metric);
    if (!parsed) continue;
    const key = `${connector}.${parsed.slug}`;
    const sensor = out.get(key) ?? { connector, slug: parsed.slug, name: roomName(parsed.slug) };
    sensor[parsed.kind] = { id, ...v };
    out.set(key, sensor);
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'ro'));
}
