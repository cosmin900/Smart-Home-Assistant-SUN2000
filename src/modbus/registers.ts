/**
 * Huawei SUN2000 register map (subset), implemented as typed data.
 *
 * Every address/gain below was verified live against an actual
 * SUN2000-5KTL-L1 inverter via raw Modbus/TCP reads (port 6607, unit 0).
 * Meter block evidence (37100..37124
 * captured at night): [1, 0, 2313, 32767, 65535, ...] -> status online,
 * phase-A voltage 231.3 V at 37102 (B/C = 0x7FFF/0xFFFF invalid sentinels
 * on a single-phase meter), frequency 49.99 Hz at 37118.
 */

export type RegisterType = 'u16' | 'i16' | 'u32' | 'i32' | 'string';

export interface RegisterDef {
  address: number;
  type: RegisterType;
  /** Number of 16-bit registers occupied. */
  length: number;
  /** Divide raw value by gain to get the engineering value. */
  gain: number;
  unit?: string;
}

export const u16At = (regs: number[], base: number, address: number): number =>
  regs[address - base];
export const i16At = (regs: number[], base: number, address: number): number => {
  const v = regs[address - base];
  return v >= 0x8000 ? v - 0x10000 : v;
};
export const u32At = (regs: number[], base: number, address: number): number =>
  regs[address - base] * 0x10000 + regs[address - base + 1];
export const i32At = (regs: number[], base: number, address: number): number => {
  const v = u32At(regs, base, address);
  return v >= 0x80000000 ? v - 0x100000000 : v;
};
export const stringAt = (regs: number[], base: number, address: number, length: number): string => {
  const bytes: number[] = [];
  for (let i = 0; i < length; i++) {
    const r = regs[address - base + i];
    bytes.push((r >> 8) & 0xff, r & 0xff);
  }
  return Buffer.from(bytes).toString('ascii').replace(/\0.*$/s, '').trim();
};

/** Identity block: 30000..30024, read once at connector start. */
export const IDENTITY_BLOCK = { start: 30000, quantity: 25 } as const;
export const REG = {
  model: { address: 30000, type: 'string', length: 15, gain: 1 } as RegisterDef,
  serialNumber: { address: 30015, type: 'string', length: 10, gain: 1 } as RegisterDef,
  /** Main data block A: 32060..32090 (input power .. fault code). */
  blockA: { start: 32060, quantity: 31 } as const,
  inputPower: { address: 32064, type: 'i32', length: 2, gain: 1, unit: 'W' } as RegisterDef,
  peakPowerToday: { address: 32078, type: 'i32', length: 2, gain: 1, unit: 'W' } as RegisterDef,
  activePower: { address: 32080, type: 'i32', length: 2, gain: 1, unit: 'W' } as RegisterDef,
  internalTemp: { address: 32087, type: 'i16', length: 1, gain: 10, unit: '°C' } as RegisterDef,
  deviceStatus: { address: 32089, type: 'u16', length: 1, gain: 1 } as RegisterDef,
  faultCode: { address: 32090, type: 'u16', length: 1, gain: 1 } as RegisterDef,
  /** Main data block B: 32095..32119 (accumulated + daily yield). */
  blockB: { start: 32095, quantity: 25 } as const,
  totalYield: { address: 32106, type: 'u32', length: 2, gain: 100, unit: 'kWh' } as RegisterDef,
  dailyYield: { address: 32114, type: 'u32', length: 2, gain: 100, unit: 'kWh' } as RegisterDef,
  /** Meter block: 37100..37124 (grid power sensor, via RS485 to the inverter). */
  meterBlock: { start: 37100, quantity: 25 } as const,
  meterStatus: { address: 37100, type: 'u16', length: 1, gain: 1 } as RegisterDef,
  meterType: { address: 37101, type: 'u16', length: 1, gain: 1 } as RegisterDef,
  gridVoltageA: { address: 37102, type: 'u16', length: 1, gain: 10, unit: 'V' } as RegisterDef,
  // Gain is 1, NOT 10: verified live 2026-12-26 — with raw -426 a gain
  // of 10 showed 42.6 W while the real house draw was ~420 W. (Voltage
  // and frequency in the same block do use gains 10 / 100; power does not.)
  gridPower: { address: 37113, type: 'i32', length: 2, gain: 1, unit: 'W' } as RegisterDef,
  gridFrequency: { address: 37118, type: 'u16', length: 1, gain: 100, unit: 'Hz' } as RegisterDef,
} as const;

/** Known SUN2000 device-status labels (subset; unknown codes stay raw). */
export const DEVICE_STATUS_LABELS: Record<number, string> = {
  0x0000: 'Standby: initializing',
  0x0001: 'Standby: detecting insulation resistance',
  0x0002: 'Standby: detecting irradiation',
  0x0003: 'Standby: grid detecting',
  0x0100: 'Grid connected',
  0x0101: 'Grid connected: power limited',
  0x0102: 'Grid connected: self-derating',
  0x0200: 'Shutdown: fault',
  0x0201: 'Shutdown: command',
  0x0202: 'Shutdown: OVGR',
  0x0203: 'Shutdown: communication disconnected',
  0x0204: 'Shutdown: support device',
  0x0205: 'Shutdown: dry contact',
  0x0206: 'Shutdown: string reversed',
  0x0303: 'Spot check',
  0x0304: 'I-V curve test',
  0x0305: 'Backfeeding test',
  0x0400: 'Inspecting',
  0x0500: 'AFCI self-test',
  0x0600: 'IV scanning',
  0x0700: 'DC input detection',
  0xa000: 'Standby: no irradiation',
};

export function deviceStatusLabel(code: number): string {
  return DEVICE_STATUS_LABELS[code] ?? `Unknown (0x${code.toString(16).toUpperCase()})`;
}
