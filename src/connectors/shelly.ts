import { z } from 'zod';
import type { Connector, ConnectorRecord, PollResult, SamplePoint } from './types.js';

export const shellyConfigSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(80),
  /** Switch channel id (Gen2) / relay index (Gen1). */
  channel: z.number().int().min(0).max(7).default(0),
  username: z.string().optional(),
  password: z.string().optional(),
  timeoutMs: z.number().int().min(500).max(15000).default(4000),
});
export type ShellyConfig = z.infer<typeof shellyConfigSchema>;

/**
 * Shelly relay (Gen2 RPC API, Gen1 REST fallback), local network only.
 * Used as the control actuator class (e.g. electric boiler via a
 * DIN-rail Shelly + contactor). Metrics: relay_on, relay_power_w.
 * Action: act('switch', true|false).
 */
export class ShellyConnector implements Connector {
  readonly type = 'shelly';
  private readonly cfg: ShellyConfig;
  private gen2: boolean | null = null;

  constructor(private readonly record: ConnectorRecord) {
    this.cfg = shellyConfigSchema.parse(record.config);
  }

  get key(): string {
    return this.record.key;
  }

  async start(): Promise<void> {}
  async stop(): Promise<void> {}

  private baseUrl(): string {
    return `http://${this.cfg.host}:${this.cfg.port}`;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.cfg.username) {
      const token = Buffer.from(`${this.cfg.username}:${this.cfg.password ?? ''}`).toString('base64');
      h['authorization'] = `Basic ${token}`;
    }
    return h;
  }

  private async rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl()}/rpc/${method}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });
    if (!res.ok) throw new Error(`shelly rpc ${method}: HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  private async gen1(path: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.baseUrl()}${path}`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(this.cfg.timeoutMs),
    });
    if (!res.ok) throw new Error(`shelly gen1 ${path}: HTTP ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async poll(): Promise<PollResult> {
    const samples: SamplePoint[] = [];
    if (this.gen2 !== false) {
      try {
        const st = await this.rpc('Switch.GetStatus', { id: this.cfg.channel });
        this.gen2 = true;
        samples.push({ metric: 'relay_on', value: st['output'] ? 1 : 0 });
        if (typeof st['apower'] === 'number') samples.push({ metric: 'relay_power_w', value: st['apower'] });
        if (typeof st['current'] === 'number') samples.push({ metric: 'relay_current_a', value: st['current'] });
        if (typeof st['voltage'] === 'number') samples.push({ metric: 'relay_voltage_v', value: st['voltage'] });
        return { samples };
      } catch (err) {
        if (this.gen2 === true) throw err;
        this.gen2 = false; // fall through to Gen1
      }
    }
    const st = await this.gen1(`/relay/${this.cfg.channel}`);
    samples.push({ metric: 'relay_on', value: st['ison'] ? 1 : 0 });
    if (typeof st['power'] === 'number') samples.push({ metric: 'relay_power_w', value: st['power'] });
    return { samples };
  }

  async act(output: string, value: unknown): Promise<void> {
    if (output !== 'switch') throw new Error(`unknown output '${output}' (expected 'switch')`);
    const on = value === true || value === 1 || value === 'on';
    if (this.gen2 !== false) {
      try {
        await this.rpc('Switch.Set', { id: this.cfg.channel, on });
        this.gen2 = true;
        return;
      } catch (err) {
        if (this.gen2 === true) throw err;
        this.gen2 = false;
      }
    }
    await this.gen1(`/relay/${this.cfg.channel}?turn=${on ? 'on' : 'off'}`);
  }
}
