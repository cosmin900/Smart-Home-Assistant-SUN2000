import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { MqttClient } from '../lib/mqtt.js';
import type { Connector, ConnectorRecord, PollResult, SamplePoint } from './types.js';

export const xiaomiConfigSchema = z.object({
  /** Gateway host: the LAN address, or the Mercusys WAN address when the hub
   * sits on another subnet and a port forward points at the gateway. */
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(1883),
  username: z.string().optional(),
  password: z.string().optional(),
  clientId: z.string().min(1).default('home-hub'),
  /** BLE MAC (aa:bb:..) or gateway DID -> room name; drives the metric names. */
  rooms: z.record(z.string(), z.string()).default({}),
  /** Sensors not seen for longer than this are no longer reported. */
  maxAgeS: z.number().int().min(60).max(86400).default(1800),
  timeoutMs: z.number().int().min(1000).max(30000).default(10000),
});
export type XiaomiConfig = z.infer<typeof xiaomiConfigSchema>;

interface SensorState {
  temperature?: number;
  humidity?: number;
  battery?: number;
  ts: number;
}

interface BleEventParams {
  dev?: { did?: string; mac?: string; pdid?: number };
  evt?: { eid?: number; edata?: string }[];
  frmCnt?: number;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Xiaomi Multimode Gateway (ZNDMWG02LM/03LM) via the openmiio_agent MQTT
 * bridge running on the gateway. The agent republishes the gateway's local
 * BLE traffic on the gateway's own MQTT broker; temperature/humidity sensors
 * arrive as `_async.ble_event` miio reports whose evt entries are MiBeacon
 * objects (already decrypted by the gateway, which holds the bind keys).
 * Sensors use one of two sets of codes, depending on model and firmware:
 *   4100 temperature int16LE x0.1 | 4102 humidity uint16LE x0.1
 *   4106 battery uint8           | 4109 temperature+humidity combined
 *   18433/19457 temperature float32LE | 18434/19458 humidity uint8
 *   18440/19464 humidity float32LE    | 18435/19459 battery uint8
 * Read-only: the hub never sends commands to the gateway.
 */
export class XiaomiMqttConnector implements Connector {
  readonly key: string;
  readonly type = 'xiaomi-mqtt';
  private cfg: XiaomiConfig;
  private client: MqttClient | null = null;
  private connecting: Promise<void> | null = null;
  private readonly sensors = new Map<string, SensorState>();
  private readonly sensorDid = new Map<string, string>();
  private readonly lastFrame = new Map<string, number>();
  private readonly gatewayInfo: Record<string, string> = {};
  /** Diagnostics shown on the device page, to explain "0 sensors". */
  private messages = 0;
  private bleEvents = 0;
  private readonly unknownEvents = new Map<number, string>();
  private readonly topics = new Map<string, number>();

  constructor(record: ConnectorRecord) {
    this.key = record.key;
    this.cfg = xiaomiConfigSchema.parse(record.config);
  }

  async start(): Promise<void> {
    // Lazy: the connection is established on the first poll so a dead broker
    // surfaces as a poll error (with manager backoff), not a boot failure.
  }

  async stop(): Promise<void> {
    if (this.client) await this.client.close();
    this.client = null;
  }

  private async ensureConnected(): Promise<void> {
    if (this.client?.isOpen) {
      // Half-open sockets look alive forever; force a reconnect when the
      // broker has been silent far beyond the keepalive cadence.
      if (Date.now() - this.client.lastInboundAt < 150_000) return;
      await this.client.close();
      this.client = null;
    }
    if (!this.connecting) {
      const client = new MqttClient({
        host: this.cfg.host,
        port: this.cfg.port,
        username: this.cfg.username,
        password: this.cfg.password,
        // A broker drops the older client when two share an id (a second hub
        // on a PC, for example), so each connection gets its own.
        clientId: `${this.cfg.clientId}-${randomBytes(3).toString('hex')}`,
        // Everything: the topic list on the device page shows what the
        // gateway really publishes when no sensor turns up.
        topics: ['#'],
        timeoutMs: this.cfg.timeoutMs,
        onMessage: (msg) => this.onMessage(msg.topic, msg.payload),
        onClose: () => {
          if (this.client === client) this.client = null;
        },
      });
      this.client = client;
      this.connecting = client
        .connect()
        .catch((err: unknown) => {
          if (this.client === client) this.client = null;
          throw err;
        })
        .finally(() => {
          this.connecting = null;
        });
    }
    await this.connecting;
  }

  private onMessage(topic: string, payload: Buffer): void {
    this.messages += 1;
    if (this.topics.has(topic) || this.topics.size < 200) {
      this.topics.set(topic, (this.topics.get(topic) ?? 0) + 1);
    }
    let json: unknown;
    try {
      json = JSON.parse(payload.toString('utf8'));
    } catch {
      return;
    }
    if (topic === 'openmiio/report') {
      const gw = (json as { gateway?: { model?: string; firmware?: string } }).gateway;
      if (gw?.model) this.gatewayInfo['model'] = gw.model;
      if (gw?.firmware) this.gatewayInfo['firmware'] = gw.firmware;
      return;
    }
    const msg = json as { method?: string; params?: BleEventParams };
    if (msg.method !== '_async.ble_event' || !msg.params) return;
    const params = msg.params;
    const mac = params.dev?.mac?.toLowerCase();
    if (!mac || !Array.isArray(params.evt)) return;
    // The same frame is published on both report topics; drop the duplicate.
    if (typeof params.frmCnt === 'number') {
      if (this.lastFrame.get(mac) === params.frmCnt) return;
      this.lastFrame.set(mac, params.frmCnt);
    }
    this.bleEvents += 1;
    if (params.dev?.did) this.sensorDid.set(mac, params.dev.did);
    const state = this.sensors.get(mac) ?? { ts: 0 };
    let touched = false;
    for (const evt of params.evt) {
      if (typeof evt.eid !== 'number' || typeof evt.edata !== 'string') continue;
      const data = Buffer.from(evt.edata, 'hex');
      if (evt.eid === 4100 && data.length >= 2) {
        state.temperature = round1(data.readInt16LE(0) / 10);
        touched = true;
      } else if (evt.eid === 4102 && data.length >= 2) {
        state.humidity = round1(data.readUInt16LE(0) / 10);
        touched = true;
      } else if (evt.eid === 4106 && data.length >= 1) {
        state.battery = data.readUInt8(0);
        touched = true;
      } else if (evt.eid === 4109 && data.length >= 4) {
        state.temperature = round1(data.readInt16LE(0) / 10);
        state.humidity = round1(data.readUInt16LE(2) / 10);
        touched = true;
      } else if ((evt.eid === 18433 || evt.eid === 19457) && data.length >= 4) {
        state.temperature = round1(data.readFloatLE(0));
        touched = true;
      } else if ((evt.eid === 18434 || evt.eid === 19458) && data.length >= 1) {
        state.humidity = data.readUInt8(0);
        touched = true;
      } else if ((evt.eid === 18440 || evt.eid === 19464) && data.length >= 4) {
        state.humidity = round1(data.readFloatLE(0));
        touched = true;
      } else if ((evt.eid === 18435 || evt.eid === 19459) && data.length >= 1) {
        state.battery = data.readUInt8(0);
        touched = true;
      } else if (this.unknownEvents.has(evt.eid) || this.unknownEvents.size < 8) {
        this.unknownEvents.set(evt.eid, evt.edata);
      }
    }
    if (touched) {
      state.ts = Date.now();
      this.sensors.set(mac, state);
    }
  }

  /**
   * Name the sensor currently reported as `<slug>` without reconnecting, so
   * its last readings survive. Returns the new rooms map, or null if unknown.
   */
  renameSensor(slug: string, name: string): Record<string, string> | null {
    const mac = [...this.sensors.keys()].find((m) => this.roomSlug(m) === slug);
    const key =
      Object.keys(this.cfg.rooms).find((k) => slugify(this.cfg.rooms[k]) === slug) ??
      mac ??
      (/^mac_[0-9a-f]{12}$/.test(slug) ? slug.slice(4).match(/../g)!.join(':') : undefined);
    if (!key) return null;
    this.cfg = { ...this.cfg, rooms: { ...this.cfg.rooms, [key]: name } };
    return this.cfg.rooms;
  }

  private roomSlug(mac: string): string {
    const byMac = this.cfg.rooms[mac];
    if (byMac) return slugify(byMac);
    const did = this.sensorDid.get(mac);
    if (did && this.cfg.rooms[did]) return slugify(this.cfg.rooms[did]);
    // Case-insensitive fallback for hand-written configs.
    for (const [k, v] of Object.entries(this.cfg.rooms)) {
      if (k.toLowerCase() === mac) return slugify(v);
    }
    return `mac_${mac.replace(/[^a-f0-9]/g, '')}`;
  }

  async poll(): Promise<PollResult> {
    await this.ensureConnected();
    const samples: SamplePoint[] = [{ metric: 'gateway_online', value: 1 }];
    const maxAgeMs = this.cfg.maxAgeS * 1000;
    const now = Date.now();
    let active = 0;
    for (const [mac, state] of this.sensors) {
      if (now - state.ts > maxAgeMs) continue;
      active += 1;
      const slug = this.roomSlug(mac);
      if (state.temperature !== undefined) {
        samples.push({ metric: `temp_${slug}_c`, value: state.temperature });
      }
      if (state.humidity !== undefined) {
        samples.push({ metric: `humidity_${slug}_pct`, value: state.humidity });
      }
      if (state.battery !== undefined) {
        samples.push({ metric: `battery_${slug}_pct`, value: state.battery });
      }
    }
    const info: Record<string, string> = {
      ...this.gatewayInfo,
      sensors: String(active),
      'mesaje de la gateway': String(this.messages),
      'citiri Bluetooth': String(this.bleEvents),
    };
    if (this.topics.size > 0) {
      info['topicuri'] = [...this.topics]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([topic, count]) => `${topic} (${count})`)
        .join(', ');
    }
    if (this.unknownEvents.size > 0) {
      info['coduri necunoscute'] = [...this.unknownEvents].map(([eid, data]) => `${eid}=${data}`).join(', ');
    }
    return { samples, info };
  }
}
