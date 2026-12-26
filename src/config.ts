import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Minimal .env loader (no dependency): KEY=VALUE lines, # comments.
function loadEnvFile(): void {
  const path = resolve(process.cwd(), '.env');
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    const key = m[1];
    let value = m[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
loadEnvFile();

function str(key: string, fallback: string): string {
  const v = process.env[key];
  return v === undefined || v === '' ? fallback : v;
}
function num(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  port: num('PORT', 8787),
  host: str('HOST', '0.0.0.0'),
  dataDir: resolve(process.cwd(), str('DATA_DIR', './data')),
  tz: str('TZ', 'Europe/Bucharest'),
  seedAdminUser: str('SEED_ADMIN_USER', ''),
  seedAdminPassword: str('SEED_ADMIN_PASSWORD', ''),
  huawei: {
    // No built-in default: the inverter address is deployment-specific
    // and must come from the environment (keeps published artifacts clean).
    host: str('HUAWEI_HOST', ''),
    port: num('HUAWEI_PORT', 6607),
    unit: num('HUAWEI_UNIT', 0),
    intervalS: num('HUAWEI_INTERVAL_S', 15),
    meterSign: num('METER_SIGN', 1) < 0 ? -1 : 1,
  },
} as const;
