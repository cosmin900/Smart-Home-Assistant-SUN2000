import { createServer, type Server, type Socket } from 'node:net';

/**
 * Fake SUN2000 inverter: a raw Modbus/TCP server (FC3) backed by a
 * register array, preloaded with values captured from the real inverter
 * on 2026-12-25 (plus a sunny-day scenario by default).
 */
export interface FakeInverter {
  port: number;
  registers: Uint16Array;
  setRegister(address: number, value: number): void;
  setI32(address: number, value: number): void;
  close(): Promise<void>;
}

function writeString(regs: Uint16Array, address: number, text: string, length: number): void {
  const buf = Buffer.alloc(length * 2);
  buf.write(text, 0, 'ascii');
  for (let i = 0; i < length; i++) regs[address + i] = buf.readUInt16BE(i * 2);
}

export async function createFakeInverter(
  overrides: Record<number, number> = {},
  listenPort = 0,
): Promise<FakeInverter> {
  const registers = new Uint16Array(65536);
  const setI32 = (address: number, value: number) => {
    const v = value < 0 ? value + 0x100000000 : value;
    registers[address] = Math.floor(v / 0x10000);
    registers[address + 1] = v % 0x10000;
  };
  const setU32 = (address: number, value: number) => {
    registers[address] = Math.floor(value / 0x10000);
    registers[address + 1] = value % 0x10000;
  };

  // Identity (from the real device)
  writeString(registers, 30000, 'SUN2000-5KTL-L1', 15);
  writeString(registers, 30015, 'SN2024000001', 10);
  // Sunny midday scenario
  setI32(32064, 4300); // input power W
  setI32(32078, 4600); // peak today W
  setI32(32080, 4200); // active power W
  registers[32087] = 385; // internal temp 38.5 C
  registers[32089] = 0x0100; // grid connected
  registers[32090] = 0; // fault code
  setU32(32106, 1363450); // total yield 13634.50 kWh
  setU32(32114, 324); // daily yield 3.24 kWh
  registers[37100] = 1; // meter online
  registers[37101] = 0; // meter type
  registers[37102] = 2313; // grid voltage A 231.3 V
  setI32(37113, -2500); // grid power -2500 W (exporting), gain 1
  registers[37118] = 4999; // grid frequency 49.99 Hz
  for (const [addr, value] of Object.entries(overrides)) {
    registers[Number(addr)] = value;
  }

  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 12) {
        const tid = buffer.readUInt16BE(0);
        const length = buffer.readUInt16BE(4);
        const frameLength = 6 + length;
        if (buffer.length < frameLength) return;
        const frame = buffer.subarray(0, frameLength);
        buffer = buffer.subarray(frameLength);
        const unit = frame[6];
        const fc = frame[7];
        if (fc !== 0x03) {
          socket.write(exceptionFrame(tid, unit, fc, 0x01));
          continue;
        }
        const start = frame.readUInt16BE(8);
        const qty = frame.readUInt16BE(10);
        const data = Buffer.alloc(qty * 2);
        for (let i = 0; i < qty; i++) data.writeUInt16BE(registers[start + i], i * 2);
        const pdu = Buffer.concat([Buffer.from([0x03, qty * 2]), data]);
        const header = Buffer.alloc(7);
        header.writeUInt16BE(tid, 0);
        header.writeUInt16BE(0, 2);
        header.writeUInt16BE(pdu.length + 1, 4);
        header.writeUInt8(unit, 6);
        socket.write(Buffer.concat([header, pdu]));
      }
    });
  });

  function exceptionFrame(tid: number, unit: number, fc: number, code: number): Buffer {
    const pdu = Buffer.from([fc | 0x80, code]);
    const header = Buffer.alloc(7);
    header.writeUInt16BE(tid, 0);
    header.writeUInt16BE(0, 2);
    header.writeUInt16BE(pdu.length + 1, 4);
    header.writeUInt8(unit, 6);
    return Buffer.concat([header, pdu]);
  }

  await new Promise<void>((resolvePromise) => server.listen(listenPort, '127.0.0.1', resolvePromise));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  return {
    port,
    registers,
    setRegister: (addr, value) => {
      registers[addr] = value;
    },
    setI32,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}
