import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import TuyAPI from 'tuyapi';
import { z } from 'zod';
import type { Connector, ConnectorRecord, PollResult, SamplePoint } from './types.js';

export const TUYA_VERSIONS = ['3.3', '3.4', '3.5', '3.1'] as const;
type Version = (typeof TUYA_VERSIONS)[number];

export const tuyaConfigSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(6668),
  deviceId: z.string().trim().min(10, 'deviceId: copy the Device ID from the Tuya platform'),
  localKey: z.string().trim().length(16, 'localKey: the Local Key has exactly 16 characters'),
  version: z.enum(['auto', ...TUYA_VERSIONS]).default('auto'),
  /** Data point of the relay: 1 on plugs, 1..n on power strips. */
  switchDp: z.number().int().min(1).max(255).default(1),
});
export type TuyaConfig = z.infer<typeof tuyaConfigSchema>;

type Dps = Record<string, unknown>;

interface Session {
  device: TuyAPI;
  /** Latest data points, including the ones the plug pushes on its own. */
  dps: Dps;
  read(): Promise<Dps>;
}

/**
 * Tuya Wi-Fi smart plug (Gosund, Smart Life, Tuya Smart apps), controlled over
 * the local network with the device's Local Key. Metrics: relay_on and, on
 * metering plugs, relay_power_w / relay_current_a / relay_voltage_v.
 * Action: act('switch', true|false).
 *
 * A connection is opened per operation: these plugs accept very few clients at
 * once, so the hub must not hold one open.
 */
export class TuyaConnector implements Connector {
  readonly type = 'tuya';
  private readonly cfg: TuyaConfig;
  private lastVersion: Version | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly record: ConnectorRecord) {
    this.cfg = tuyaConfigSchema.parse(record.config);
  }

  get key(): string {
    return this.record.key;
  }

  async start(): Promise<void> {}

  async stop(): Promise<void> {
    await this.queue.catch(() => {});
  }

  async poll(): Promise<PollResult> {
    return this.session(async (s) => {
      if (isNumber(s.dps['19']) || isNumber(s.dps['5'])) {
        // Metering values are only updated on request.
        void s.device.refresh({ schema: true }).catch(() => {});
        await sleep(300);
        await s.read();
      }
      return { samples: this.samples(s.dps), info: { protocol: this.lastVersion ?? '' } };
    });
  }

  async act(output: string, value: unknown): Promise<void> {
    if (output !== 'switch') throw new Error(`unknown output '${output}' (expected 'switch')`);
    const on = value === true || value === 1 || value === 'on';
    const dp = String(this.cfg.switchDp);
    await this.session(async (s) => {
      if (s.dps[dp] === on) return;
      // A plug does not reliably answer a command, so read the state back instead.
      await s.device.set({ dps: this.cfg.switchDp, set: on, shouldWaitForResponse: false });
      for (let attempt = 0; attempt < 3; attempt++) {
        await sleep(400);
        if ((await s.read())[dp] === on) return;
      }
      throw new Error(`priza nu a confirmat comanda de ${on ? 'pornire' : 'oprire'}`);
    });
  }

  private samples(dps: Dps): SamplePoint[] {
    const state = dps[String(this.cfg.switchDp)];
    if (typeof state !== 'boolean') {
      throw new Error(`data point ${this.cfg.switchDp} is not a switch (got: ${Object.keys(dps).join(', ')})`);
    }
    const samples: SamplePoint[] = [{ metric: 'relay_on', value: state ? 1 : 0 }];
    // Current in mA, power in 0.1 W, voltage in 0.1 V. Newer plugs use data
    // points 18/19/20, older ones 4/5/6.
    const [current, power, voltage] = isNumber(dps['19']) ? ['18', '19', '20'] : ['4', '5', '6'];
    const p = dps[power];
    const v = dps[voltage];
    const c = dps[current];
    if (isNumber(p) && isNumber(v)) {
      samples.push({ metric: 'relay_power_w', value: p / 10 });
      samples.push({ metric: 'relay_voltage_v', value: v / 10 });
      if (isNumber(c)) samples.push({ metric: 'relay_current_a', value: c / 1000 });
    }
    return samples;
  }

  /** Runs one operation at a time on a fresh, verified connection. */
  private session<T>(fn: (s: Session) => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => {}).then(async () => {
      const s = await this.open();
      try {
        return await fn(s);
      } finally {
        s.device.disconnect();
      }
    });
    this.queue = run;
    return run;
  }

  /** Connects and reads the state, trying each protocol version on 'auto'. */
  private async open(): Promise<Session> {
    let versions: readonly Version[] = TUYA_VERSIONS;
    if (this.cfg.version !== 'auto') versions = [this.cfg.version];
    else if (this.lastVersion) versions = [this.lastVersion, ...TUYA_VERSIONS.filter((v) => v !== this.lastVersion)];

    let failure = '';
    for (const [attempt, version] of versions.entries()) {
      const device = new TuyAPI({
        id: this.cfg.deviceId,
        key: this.cfg.localKey,
        ip: this.cfg.host,
        port: this.cfg.port,
        version,
        issueGetOnConnect: false,
      });
      const session: Session = {
        device,
        dps: {},
        read: async () => {
          const data: unknown = await device.get({ schema: true });
          const dps = (data as { dps?: Dps } | null)?.dps;
          if (!dps) throw new Error(typeof data === 'string' ? data : 'empty answer');
          return Object.assign(session.dps, dps);
        },
      };
      const merge = (data: unknown) => Object.assign(session.dps, (data as { dps?: Dps } | null)?.dps);
      device.on('data', merge);
      device.on('dp-refresh', merge);
      // Failures also reject the pending call; without a listener they would crash the hub.
      device.on('error', () => {});
      try {
        await device.connect();
        await session.read();
        this.lastVersion = version;
        return session;
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
        device.disconnect();
        // An offline plug: say so, instead of trying the other versions.
        if (attempt === 0) await reachable(this.cfg.host, this.cfg.port);
      }
    }
    throw new Error(`priza răspunde la IP, dar nu și la comenzi: verifică Device ID, Local Key și versiunea (${failure})`);
  }
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number';
}

/** Throws when nothing answers on the plug's port. */
function reachable(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const done = (err?: Error) => {
      socket.destroy();
      if (err) reject(new Error(`priza nu răspunde la ${host}:${port} (${err.message})`));
      else resolve();
    };
    socket.setTimeout(4000, () => done(new Error('timeout')));
    socket.once('connect', () => done());
    socket.once('error', done);
  });
}
