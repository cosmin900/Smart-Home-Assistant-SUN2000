import { Socket } from 'node:net';

/**
 * Minimal Modbus/TCP client (FC3 read holding registers).
 *
 * Written in-house on purpose: the Huawei SUN2000 needs a strict
 * connect -> wait -> transact -> disconnect discipline and accepts a
 * single Modbus session at a time. A small dedicated client keeps that
 * discipline explicit and avoids a native serialport dependency chain
 * that is only needed for RTU.
 */
export class ModbusTcpClient {
  private socket: Socket | null = null;
  private buffer = Buffer.alloc(0);
  private transactionId = 0;
  private pending: {
    resolve: (buf: Buffer) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly unitId: number,
    private readonly timeoutMs = 9000,
  ) {}

  async connect(): Promise<void> {
    if (this.socket) return;
    const socket = new Socket();
    socket.setNoDelay(true);
    this.socket = socket;
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', (err) => this.failPending(err));
    socket.on('close', () => this.failPending(new Error('connection closed')));
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        socket.destroy();
        rejectPromise(new Error(`connect timeout to ${this.host}:${this.port}`));
      }, this.timeoutMs);
      socket.connect(this.port, this.host, () => {
        clearTimeout(timer);
        resolvePromise();
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        rejectPromise(err);
      });
    });
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    // MBAP header is 7 bytes; byte 4-5 = length of unit id + PDU.
    while (this.buffer.length >= 7) {
      const length = this.buffer.readUInt16BE(4);
      const frameLength = 6 + length;
      if (this.buffer.length < frameLength) return;
      const frame = this.buffer.subarray(0, frameLength);
      this.buffer = this.buffer.subarray(frameLength);
      if (this.pending) {
        const { resolve, timer } = this.pending;
        this.pending = null;
        clearTimeout(timer);
        resolve(Buffer.from(frame));
      }
    }
  }

  private failPending(err: Error): void {
    if (!this.pending) return;
    const { reject, timer } = this.pending;
    this.pending = null;
    clearTimeout(timer);
    reject(err);
  }

  private async transact(pdu: Buffer): Promise<Buffer> {
    if (!this.socket) throw new Error('not connected');
    this.transactionId = (this.transactionId + 1) & 0xffff;
    const header = Buffer.alloc(7);
    header.writeUInt16BE(this.transactionId, 0);
    header.writeUInt16BE(0, 2); // protocol id
    header.writeUInt16BE(pdu.length + 1, 4); // unit id + pdu
    header.writeUInt8(this.unitId, 6);
    const frame = Buffer.concat([header, pdu]);
    const response = new Promise<Buffer>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending = null;
        rejectPromise(new Error('modbus response timeout'));
      }, this.timeoutMs);
      this.pending = { resolve: resolvePromise, reject: rejectPromise, timer };
    });
    this.socket.write(frame);
    const resp = await response;
    const respPdu = resp.subarray(7);
    if (respPdu.length > 0 && respPdu[0] & 0x80) {
      const code = respPdu.length > 1 ? respPdu[1] : -1;
      throw new Error(`modbus exception ${code}`);
    }
    return respPdu;
  }

  /** Read `quantity` holding registers starting at `address`. Returns raw u16 values. */
  async readHoldingRegisters(address: number, quantity: number): Promise<number[]> {
    const pdu = Buffer.alloc(5);
    pdu.writeUInt8(0x03, 0);
    pdu.writeUInt16BE(address, 1);
    pdu.writeUInt16BE(quantity, 3);
    const resp = await this.transact(pdu);
    if (resp.length < 2 || resp[0] !== 0x03) throw new Error('unexpected FC3 response');
    const byteCount = resp[1];
    const data = resp.subarray(2, 2 + byteCount);
    const out: number[] = [];
    for (let i = 0; i + 1 < data.length; i += 2) out.push(data.readUInt16BE(i));
    if (out.length !== quantity) {
      throw new Error(`expected ${quantity} registers, got ${out.length}`);
    }
    return out;
  }

  async close(): Promise<void> {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    this.buffer = Buffer.alloc(0);
    this.pending = null;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
