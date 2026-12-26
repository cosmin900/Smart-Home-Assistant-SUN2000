/**
 * Minimal Tuya plug for tests: protocol 3.3, 3.4 and 3.5, written from the
 * wire format (independent of the client library's parser).
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import net from 'node:net';
import { crc32 } from 'node:zlib';

const CMD = { NEG_START: 3, NEG_RES: 4, NEG_FINISH: 5, CONTROL: 7, STATUS: 8, HEARTBEAT: 9, QUERY: 10, CONTROL_NEW: 13, QUERY_NEW: 16, REFRESH: 18 };

export interface FakeTuyaPlug {
  port: number;
  dps: Record<string, unknown>;
  /** Number of switch commands received. */
  commands: number;
  close(): Promise<void>;
}

const u32 = (...values: number[]) => {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
};

function ecb(key: Buffer, data: Buffer, decrypt = false, padding = true): Buffer {
  const c = (decrypt ? createDecipheriv : createCipheriv)('aes-128-ecb', key, null);
  c.setAutoPadding(padding);
  return Buffer.concat([c.update(data), c.final()]);
}

export async function fakeTuyaPlug(version: '3.3' | '3.4' | '3.5', localKey: string): Promise<FakeTuyaPlug> {
  const key = Buffer.from(localKey);
  const sockets = new Set<net.Socket>();
  const plug: FakeTuyaPlug = {
    port: 0,
    dps: { '1': false, '18': 0, '19': 0, '20': 2312 },
    commands: 0,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    let session: Buffer = key;
    let nonces: [Buffer, Buffer] | null = null;

    const send = (seq: number, cmd: number, data: Buffer) => {
      const body = Buffer.concat([u32(0), data]); // return code 0
      if (version === '3.5') {
        const header = Buffer.concat([Buffer.from([0, 0]), u32(seq, cmd, body.length + 28)]);
        const iv = randomBytes(12);
        const c = createCipheriv('aes-128-gcm', session, iv);
        c.setAAD(header);
        const enc = Buffer.concat([c.update(body), c.final()]);
        socket.write(Buffer.concat([u32(0x6699), header, iv, enc, c.getAuthTag(), u32(0x9966)]));
        return;
      }
      const payload = Buffer.concat([u32(0), version === '3.4' ? ecb(session, data) : data.length ? ecb(session, data) : data]);
      const trailer = version === '3.4' ? 36 : 8;
      const head = Buffer.concat([u32(0x55aa, seq, cmd, payload.length + trailer), payload]);
      const check = version === '3.4' ? createHmac('sha256', session).update(head).digest() : u32(crc32(head));
      socket.write(Buffer.concat([head, check, u32(0xaa55)]));
    };

    /** Returns [sequence, command, plaintext] or throws on a foreign frame. */
    const open = (frame: Buffer): [number, number, Buffer] => {
      if (version === '3.5') {
        if (frame.readUInt32BE(0) !== 0x6699) throw new Error('not 3.5');
        const d = createDecipheriv('aes-128-gcm', session, frame.subarray(18, 30));
        d.setAAD(frame.subarray(4, 18));
        d.setAuthTag(frame.subarray(frame.length - 20, frame.length - 4));
        const plain = Buffer.concat([d.update(frame.subarray(30, frame.length - 20)), d.final()]);
        return [frame.readUInt32BE(6), frame.readUInt32BE(10), plain];
      }
      if (frame.readUInt32BE(0) !== 0x55aa) throw new Error('not 55aa');
      const [seq, cmd] = [frame.readUInt32BE(4), frame.readUInt32BE(8)];
      if (version === '3.4') {
        const mac = createHmac('sha256', session).update(frame.subarray(0, frame.length - 36)).digest();
        if (!mac.equals(frame.subarray(frame.length - 36, frame.length - 4))) throw new Error('bad hmac');
        const enc = frame.subarray(16, frame.length - 36);
        return [seq, cmd, enc.length ? ecb(session, enc, true) : enc];
      }
      let enc = frame.subarray(16, frame.length - 8);
      if (enc.subarray(0, 3).toString() === '3.3') enc = enc.subarray(15);
      return [seq, cmd, enc.length ? ecb(session, enc, true) : enc];
    };

    const json = (plain: Buffer) => {
      const text = plain.toString().startsWith(version) ? plain.subarray(15).toString() : plain.toString();
      return JSON.parse(text) as { dps?: Record<string, unknown>; data?: { dps: Record<string, unknown> } };
    };
    const status = (seq: number) => {
      const t = Math.floor(Date.now() / 1000);
      const body = version === '3.3' ? { dps: plug.dps, t } : { protocol: 4, t, data: { dps: plug.dps } };
      send(seq, CMD.STATUS, Buffer.from(JSON.stringify(body)));
    };

    socket.on('data', (chunk) => {
      let rest = chunk;
      try {
        while (rest.length >= 18) {
          const size = rest.readUInt32BE(0) === 0x6699 ? rest.readUInt32BE(14) + 22 : rest.readUInt32BE(12) + 16;
          const [seq, cmd, plain] = open(rest.subarray(0, size));
          rest = rest.subarray(size);
          if (cmd === CMD.NEG_START) {
            nonces = [Buffer.from(plain.subarray(0, 16)), randomBytes(16)];
            send(seq, CMD.NEG_RES, Buffer.concat([nonces[1], createHmac('sha256', key).update(nonces[0]).digest()]));
          } else if (cmd === CMD.NEG_FINISH && nonces) {
            const [local, remote] = nonces;
            const mixed = Buffer.from(local.map((b, i) => b ^ remote[i]));
            if (version === '3.4') session = ecb(key, mixed, false, false);
            else session = createCipheriv('aes-128-gcm', key, local.subarray(0, 12)).update(mixed);
          } else if (cmd === CMD.QUERY || cmd === CMD.QUERY_NEW) {
            send(seq, cmd, Buffer.from(JSON.stringify({ dps: plug.dps })));
          } else if (cmd === CMD.CONTROL || cmd === CMD.CONTROL_NEW) {
            const msg = json(plain);
            plug.commands++;
            Object.assign(plug.dps, msg.data?.dps ?? msg.dps);
            const on = plug.dps['1'] === true;
            Object.assign(plug.dps, { '18': on ? 8700 : 0, '19': on ? 20000 : 0 });
            status(seq);
          } else if (cmd === CMD.REFRESH) {
            send(seq, CMD.REFRESH, Buffer.alloc(0));
          } else if (cmd === CMD.HEARTBEAT) {
            send(seq, CMD.HEARTBEAT, Buffer.alloc(0));
          }
        }
      } catch {
        // Real plugs drop the connection on frames they cannot read.
        socket.destroy();
      }
    });
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  plug.port = (server.address() as net.AddressInfo).port;
  return plug;
}
