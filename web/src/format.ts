/** Friendly names, units and formatting for metric ids (`connector.metric`). */
import type { Connector } from './api.js';

export interface MetricInfo {
  label: string;
  unit: string;
  digits: number;
  boolean?: boolean;
}

const KNOWN: Record<string, [string, string, number]> = {
  solar_active_power_w: ['Producție solară', 'W', 0],
  solar_input_power_w: ['Putere panouri (DC)', 'W', 0],
  solar_peak_power_today_w: ['Vârf producție azi', 'W', 0],
  solar_surplus_w: ['Surplus solar', 'W', 0],
  solar_daily_yield_kwh: ['Producție azi', 'kWh', 2],
  solar_total_yield_kwh: ['Producție totală', 'kWh', 0],
  house_consumption_w: ['Consum casă', 'W', 0],
  grid_power_w: ['Rețea (+ import / − export)', 'W', 0],
  grid_voltage_v: ['Tensiune rețea', 'V', 1],
  grid_frequency_hz: ['Frecvență rețea', 'Hz', 2],
  inverter_temp_c: ['Temperatură invertor', '°C', 1],
  inverter_status_code: ['Cod stare invertor', '', 0],
  inverter_fault_code: ['Cod eroare invertor', '', 0],
  relay_power_w: ['Putere consumată', 'W', 0],
  relay_current_a: ['Curent', 'A', 2],
  relay_voltage_v: ['Tensiune', 'V', 1],
  heater_target_temp_c: ['Temperatură țintă', '°C', 0],
  heater_current_temp_c: ['Temperatură aerotermă', '°C', 1],
  heater_mode: ['Mod de lucru', '', 0],
  tv_volume: ['Volum', '', 0],
  nas_uptime_s: ['Pornit de', 's', 0],
  nas_memory_gb: ['Memorie', 'GB', 1],
  nas_alerts_total: ['Alerte active', '', 0],
  nas_alerts_critical: ['Alerte critice', '', 0],
  nas_disks: ['Discuri', '', 0],
};

const BOOLEANS: Record<string, string> = {
  relay_on: 'Priză pornită',
  heater_on: 'Aerotermă pornită',
  heater_online: 'Aerotermă online',
  tv_power_on: 'TV pornit',
  tv_screen_on: 'Ecran TV pornit',
  tv_muted: 'TV fără sunet',
  meter_online: 'Contor online',
  gateway_online: 'Gateway online',
  nas_pools_healthy: 'Volume NAS sănătoase',
};

const SENSOR = /^(temp|humidity|battery)_(.+?)_(c|pct)$/;

export function roomName(slug: string): string {
  const mac = slug.match(/^mac_[0-9a-f]*([0-9a-f]{2})([0-9a-f]{2})$/);
  if (mac) return `Senzor ${mac[1]}:${mac[2]}`;
  const text = slug.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function parseSensor(metric: string): { kind: 'temp' | 'humidity' | 'battery'; slug: string } | null {
  const m = metric.match(SENSOR);
  return m ? { kind: m[1] as 'temp' | 'humidity' | 'battery', slug: m[2] } : null;
}

export function describeMetric(metric: string): MetricInfo {
  if (metric in BOOLEANS) return { label: BOOLEANS[metric], unit: '', digits: 0, boolean: true };
  const known = KNOWN[metric];
  if (known) return { label: known[0], unit: known[1], digits: known[2] };
  const sensor = parseSensor(metric);
  if (sensor) {
    const room = roomName(sensor.slug);
    if (sensor.kind === 'temp') return { label: `Temperatură ${room}`, unit: '°C', digits: 1 };
    if (sensor.kind === 'humidity') return { label: `Umiditate ${room}`, unit: '%', digits: 0 };
    return { label: `Baterie ${room}`, unit: '%', digits: 0 };
  }
  const pool = metric.match(/^pool_(.+)_used_pct$/);
  if (pool) return { label: `Spațiu folosit ${pool[1]}`, unit: '%', digits: 1 };
  const unit: Record<string, string> = { w: 'W', kwh: 'kWh', v: 'V', a: 'A', c: '°C', pct: '%', hz: 'Hz', s: 's' };
  return { label: metric.replace(/_/g, ' '), unit: unit[metric.split('_').pop() ?? ''] ?? '', digits: 1 };
}

export function splitId(id: string): { connector: string; metric: string } {
  const dot = id.indexOf('.');
  return { connector: id.slice(0, dot), metric: id.slice(dot + 1) };
}

export function describeId(id: string): MetricInfo {
  return describeMetric(splitId(id).metric);
}

/** "Temperatură Living · Senzori" — the device name is added only when it helps. */
export function fullLabel(id: string, connectors: Connector[]): string {
  const { connector, metric } = splitId(id);
  if (!metric) return id;
  const name = connectors.find((c) => c.key === connector)?.name ?? connector;
  return `${describeMetric(metric).label} · ${name}`;
}

const nf = (digits: number) =>
  new Intl.NumberFormat('ro-RO', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function fmtNumber(value: number, digits = 1): string {
  return nf(digits).format(value);
}

export function fmtUnit(value: number | undefined, unit: string, digits = 1): string {
  if (value === undefined || !Number.isFinite(value)) return '—';
  if (unit === 'W' && Math.abs(value) >= 1000) return `${nf(2).format(value / 1000)} kW`;
  if (unit === 's') {
    const d = Math.floor(value / 86400);
    const h = Math.floor((value % 86400) / 3600);
    return d > 0 ? `${d} z ${h} h` : `${h} h ${Math.floor((value % 3600) / 60)} min`;
  }
  return `${nf(digits).format(value)}${unit ? ` ${unit}` : ''}`;
}

export function fmtMetric(metric: string, value: number | undefined): string {
  if (value === undefined) return '—';
  const info = describeMetric(metric);
  if (info.boolean) return value >= 1 ? 'Da' : 'Nu';
  return fmtUnit(value, info.unit, info.digits);
}

export function ago(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 10) return 'chiar acum';
  if (s < 60) return `acum ${s} s`;
  if (s < 3600) return `acum ${Math.floor(s / 60)} min`;
  if (s < 86400) return `acum ${Math.floor(s / 3600)} h`;
  return `acum ${Math.floor(s / 86400)} zile`;
}
