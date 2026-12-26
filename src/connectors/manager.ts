import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.js';
import { connectors as connectorsTable, samples as samplesTable } from '../db/schema.js';
import {
  metricId,
  type Connector,
  type ConnectorFactory,
  type ConnectorHealth,
  type ConnectorRecord,
  type PollResult,
} from './types.js';

export interface LatestValue {
  value: number;
  ts: number;
}

export type SamplesListener = (
  connectorKey: string,
  result: PollResult,
  ts: number,
) => void;

interface Runtime {
  record: ConnectorRecord;
  instance: Connector;
  health: ConnectorHealth;
  timer: NodeJS.Timeout | null;
  running: boolean;
  stopped: boolean;
}

export class ConnectorManager {
  private readonly factories = new Map<string, ConnectorFactory>();
  private readonly runtimes = new Map<string, Runtime>();
  private readonly latest = new Map<string, LatestValue>();
  private readonly listeners = new Set<SamplesListener>();

  constructor(private readonly db: Db) {}

  registerFactory(type: string, factory: ConnectorFactory): void {
    this.factories.set(type, factory);
  }

  onSamples(fn: SamplesListener): void {
    this.listeners.add(fn);
  }

  async loadFromDb(): Promise<void> {
    const rows = await this.db.select().from(connectorsTable);
    for (const row of rows) {
      const record = rowToRecord(row);
      if (!record.enabled) continue;
      await this.addRuntime(record);
    }
  }

  private async addRuntime(record: ConnectorRecord): Promise<void> {
    const factory = this.factories.get(record.type);
    if (!factory) throw new Error(`no factory registered for connector type '${record.type}'`);
    const instance = factory(record);
    await instance.start();
    const rt: Runtime = {
      record,
      instance,
      health: { status: 'pending', lastOkAt: null, lastError: null, consecutiveErrors: 0, info: {} },
      timer: null,
      running: false,
      stopped: false,
    };
    this.runtimes.set(record.key, rt);
    this.schedule(rt, 250); // first poll almost immediately
  }

  private schedule(rt: Runtime, delayMs: number): void {
    if (rt.stopped) return;
    rt.timer = setTimeout(() => {
      void this.runPoll(rt).finally(() => {
        if (rt.stopped) return;
        const backoff = Math.min(rt.health.consecutiveErrors, 3);
        const interval = rt.record.intervalS * 1000 * (backoff > 0 ? 2 ** backoff : 1);
        this.schedule(rt, interval);
      });
    }, delayMs);
    rt.timer.unref?.();
  }

  private async runPoll(rt: Runtime): Promise<void> {
    if (rt.running || rt.stopped) return;
    rt.running = true;
    const ts = Date.now();
    try {
      const result = await rt.instance.poll();
      rt.health.status = 'ok';
      rt.health.lastOkAt = ts;
      rt.health.lastError = null;
      rt.health.consecutiveErrors = 0;
      if (result.info) rt.health.info = { ...rt.health.info, ...result.info };
      const configUpdates = rt.instance.takeConfigUpdates?.();
      if (configUpdates) {
        rt.record.config = { ...rt.record.config, ...configUpdates };
        await this.db
          .update(connectorsTable)
          .set({ config: JSON.stringify(rt.record.config) })
          .where(eq(connectorsTable.key, rt.record.key));
      }
      if (result.samples.length > 0) {
        await this.db.insert(samplesTable).values(
          result.samples.map((s) => ({
            ts,
            connectorKey: rt.record.key,
            metric: s.metric,
            value: s.value,
          })),
        );
        for (const s of result.samples) {
          this.latest.set(metricId(rt.record.key, s.metric), { value: s.value, ts });
        }
      }
      for (const fn of this.listeners) {
        try {
          fn(rt.record.key, result, ts);
        } catch {
          // listeners must never break polling
        }
      }
    } catch (err) {
      rt.health.status = 'error';
      rt.health.lastError = err instanceof Error ? err.message : String(err);
      rt.health.consecutiveErrors += 1;
    } finally {
      rt.running = false;
    }
  }

  async pollNow(key: string): Promise<void> {
    const rt = this.runtimes.get(key);
    if (!rt) throw new Error(`connector '${key}' is not running`);
    await this.runPoll(rt);
  }

  async act(key: string, output: string, value: unknown): Promise<void> {
    const rt = this.runtimes.get(key);
    if (!rt) throw new Error(`connector '${key}' is not running`);
    if (rt.record.access !== 'control') {
      throw new Error(`connector '${key}' is read-only (access != control)`);
    }
    if (!rt.instance.act) throw new Error(`connector '${key}' does not support actions`);
    await rt.instance.act(output, value);
    // Reflect the new state quickly instead of waiting for the next interval.
    await this.runPoll(rt);
  }

  /** Called after a connector row is created/updated/deleted via the API. */
  async reloadConnector(key: string): Promise<void> {
    await this.removeRuntime(key);
    const rows = await this.db
      .select()
      .from(connectorsTable)
      .where(eq(connectorsTable.key, key));
    if (rows.length === 0) return;
    const record = rowToRecord(rows[0]);
    if (record.enabled) await this.addRuntime(record);
  }

  private async removeRuntime(key: string): Promise<void> {
    const rt = this.runtimes.get(key);
    if (!rt) return;
    rt.stopped = true;
    if (rt.timer) clearTimeout(rt.timer);
    try {
      await rt.instance.stop();
    } catch {
      // ignore stop errors
    }
    this.runtimes.delete(key);
  }

  async stopAll(): Promise<void> {
    for (const key of [...this.runtimes.keys()]) await this.removeRuntime(key);
  }

  /** The running driver, for features beyond poll/act. */
  getInstance(key: string): Connector | undefined {
    return this.runtimes.get(key)?.instance;
  }

  /** Keep the running record in step after a config change applied live. */
  setRunningConfig(key: string, cfg: Record<string, unknown>): void {
    const rt = this.runtimes.get(key);
    if (rt) rt.record.config = cfg;
  }

  /** Move cached values to new metric ids after a metric was renamed. */
  renameLatest(from: string, to: string): void {
    const value = this.latest.get(from);
    if (!value) return;
    this.latest.delete(from);
    this.latest.set(to, value);
  }

  /** Forget cached values of a connector that was renamed or deleted. */
  forgetLatest(key: string): void {
    for (const id of [...this.latest.keys()]) {
      if (id.startsWith(`${key}.`)) this.latest.delete(id);
    }
  }

  getHealth(key: string): ConnectorHealth | null {
    return this.runtimes.get(key)?.health ?? null;
  }

  listHealth(): Record<string, ConnectorHealth> {
    const out: Record<string, ConnectorHealth> = {};
    for (const [key, rt] of this.runtimes) out[key] = rt.health;
    return out;
  }

  /** Latest values keyed by canonical metric id (`connector.metric`). */
  getLatest(): Record<string, LatestValue> {
    return Object.fromEntries(this.latest);
  }

  getLatestValue(id: string): LatestValue | undefined {
    return this.latest.get(id);
  }
}

export function rowToRecord(row: typeof connectorsTable.$inferSelect): ConnectorRecord {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(row.config) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return {
    id: row.id,
    key: row.key,
    type: row.type,
    name: row.name,
    config: parsed,
    intervalS: row.intervalS,
    access: row.access === 'control' ? 'control' : 'read',
    enabled: row.enabled === 1,
  };
}
