import { describe, expect, it } from 'vitest';
import { REG, deviceStatusLabel, i32At, stringAt, u16At, u32At } from '../src/modbus/registers.js';

describe('register decoding', () => {
  it('decodes the meter block captured from the real inverter (2026-12-25, night)', () => {
    // Raw block 37100..37124 captured live from the inverter.
    const regs = [
      1, 0, 2313, 32767, 65535, 32767, 65535, 65535, 65283, 32767, 65535, 32767, 65535, 65535,
      65170, 0, 439, 64875, 4999, 15, 17565, 6, 2595, 0, 0,
    ];
    const base = REG.meterBlock.start;
    expect(u16At(regs, base, REG.meterStatus.address)).toBe(1); // online
    expect(u16At(regs, base, REG.gridVoltageA.address) / REG.gridVoltageA.gain).toBe(231.3);
    expect(u16At(regs, base, REG.gridFrequency.address) / REG.gridFrequency.gain).toBe(49.99);
    expect(i32At(regs, base, REG.gridPower.address) / REG.gridPower.gain).toBe(-366);
  });

  it('decodes identity strings and yields', () => {
    const id = new Array(25).fill(0);
    const model = Buffer.alloc(30);
    model.write('SUN2000-5KTL-L1', 0, 'ascii');
    for (let i = 0; i < 15; i++) id[i] = model.readUInt16BE(i * 2);
    expect(stringAt(id, 30000, REG.model.address, REG.model.length)).toBe('SUN2000-5KTL-L1');

    const b = new Array(25).fill(0);
    const base = REG.blockB.start;
    const total = 1363450; // 13634.50 kWh * 100
    b[REG.totalYield.address - base] = Math.floor(total / 0x10000);
    b[REG.totalYield.address - base + 1] = total % 0x10000;
    expect(u32At(b, base, REG.totalYield.address) / REG.totalYield.gain).toBe(13634.5);
    const daily = 324; // 3.24 kWh * 100
    b[REG.dailyYield.address - base] = 0;
    b[REG.dailyYield.address - base + 1] = daily;
    expect(u32At(b, base, REG.dailyYield.address) / REG.dailyYield.gain).toBe(3.24);
  });

  it('decodes signed i32 active power', () => {
    const a = new Array(31).fill(0);
    const base = REG.blockA.start;
    a[REG.activePower.address - base] = 0;
    a[REG.activePower.address - base + 1] = 4200;
    expect(i32At(a, base, REG.activePower.address)).toBe(4200);
    // -1 as i32
    a[REG.activePower.address - base] = 0xffff;
    a[REG.activePower.address - base + 1] = 0xffff;
    expect(i32At(a, base, REG.activePower.address)).toBe(-1);
  });

  it('labels known device statuses and keeps unknown codes raw', () => {
    expect(deviceStatusLabel(0x0100)).toBe('Grid connected');
    expect(deviceStatusLabel(0xa000)).toBe('Standby: no irradiation');
    expect(deviceStatusLabel(0x7777)).toContain('0x7777');
  });
});
