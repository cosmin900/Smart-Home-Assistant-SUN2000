import { connect as netConnect, type Socket } from 'node:net';

/**
 * Minimal MQTT 3.1.1 client: connect, subscribe (QoS 0/1), receive publishes.
 * Just enough for broker bridges that only push state (e.g. openmiio_agent on
 * a Xiaomi gateway). No publishing, no TLS, no retained/will handling.
 */

export interface MqttMessage {
  topic: string;
  payload: Buffer;
}

export interface MqttOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  clientId: string;
  topics: string[];
  keepAliveS?: number;
  timeoutMs?: number;
  onMessage: (msg: MqttMessage) => void;
  onClose?: (err?: Error) => void;
}

function encodeRemainingLength(len: number): Buffer {
  const bytes: number[] = [];
  let value = len;
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) byte |= 0x80;
    bytes.push(byte);
  } while (value > 0);
  return Buffer.from(bytes);
}

function utf8Field(value: string): Buffer {
  const data = Buffer.from(value, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(data.length, 0);
  return Buffer.concat([len, data]);
}

function packet(typeAndFlags: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([typeAndFlags]), encodeRemainingLength(body.length), body]);
}

export class MqttClient {
  private socket: Socket | null = null;
  private buffer = Buffer.alloc(0);
  private packetId = 0;
  private pingTimer: NodeJS.Timeout | null = null;
  private closedByUs = false;
  isOpen = false;
  lastInboundAt = 0;

  constructor(private readonly opts: MqttOptions) {}

  connect(): Promise<void> {
    const timeoutMs = this.opts.timeoutMs ?? 10000;
    const keepAliveS = this.opts.keepAliveS ?? 60;
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.teardown();
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error(`MQTT connect timeout to ${this.opts.host}:${this.opts.port}`)), timeoutMs);

      const socket = netConnect({ host: this.opts.host, port: this.opts.port });
      this.socket = socket;
      socket.setNoDelay(true);
      socket.on('error', (err) => {
        // Before connect completes this fails the attempt; afterwards the
        // 'close' handler is what reports the drop.
        if (!settled) fail(err);
      });
      socket.on('data', (chunk) => {
        this.lastInboundAt = Date.now();
        try {
          this.onData(chunk, {
            onConnack: (rc) => {
              if (rc !== 0) {
                fail(new Error(`MQTT CONNACK refused (code ${rc})`));
                return;
              }
              this.sendSubscribe();
            },
            onSuback: () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              this.isOpen = true;
              this.lastInboundAt = Date.now();
              this.pingTimer = setInterval(() => {
                this.write(packet(0xc0, Buffer.alloc(0))); // PINGREQ
              }, Math.max(5, Math.floor(keepAliveS / 2)) * 1000);
              this.pingTimer.unref?.();
              resolve();
            },
          });
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
      });
      socket.on('close', () => {
        const wasOpen = this.isOpen;
        this.teardown();
        if (!settled) {
          fail(new Error('MQTT socket closed during connect'));
        } else if (wasOpen && !this.closedByUs) {
          this.opts.onClose?.(new Error('MQTT connection closed'));
        }
      });
      socket.once('connect', () => {
        this.write(this.buildConnect(keepAliveS));
      });
    });
  }

  private buildConnect(keepAliveS: number): Buffer {
    const hasUser = this.opts.username !== undefined && this.opts.username !== '';
    const hasPass = this.opts.password !== undefined && this.opts.password !== '';
    let flags = 0x02; // clean session
    if (hasUser) flags |= 0x80;
    if (hasPass) flags |= 0x40;
    const variableHeader = Buffer.concat([
      utf8Field('MQTT'),
      Buffer.from([4, flags, (keepAliveS >> 8) & 0xff, keepAliveS & 0xff]),
    ]);
    const payloadParts = [utf8Field(this.opts.clientId)];
    if (hasUser) payloadParts.push(utf8Field(this.opts.username as string));
    if (hasPass) payloadParts.push(utf8Field(this.opts.password as string));
    return packet(0x10, Buffer.concat([variableHeader, ...payloadParts]));
  }

  private sendSubscribe(): void {
    this.packetId = (this.packetId % 0xffff) + 1;
    const id = Buffer.alloc(2);
    id.writeUInt16BE(this.packetId, 0);
    const parts: Buffer[] = [id];
    for (const topic of this.opts.topics) {
      parts.push(utf8Field(topic));
      parts.push(Buffer.from([0])); // requested QoS 0
    }
    this.write(packet(0x82, Buffer.concat(parts)));
  }

  private onData(
    chunk: Buffer,
    events: { onConnack: (rc: number) => void; onSuback: () => void },
  ): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const parsed = this.tryParsePacket();
      if (!parsed) return;
      const { header, body } = parsed;
      const type = header >> 4;
      if (type === 2) {
        // CONNACK: session present + return code
        events.onConnack(body.length >= 2 ? body[1] : 5);
      } else if (type === 9) {
        events.onSuback();
      } else if (type === 3) {
        // PUBLISH
        const qos = (header >> 1) & 0x03;
        if (body.length < 2) continue;
        const topicLen = body.readUInt16BE(0);
        const topic = body.subarray(2, 2 + topicLen).toString('utf8');
        let offset = 2 + topicLen;
        let publishId = 0;
        if (qos > 0) {
          publishId = body.readUInt16BE(offset);
          offset += 2;
        }
        const payload = body.subarray(offset);
        if (qos === 1) {
          const ack = Buffer.alloc(2);
          ack.writeUInt16BE(publishId, 0);
          this.write(packet(0x40, ack)); // PUBACK
        }
        this.opts.onMessage({ topic, payload: Buffer.from(new Uint8Array(payload)) });
      }
      // PINGRESP (13) and everything else: ignore
    }
  }

  /** Returns one full packet from the buffer, or null when incomplete. */
  private tryParsePacket(): { header: number; body: Buffer } | null {
    if (this.buffer.length < 2) return null;
    let multiplier = 1;
    let remaining = 0;
    let pos = 1;
    for (;;) {
      if (pos >= this.buffer.length) return null;
      const byte = this.buffer[pos];
      remaining += (byte & 0x7f) * multiplier;
      pos += 1;
      if ((byte & 0x80) === 0) break;
      multiplier *= 128;
      if (pos > 5) throw new Error('MQTT remaining length overflow');
    }
    if (this.buffer.length < pos + remaining) return null;
    const header = this.buffer[0];
    const body = this.buffer.subarray(pos, pos + remaining);
    this.buffer = this.buffer.subarray(pos + remaining);
    return { header, body: Buffer.from(body) };
  }

  private write(data: Buffer): void {
    if (this.socket && !this.socket.destroyed) this.socket.write(data);
  }

  private teardown(): void {
    this.isOpen = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    this.buffer = Buffer.alloc(0);
  }

  async close(): Promise<void> {
    this.closedByUs = true;
    if (this.socket && !this.socket.destroyed) {
      try {
        this.socket.write(packet(0xe0, Buffer.alloc(0))); // DISCONNECT
      } catch {
        // ignore
      }
    }
    this.teardown();
  }
}
