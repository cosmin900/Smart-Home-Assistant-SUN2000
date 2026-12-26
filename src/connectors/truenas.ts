import { z } from 'zod';
import { httpJson } from '../lib/http.js';
import type { Connector, ConnectorRecord, PollResult, SamplePoint } from './types.js';

export const truenasConfigSchema = z.object({
  /** Base URL of the NAS, no trailing path (e.g. https://nas.local:880) */
  baseUrl: z.string().url(),
  apiKey: z.string().min(1),
  /** TrueNAS uses a self-signed cert on the LAN by default. */
  verifyTls: z.boolean().default(false),
  timeoutMs: z.number().int().min(1000).max(30000).default(8000),
});
export type TruenasConfig = z.infer<typeof truenasConfigSchema>;

interface SystemInfo {
  version?: string;
  hostname?: string;
  model?: string;
  uptime_seconds?: number;
  physmem?: number;
}
interface Pool {
  name?: string;
  status?: string;
  size?: number;
  allocated?: number;
}
interface Alert {
  level?: string;
  dismissed?: boolean;
}

/**
 * TrueNAS SCALE via its REST API v2.0 (API key auth).
 * Read-only metrics: uptime, pool usage/health, alert counts, disk count.
 * Create the key in TrueNAS: System -> API Keys -> Add.
 */
export class TruenasConnector implements Connector {
  readonly type = 'truenas';
  private readonly cfg: TruenasConfig;

  constructor(private readonly record: ConnectorRecord) {
    this.cfg = truenasConfigSchema.parse(record.config);
  }

  get key(): string {
    return this.record.key;
  }

  async start(): Promise<void> {}
  async stop(): Promise<void> {}

  private get<T>(path: string): Promise<T> {
    return httpJson<T>(`${this.cfg.baseUrl.replace(/\/$/, '')}${path}`, {
      headers: { authorization: `Bearer ${this.cfg.apiKey}` },
      timeoutMs: this.cfg.timeoutMs,
      rejectUnauthorized: this.cfg.verifyTls,
    });
  }

  async poll(): Promise<PollResult> {
    const samples: SamplePoint[] = [];
    const info: Record<string, string> = {};

    const sys = await this.get<SystemInfo>('/api/v2.0/system/info');
    if (typeof sys.uptime_seconds === 'number') samples.push({ metric: 'nas_uptime_s', value: sys.uptime_seconds });
    if (typeof sys.physmem === 'number') {
      samples.push({ metric: 'nas_memory_gb', value: Math.round((sys.physmem / 2 ** 30) * 10) / 10 });
    }
    if (sys.hostname) info['hostname'] = sys.hostname;
    if (sys.version) info['version'] = sys.version;
    if (sys.model) info['model'] = sys.model;

    try {
      const pools = await this.get<Pool[]>('/api/v2.0/pool');
      let allOnline = pools.length > 0;
      for (const pool of pools) {
        if (!pool.name) continue;
        const safe = pool.name.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
        if (typeof pool.size === 'number' && typeof pool.allocated === 'number' && pool.size > 0) {
          samples.push({
            metric: `pool_${safe}_used_pct`,
            value: Math.round((pool.allocated / pool.size) * 1000) / 10,
          });
        }
        if (pool.status !== 'ONLINE') allOnline = false;
      }
      samples.push({ metric: 'nas_pools_healthy', value: allOnline ? 1 : 0 });
    } catch {
      // pool data is best-effort beyond system info
    }

    try {
      const alerts = await this.get<Alert[]>('/api/v2.0/alert/list');
      const active = alerts.filter((a) => !a.dismissed);
      samples.push({ metric: 'nas_alerts_total', value: active.length });
      samples.push({
        metric: 'nas_alerts_critical',
        value: active.filter((a) => ['CRITICAL', 'ALERT', 'EMERGENCY'].includes(a.level ?? '')).length,
      });
    } catch {
      // alerts best-effort
    }

    try {
      const disks = await this.get<unknown[]>('/api/v2.0/disk');
      samples.push({ metric: 'nas_disks', value: disks.length });
    } catch {
      // disk list best-effort
    }

    return { samples, info };
  }
}
