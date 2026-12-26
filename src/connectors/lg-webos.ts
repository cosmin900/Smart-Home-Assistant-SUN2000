import { createSocket } from 'node:dgram';
import WebSocket from 'ws';
import { z } from 'zod';
import type { Connector, ConnectorRecord, PollResult, SamplePoint } from './types.js';

export const lgWebosConfigSchema = z.object({
  host: z.string().min(1),
  /** webOS SSAP websocket port: 3000 (ws) or 3001 (wss). */
  port: z.number().int().min(1).max(65535).default(3000),
  secure: z.boolean().default(false),
  /** TV MAC address, for Wake-on-LAN power-on. */
  mac: z.string().optional(),
  /** Pairing key, filled automatically after the user accepts the TV prompt. */
  clientKey: z.string().optional(),
  timeoutMs: z.number().int().min(1000).max(20000).default(6000),
});
export type LgWebosConfig = z.infer<typeof lgWebosConfigSchema>;

// The well-known LG sample signing block used by open-source webOS
// clients; required by most TVs for the register handshake.
const MANIFEST = {
  manifestVersion: 1,
  appVersion: '1.1',
  appId: 'com.lge.test',
  vendorId: 'com.lge',
  localizedAppNames: { '': 'Home Hub', 'en-US': 'Home Hub' },
  localizedVendorNames: { '': 'Home Hub' },
  permissions: [
    'TEST_SECURE',
    'CONTROL_AUDIO',
    'CONTROL_DISPLAY',
    'CONTROL_INPUT_MEDIA_PLAYBACK',
    'CONTROL_INPUT_TV',
    'CONTROL_POWER',
    'READ_APP_STATUS',
    'READ_CURRENT_CHANNEL',
    'READ_INPUT_DEVICE_LIST',
    'READ_NETWORK_STATE',
    'READ_RUNNING_APPS',
    'READ_TV_CHANNEL_LIST',
    'READ_UPDATE_INFO',
  ],
  serial: '2f930e2d2cfe083771f68e4fe7bb07',
  signatures: [
    {
      signatureVersion: 1,
      signature:
        'eyJhbGdvcml6aG0iOiJSU0EtU0hBMjU2Iiwia2V5SWQiOiJ0ZXN0LXNpZ25pbmctY2VydCIsInNpZ25hdHVyZVZlcnNpb24iOjEsInNpZ25hdHVyZSI6IkNGeTBjUThMVVFrU3huUjZUamt2Yk5kOGQyZUlKRk5sNHFpYklDaWJVckg1S2h4STZnQ3M1MU41Tld1S0oxQzRCZ29Ya2lyR1JIU1drY0NyaEVEUnRXSjF2V2xJbEdDNUZBajlPbVpzM25KMFpTbEU0VWxBRWJEYVZOVnpRaW1ySWZ5QndXRlV5a1BWZ2U5Y1dCdjdMNHBSVDBiZkpBZWJSa1U1Q1ZWUXlEa0tVSHk5T2FsWmgyZjg0Q1hFOWxQR3hZVU8yQTh0NnBqMEJhNzE3M1hHMnR4Y0w5SWpVeWJpNnFpNHpRU1h5ZmJJU0JtbjhWR3huQzRxZkFIZk5kSndTbUh5S0R4Zmd0MTZ5aTFZVk1vNU4xWGloWEtGQmZ1TWxZSkF0eTNYa3hSOWVjS0ZxMUowQ2tqdz09In0=',
    },
  ],
};

interface PendingRequest {
  resolve: (payload: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * LG webOS TV (SSAP over websocket).
 *
 * Pairing: without a clientKey the TV shows an on-screen prompt; when
 * the user accepts, the TV returns a client-key which this connector
 * hands to the manager (takeConfigUpdates) to persist in the DB.
 * Power-on uses Wake-on-LAN (the TV is unreachable over WS while off).
 */
export class LgWebosConnector implements Connector {
  readonly type = 'lg-webos';
  private readonly cfg: LgWebosConfig;
  private socket: WebSocket | null = null;
  private registered = false;
  private pairing = false;
  private pendingConfig: Record<string, unknown> | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private requestSeq = 0;
  private lastInfo: Record<string, string> = {};

  constructor(private readonly record: ConnectorRecord) {
    this.cfg = lgWebosConfigSchema.parse(record.config);
  }

  get key(): string {
    return this.record.key;
  }

  async start(): Promise<void> {
    // Connection is established lazily by poll(); start is a no-op so a
    // powered-off TV does not block hub startup.
  }

  async stop(): Promise<void> {
    this.closeSocket();
  }

  takeConfigUpdates(): Record<string, unknown> | null {
    const out = this.pendingConfig;
    this.pendingConfig = null;
    return out;
  }

  private url(): string {
    return `${this.cfg.secure ? 'wss' : 'ws'}://${this.cfg.host}:${this.cfg.port}`;
  }

  private closeSocket(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('socket closed'));
    }
    this.pending.clear();
    this.registered = false;
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }

  private async ensureConnected(): Promise<void> {
    if (this.socket && this.socket.readyState === WebSocket.OPEN && this.registered) return;
    this.closeSocket();
    const socket = new WebSocket(this.url(), { rejectUnauthorized: false });
    this.socket = socket;
    socket.on('message', (data) => this.onMessage(String(data)));
    socket.on('close', () => {
      this.registered = false;
    });
    socket.on('error', () => {
      // surfaced via the register/request timeouts
    });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error('webos connect timeout')), this.cfg.timeoutMs);
      socket.once('open', () => {
        clearTimeout(timer);
        resolvePromise();
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        rejectPromise(err instanceof Error ? err : new Error('webos connect failed'));
      });
    });
    await this.register();
  }

  private register(): Promise<void> {
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (this.cfg.clientKey) {
          rejectPromise(new Error('webos register timeout'));
        } else {
          // No key yet: the TV is showing the pairing prompt. Resolve so
          // polling can report the pairing state instead of an error.
          this.pairing = true;
          resolvePromise();
        }
      }, this.cfg.timeoutMs);
      const handler = (payload: Record<string, unknown>, type: string) => {
        if (type === 'registered') {
          clearTimeout(timer);
          const key = payload['client-key'];
          if (typeof key === 'string' && key !== this.cfg.clientKey) {
            this.pendingConfig = { clientKey: key };
          }
          this.registered = true;
          this.pairing = false;
          resolvePromise();
        } else if (type === 'error') {
          clearTimeout(timer);
          rejectPromise(new Error(`webos register error: ${JSON.stringify(payload)}`));
        }
      };
      this.registerHandler = handler;
      this.socket?.send(
        JSON.stringify({
          type: 'register',
          id: 'register_0',
          payload: {
            forcePairing: false,
            pairingType: 'PROMPT',
            ...(this.cfg.clientKey ? { 'client-key': this.cfg.clientKey } : {}),
            manifest: MANIFEST,
          },
        }),
      );
    });
  }

  private registerHandler: ((payload: Record<string, unknown>, type: string) => void) | null = null;

  private onMessage(raw: string): void {
    let msg: { type?: string; id?: string; payload?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    if (!msg.id) return;
    if (msg.id === 'register_0' && this.registerHandler) {
      const handler = this.registerHandler;
      if (msg.type === 'registered' || msg.type === 'error') this.registerHandler = null;
      handler(msg.payload ?? {}, msg.type ?? '');
      return;
    }
    const pending = this.pending.get(msg.id);
    if (pending) {
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.type === 'error') {
        pending.reject(new Error(JSON.stringify(msg.payload ?? {})));
      } else {
        pending.resolve(msg.payload ?? {});
      }
    }
  }

  private request(uri: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('webos socket not open'));
    }
    const id = `req_${++this.requestSeq}`;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`webos request timeout: ${uri}`));
      }, this.cfg.timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.socket?.send(JSON.stringify({ type: 'request', id, uri, payload }));
    });
  }

  async poll(): Promise<PollResult> {
    await this.ensureConnected();
    if (!this.registered) {
      return {
        samples: [],
        info: { pairing: 'Accepta cererea de asociere pe TV (promptul webOS)' },
      };
    }
    const samples: SamplePoint[] = [];
    const power = await this.request('ssap://com.webos.service.tvpower/power/getPowerState');
    const state = typeof power['state'] === 'string' ? (power['state'] as string) : 'unknown';
    samples.push({ metric: 'tv_power_on', value: state === 'Active' || state === 'Screen Off' ? 1 : 0 });
    samples.push({ metric: 'tv_screen_on', value: state === 'Active' ? 1 : 0 });
    this.lastInfo = { ...this.lastInfo, power_state: state };

    try {
      const vol = await this.request('ssap://audio/getVolume');
      if (typeof vol['volume'] === 'number') samples.push({ metric: 'tv_volume', value: vol['volume'] });
      if (typeof vol['mute'] === 'boolean') samples.push({ metric: 'tv_muted', value: vol['mute'] ? 1 : 0 });
    } catch {
      // volume is best-effort
    }
    try {
      const app = await this.request('ssap://com.webos.applicationManager/getForegroundAppInfo');
      if (typeof app['appId'] === 'string') this.lastInfo = { ...this.lastInfo, app: app['appId'] as string };
    } catch {
      // app info is best-effort
    }
    return { samples, info: this.lastInfo };
  }

  async act(output: string, value: unknown): Promise<void> {
    if (output === 'power') {
      const on = value === true || value === 1 || value === 'on';
      if (!on) {
        await this.ensureConnected();
        await this.request('ssap://system/turnOff');
        return;
      }
      // Power on: try WS first (screen-off state), else Wake-on-LAN.
      try {
        await this.ensureConnected();
        await this.request('ssap://system/turnOn');
        return;
      } catch {
        if (!this.cfg.mac) throw new Error('TV is off and no MAC configured for Wake-on-LAN');
        await this.wakeOnLan(this.cfg.mac);
        return;
      }
    }
    await this.ensureConnected();
    if (output === 'volume') {
      await this.request('ssap://audio/setVolume', { volume: Number(value) });
      return;
    }
    if (output === 'mute') {
      await this.request('ssap://audio/setMute', { mute: value === true || value === 1 });
      return;
    }
    throw new Error(`unknown output '${output}' (expected power|volume|mute)`);
  }

  private wakeOnLan(mac: string): Promise<void> {
    const clean = mac.replace(/[^0-9a-fA-F]/g, '');
    if (clean.length !== 12) return Promise.reject(new Error(`invalid MAC '${mac}'`));
    const macBytes = Buffer.from(clean, 'hex');
    const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => macBytes)]);
    return new Promise((resolvePromise, rejectPromise) => {
      const socket = createSocket('udp4');
      socket.once('error', rejectPromise);
      socket.bind(() => {
        socket.setBroadcast(true);
        socket.send(packet, 9, '255.255.255.255', (err) => {
          socket.close();
          if (err) rejectPromise(err);
          else resolvePromise();
        });
      });
    });
  }
}
