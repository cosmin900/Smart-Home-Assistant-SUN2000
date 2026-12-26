import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { httpJson } from '../lib/http.js';
import type { Connector, ConnectorRecord, PollResult, SamplePoint } from './types.js';

export const goveeConfigSchema = z.object({
  /** Govee Developer Platform API key (Govee Home app -> Profile -> Settings -> Apply for API Key). */
  apiKey: z.string().min(1),
  /** Model to bind to; the device is discovered on the account by SKU. */
  sku: z.string().min(1).default('H713C'),
  /** Device id; learned on the first poll and persisted when left empty. */
  deviceId: z.string().default(''),
  baseUrl: z.string().url().default('https://openapi.api.govee.com'),
  timeoutMs: z.number().int().min(1000).max(30000).default(10000),
});
export type GoveeConfig = z.infer<typeof goveeConfigSchema>;

type Unit = 'Celsius' | 'Fahrenheit';

interface GoveeCapability {
  type?: string;
  instance?: string;
  parameters?: {
    fields?: {
      fieldName?: string;
      defaultValue?: unknown;
      range?: { min?: number; max?: number };
    }[];
  } | null;
  state?: { value?: unknown } | null;
}
interface GoveeDevice {
  sku?: string;
  device?: string;
  deviceName?: string;
  type?: string;
  capabilities?: GoveeCapability[];
}
interface DevicesResponse {
  code?: number;
  message?: string;
  msg?: string;
  data?: GoveeDevice[];
}
interface StateResponse {
  code?: number;
  message?: string;
  msg?: string;
  payload?: { capabilities?: GoveeCapability[] };
}
interface ControlResponse {
  code?: number;
  message?: string;
  msg?: string;
}

const ONLINE = 'devices.capabilities.online';
const ON_OFF = 'devices.capabilities.on_off';
const TEMP_SETTING = 'devices.capabilities.temperature_setting';
const PROPERTY = 'devices.capabilities.property';
const WORK_MODE = 'devices.capabilities.work_mode';

function toCelsius(v: number, unit: Unit): number {
  return unit === 'Fahrenheit' ? ((v - 32) * 5) / 9 : v;
}
function fromCelsius(v: number, unit: Unit): number {
  return unit === 'Fahrenheit' ? (v * 9) / 5 + 32 : v;
}
function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
}

/**
 * Govee appliance (heater class) via the Govee Developer Platform cloud API.
 *
 * The device is discovered on the account by SKU; capability instance names
 * (e.g. the temperature instance is "targetTemperature" on heaters,
 * "sliderTemperature" on kettles) are learned from the device itself, never
 * hardcoded. Temperatures are normalized to Celsius for samples and rules;
 * the device unit (Celsius/Fahrenheit) is learned from its state and used
 * for control. Actions: act('power', true|false),
 * act('setTargetTemp', <celsius>).
 */
export class GoveeConnector implements Connector {
  readonly type = 'govee-cloud';
  private readonly cfg: GoveeConfig;
  private deviceId: string;
  private deviceName = '';
  private powerInstance = 'powerSwitch';
  private tempInstance: string | null = null;
  private tempRange: { min: number; max: number } | null = null;
  private unit: Unit = 'Celsius';
  private pendingUpdates: Record<string, unknown> | null = null;

  constructor(private readonly record: ConnectorRecord) {
    this.cfg = goveeConfigSchema.parse(record.config);
    this.deviceId = this.cfg.deviceId;
  }

  get key(): string {
    return this.record.key;
  }

  async start(): Promise<void> {}
  async stop(): Promise<void> {}

  takeConfigUpdates(): Record<string, unknown> | null {
    const updates = this.pendingUpdates;
    this.pendingUpdates = null;
    return updates;
  }

  private async request<T extends { code?: number; message?: string; msg?: string }>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await httpJson<T>(`${this.cfg.baseUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers: { 'Govee-API-Key': this.cfg.apiKey },
      body,
      timeoutMs: this.cfg.timeoutMs,
    });
    if (typeof res.code === 'number' && res.code !== 200) {
      throw new Error(`Govee API ${res.code}: ${res.message ?? res.msg ?? 'request failed'}`);
    }
    return res;
  }

  /** Resolve the target device + its capability layout (once per process). */
  private async ensureDevice(): Promise<void> {
    if (this.deviceId && this.tempInstance) return;
    const res = await this.request<DevicesResponse>('GET', '/router/api/v1/user/devices');
    const devices = res.data ?? [];
    const found =
      (this.deviceId ? devices.find((d) => d.device === this.deviceId) : undefined) ??
      devices.find((d) => d.sku === this.cfg.sku);
    if (!found || !found.device) {
      const seen = devices.map((d) => d.sku ?? '?').join(', ') || 'none';
      throw new Error(`Govee: no device with SKU ${this.cfg.sku} on this account (found: ${seen})`);
    }
    if (!this.deviceId) {
      this.deviceId = found.device;
      this.pendingUpdates = { deviceId: found.device };
    }
    this.deviceName = found.deviceName ?? '';
    for (const cap of found.capabilities ?? []) {
      if (cap.type === ON_OFF && cap.instance) this.powerInstance = cap.instance;
      if (cap.type === TEMP_SETTING && cap.instance) {
        this.tempInstance = cap.instance;
        for (const field of cap.parameters?.fields ?? []) {
          if (field.fieldName === 'temperature' && field.range) {
            const { min, max } = field.range;
            if (typeof min === 'number' && typeof max === 'number') this.tempRange = { min, max };
          }
          if (field.fieldName === 'unit' && field.defaultValue === 'Fahrenheit') {
            this.unit = 'Fahrenheit';
          }
        }
      }
    }
  }

  async poll(): Promise<PollResult> {
    await this.ensureDevice();
    const res = await this.request<StateResponse>('POST', '/router/api/v1/device/state', {
      requestId: randomUUID(),
      payload: { sku: this.cfg.sku, device: this.deviceId },
    });
    const caps = res.payload?.capabilities ?? [];

    // First pass: the temperature setting carries the device unit.
    let targetC: number | null = null;
    for (const cap of caps) {
      if (cap.type !== TEMP_SETTING) continue;
      const value = asRecord(cap.state?.value);
      if (!value) continue;
      if (value['unit'] === 'Fahrenheit' || value['unit'] === 'Celsius') {
        this.unit = value['unit'];
      }
      const raw = value['targetTemperature'] ?? value['temperature'];
      if (typeof raw === 'number') targetC = round1(toCelsius(raw, this.unit));
    }

    const samples: SamplePoint[] = [];
    for (const cap of caps) {
      const value = cap.state?.value;
      if (cap.type === ONLINE) {
        samples.push({ metric: 'heater_online', value: value === true || value === 1 ? 1 : 0 });
      } else if (cap.type === ON_OFF) {
        samples.push({ metric: 'heater_on', value: value === true || value === 1 ? 1 : 0 });
      } else if (cap.type === TEMP_SETTING) {
        if (targetC !== null) samples.push({ metric: 'heater_target_temp_c', value: targetC });
      } else if (cap.type === PROPERTY && cap.instance === 'sensorTemperature') {
        if (typeof value === 'number') {
          samples.push({ metric: 'heater_current_temp_c', value: round1(toCelsius(value, this.unit)) });
        }
      } else if (cap.type === WORK_MODE) {
        const rec = asRecord(value);
        const mode = rec ? rec['workMode'] : value;
        if (typeof mode === 'number') samples.push({ metric: 'heater_mode', value: mode });
      }
    }

    const info: Record<string, string> = { model: this.cfg.sku, unit: this.unit };
    if (this.deviceName) info['name'] = this.deviceName;
    return { samples, info };
  }

  async act(output: string, value: unknown): Promise<void> {
    await this.ensureDevice();
    let capability: { type: string; instance: string; value: unknown };
    if (output === 'power') {
      const on = value === true || value === 1 || value === 'on';
      capability = { type: ON_OFF, instance: this.powerInstance, value: on ? 1 : 0 };
    } else if (output === 'setTargetTemp') {
      if (!this.tempInstance) throw new Error('Govee: device has no temperature setting capability');
      const celsius = Number(value);
      if (!Number.isFinite(celsius)) throw new Error('setTargetTemp: value must be a number (Celsius)');
      let deviceValue = Math.round(fromCelsius(celsius, this.unit));
      if (this.tempRange) {
        deviceValue = Math.min(this.tempRange.max, Math.max(this.tempRange.min, deviceValue));
      }
      capability = {
        type: TEMP_SETTING,
        instance: this.tempInstance,
        value: { unit: this.unit, targetTemperature: deviceValue },
      };
    } else {
      throw new Error(`Govee: unknown output '${output}'`);
    }
    await this.request<ControlResponse>('POST', '/router/api/v1/device/control', {
      requestId: randomUUID(),
      payload: { sku: this.cfg.sku, device: this.deviceId, capability },
    });
  }
}
