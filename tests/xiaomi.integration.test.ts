import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { XiaomiMqttConnector } from '../src/connectors/xiaomi.js';
import type { ConnectorRecord } from '../src/connectors/types.js';

const MAC1 = 'a4:c1:38:11:22:33';
const MAC2 = 'a4:c1:38:44:55:66';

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

function publishPacket(topic: string, payload: string): Buffer {
  const topicBuf = Buffer.from(topic, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(topicBuf.length, 0);
  const body = Buffer.concat([len, topicBuf, Buffer.from(payload, 'utf8')]);
  return Buffer.concat([Buffer.from([0x30]), encodeRemainingLength(body.length), body]);
}

function bleEvent(mac: string, frmCnt: number, evt: { eid: number; edata: string }[]): string {
  return JSON.stringify({
    id: 12345,
    method: '_async.ble_event',
    params: {
      dev: { did: 'blt.3.test', mac: mac.toUpperCase(), pdid: 1371 },
      evt,
      frmCnt,
      gwts: 1700000000,
    },
  });
}

describe('xiaomi-mqtt connector against a mock gateway broker', () => {
  let server: Server;
  let port = 0;
  let brokerSocket: Socket | null = null;

  function brokerPublish(topic: string, payload: string, split = false): void {
    if (!brokerSocket) throw new Error('client not connected');
    const pkt = publishPacket(topic, payload);
    if (split) {
      const mid = Math.floor(pkt.length / 2);
      brokerSocket.write(pkt.subarray(0, mid));
      setTimeout(() => brokerSocket?.write(pkt.subarray(mid)), 30);
    } else {
      brokerSocket.write(pkt);
    }
  }

  beforeAll(async () => {
    server = createServer((socket) => {
      brokerSocket = socket;
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (buf.length < 2) return;
          let multiplier = 1;
          let remaining = 0;
          let pos = 1;
          let incomplete = false;
          for (;;) {
            if (pos >= buf.length) {
              incomplete = true;
              break;
            }
            const byte = buf[pos];
            remaining += (byte & 0x7f) * multiplier;
            pos += 1;
            if ((byte & 0x80) === 0) break;
            multiplier *= 128;
          }
          if (incomplete || buf.length < pos + remaining) return;
          const header = buf[0];
          const body = buf.subarray(pos, pos + remaining);
          buf = buf.subarray(pos + remaining);
          const type = header >> 4;
          if (type === 1) {
            socket.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); // CONNACK
          } else if (type === 8) {
            const id = body.subarray(0, 2);
            socket.write(Buffer.concat([Buffer.from([0x90, 0x03]), id, Buffer.from([0x00])])); // SUBACK
          } else if (type === 12) {
            socket.write(Buffer.from([0xd0, 0x00])); // PINGRESP
          }
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
  });
  afterAll(async () => {
    brokerSocket?.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  });

  function makeConnector(): XiaomiMqttConnector {
    const record: ConnectorRecord = {
      id: 11,
      key: 'camere',
      type: 'xiaomi-mqtt',
      name: 'Camere',
      config: { host: '127.0.0.1', port, rooms: { [MAC1]: 'Dormitor' } },
      intervalS: 60,
      access: 'read',
      enabled: true,
    };
    return new XiaomiMqttConnector(record);
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('connects, decodes MiBeacon events, dedupes frames, names rooms', async () => {
    const conn = makeConnector();
    const first = await conn.poll();
    expect(first.samples).toEqual([{ metric: 'gateway_online', value: 1 }]);
    expect(first.info?.['sensors']).toBe('0');

    // Combined temp+humidity (4109) and battery (4106) for the mapped sensor.
    brokerPublish('central/report', bleEvent(MAC1, 7, [
      { eid: 4109, edata: 'ea002a02' },
      { eid: 4106, edata: '5c' },
    ]));
    await sleep(60);
    const second = await conn.poll();
    const byMetric = Object.fromEntries(second.samples.map((s) => [s.metric, s.value]));
    expect(byMetric['temp_dormitor_c']).toBe(23.4);
    expect(byMetric['humidity_dormitor_pct']).toBe(55.4);
    expect(byMetric['battery_dormitor_pct']).toBe(92);
    expect(second.info?.['sensors']).toBe('1');

    // The same frame republished on the other report topic is a duplicate.
    brokerPublish('miio/report', bleEvent(MAC1, 7, [{ eid: 4100, edata: '0000' }]));
    await sleep(60);
    const third = await conn.poll();
    const thirdByMetric = Object.fromEntries(third.samples.map((s) => [s.metric, s.value]));
    expect(thirdByMetric['temp_dormitor_c']).toBe(23.4);

    // Unmapped sensor with separate temperature (4100) and humidity (4102).
    brokerPublish('central/report', bleEvent(MAC2, 3, [
      { eid: 4100, edata: 'd700' },
      { eid: 4102, edata: 'c201' },
    ]));
    await sleep(60);
    const fourth = await conn.poll();
    const fourthByMetric = Object.fromEntries(fourth.samples.map((s) => [s.metric, s.value]));
    expect(fourthByMetric['temp_mac_a4c138445566_c']).toBe(21.5);
    expect(fourthByMetric['humidity_mac_a4c138445566_pct']).toBe(45.0);
    expect(fourth.info?.['sensors']).toBe('2');

    // A publish split across two TCP chunks still parses.
    brokerPublish('central/report', bleEvent(MAC1, 8, [{ eid: 4100, edata: 'e600' }]), true);
    await sleep(120);
    const fifth = await conn.poll();
    const fifthByMetric = Object.fromEntries(fifth.samples.map((s) => [s.metric, s.value]));
    expect(fifthByMetric['temp_dormitor_c']).toBe(23.0);

    // Naming a sensor applies live: no reconnect, the last reading is kept.
    expect(conn.renameSensor('mac_a4c138445566', 'Birou')).toMatchObject({ 'a4:c1:38:44:55:66': 'Birou' });
    const sixth = await conn.poll();
    expect(sixth.samples.find((s) => s.metric === 'temp_birou_c')?.value).toBe(21.5);
    expect(conn.renameSensor('nu_exista', 'X')).toBeNull();

    await conn.stop();
  });

  it('decodes the newer float codes and reports the ones it does not know', async () => {
    const conn = makeConnector();
    await conn.poll();
    const float = (v: number) => {
      const b = Buffer.alloc(4);
      b.writeFloatLE(v);
      return b.toString('hex');
    };
    brokerPublish('central/report', bleEvent(MAC1, 1, [
      { eid: 19457, edata: float(21.37) },
      { eid: 19458, edata: '37' },
      { eid: 18435, edata: '60' },
      { eid: 9999, edata: 'abcd' },
    ]));
    brokerPublish('central/report', bleEvent(MAC2, 1, [
      { eid: 18433, edata: float(-3.5) },
      { eid: 18440, edata: float(61.25) },
    ]));
    await sleep(60);
    const result = await conn.poll();
    const byMetric = Object.fromEntries(result.samples.map((s) => [s.metric, s.value]));
    expect(byMetric).toMatchObject({
      temp_dormitor_c: 21.4,
      humidity_dormitor_pct: 55,
      battery_dormitor_pct: 96,
      temp_mac_a4c138445566_c: -3.5,
      humidity_mac_a4c138445566_pct: 61.3,
    });
    expect(result.info).toMatchObject({
      sensors: '2',
      'citiri Bluetooth': '2',
      'coduri necunoscute': '9999=abcd',
      topicuri: 'central/report (2)',
    });
    await conn.stop();
  });

  it('fails the poll when the broker is unreachable', async () => {
    const record: ConnectorRecord = {
      id: 12,
      key: 'mort',
      type: 'xiaomi-mqtt',
      name: 'Mort',
      config: { host: '127.0.0.1', port: 1, timeoutMs: 1000 },
      intervalS: 60,
      access: 'read',
      enabled: true,
    };
    await expect(new XiaomiMqttConnector(record).poll()).rejects.toThrow();
  });
});
