import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifyWebsocket from '@fastify/websocket';
import { count, eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerApi } from './api.js';
import { attachUser } from './auth.js';
import { config } from './config.js';
import { ConnectorManager } from './connectors/manager.js';
import { HuaweiConnector } from './connectors/huawei.js';
import { LgWebosConnector } from './connectors/lg-webos.js';
import { ShellyConnector } from './connectors/shelly.js';
import { TruenasConnector } from './connectors/truenas.js';
import { GoveeConnector } from './connectors/govee.js';
import { TuyaConnector } from './connectors/tuya.js';
import { XiaomiMqttConnector } from './connectors/xiaomi.js';
import { metricId } from './connectors/types.js';
import { openDb, openMemoryDb, type Db } from './db/index.js';
import type Database from 'better-sqlite3';
import {
  connectors as connectorsTable,
  kv,
  ruleEvents,
  rules as rulesTable,
  users,
} from './db/schema.js';
import { hashPassword } from './lib/password.js';
import { RulesEngine, type RuleRow, type Snapshot } from './rules/engine.js';
import { ruleDefinitionSchema, type RuleAction } from './rules/schema.js';
import { Scheduler } from './scheduler.js';
import { WsHub } from './ws.js';

export interface Hub {
  app: FastifyInstance;
  db: Db;
  raw: Database.Database;
  manager: ConnectorManager;
  engine: RulesEngine;
  scheduler: Scheduler;
  wsHub: WsHub;
  startedAt: number;
  stop: () => Promise<void>;
}

export interface BuildOptions {
  /** ':memory:' for tests, or a file path. Defaults to DATA_DIR/home-hub.db. */
  dbPath?: string;
  /** Seed the env admin + the Huawei connector when tables are empty. */
  seed?: boolean;
  /** Serve the built WebUI from dist-web/. */
  serveWeb?: boolean;
}

export async function buildHub(opts: BuildOptions = {}): Promise<Hub> {
  const { db, raw } =
    opts.dbPath === ':memory:' ? openMemoryDb() : openDb(opts.dbPath);
  const startedAt = Date.now();
  const wsHub = new WsHub();

  const manager = new ConnectorManager(db);
  manager.registerFactory('huawei-modbus', (record) => new HuaweiConnector(record));
  manager.registerFactory('shelly', (record) => new ShellyConnector(record));
  manager.registerFactory('tuya', (record) => new TuyaConnector(record));
  manager.registerFactory('lg-webos', (record) => new LgWebosConnector(record));
  manager.registerFactory('truenas', (record) => new TruenasConnector(record));
  manager.registerFactory('govee-cloud', (record) => new GoveeConnector(record));
  manager.registerFactory('xiaomi-mqtt', (record) => new XiaomiMqttConnector(record));

  const executeAction = async (_rule: RuleRow, action: RuleAction): Promise<string> => {
    switch (action.type) {
      case 'log':
        return action.message ?? 'logged';
      case 'webhook': {
        const res = await fetch(action.url, {
          method: action.method,
          headers: { 'content-type': 'application/json' },
          body:
            action.method === 'POST'
              ? JSON.stringify({ rule: _rule.name, ts: Date.now() })
              : undefined,
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`webhook HTTP ${res.status}`);
        return `webhook HTTP ${res.status}`;
      }
      case 'connector.set': {
        await manager.act(action.connector, action.output, action.value);
        return `set ${action.connector}.${action.output} = ${String(action.value)}`;
      }
    }
  };

  const engine = new RulesEngine(config.tz, executeAction);
  restoreRuleStates(raw, engine);

  let evaluating = false;
  const evaluateAndRecord = async (): Promise<void> => {
    if (evaluating) return;
    evaluating = true;
    try {
      const rows = await db.select().from(rulesTable);
      const rules: RuleRow[] = [];
      for (const row of rows) {
        try {
          rules.push({
            id: row.id,
            name: row.name,
            enabled: row.enabled === 1,
            dryRun: row.dryRun === 1,
            definition: ruleDefinitionSchema.parse(JSON.parse(row.definition)),
          });
        } catch (err) {
          console.error(`[rules] rule ${row.id} has an invalid definition:`, err);
        }
      }
      if (rules.length === 0) return;
      const snapshot: Snapshot = new Map(
        Object.entries(manager.getLatest()).map(([k, v]) => [k, v]),
      );
      const events = await engine.evaluate(rules, snapshot, Date.now());
      for (const ev of events) {
        await db.insert(ruleEvents).values({
          ruleId: ev.ruleId,
          ts: Date.now(),
          kind: ev.kind,
          detail: JSON.stringify(ev.detail),
        });
        wsHub.broadcast({ type: 'rule_event', event: ev });
      }
    } catch (err) {
      console.error('[rules] evaluation failed:', err);
    } finally {
      evaluating = false;
    }
  };

  manager.onSamples((connectorKey, result, ts) => {
    const values: Record<string, number> = {};
    for (const s of result.samples) values[metricId(connectorKey, s.metric)] = s.value;
    wsHub.broadcast({ type: 'samples', connector: connectorKey, ts, values });
    wsHub.broadcast({ type: 'connector_state', connectors: manager.listHealth() });
    void evaluateAndRecord();
  });

  const app = Fastify({ logger: false });
  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket);
  app.addHook('preHandler', attachUser(db));

  const scheduler = new Scheduler(raw);
  registerApi(app, { db, raw, manager, scheduler, wsHub, startedAt });

  // ---- WebUI (built frontend) ----
  const webDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist-web');
  if (opts.serveWeb !== false && existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.status(404).send({ error: 'not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  // ---- seeding ----
  if (opts.seed !== false) {
    const [{ value: userCount }] = await db.select({ value: count() }).from(users);
    if (userCount === 0 && config.seedAdminUser && config.seedAdminPassword) {
      const passwordHash = await hashPassword(config.seedAdminPassword);
      await db.insert(users).values({
        username: config.seedAdminUser,
        passwordHash,
        role: 'admin',
        createdAt: Date.now(),
      });
      console.log(`[hub] seeded admin user '${config.seedAdminUser}'`);
    }
    const [{ value: connectorCount }] = await db.select({ value: count() }).from(connectorsTable);
    // Seed the inverter only on a truly fresh install. Once the user has
    // managed connectors themselves (flag set on any create, below and in the
    // API), never resurrect a connector they deleted.
    const seedFlags = await db.select().from(kv).where(eq(kv.key, 'connectors_managed'));
    if (connectorCount === 0 && seedFlags.length === 0 && config.huawei.host) {
      await db.insert(connectorsTable).values({
        key: 'inverter',
        type: 'huawei-modbus',
        name: 'Huawei SUN2000',
        config: JSON.stringify({
          host: config.huawei.host,
          port: config.huawei.port,
          unit: config.huawei.unit,
          meterSign: config.huawei.meterSign,
        }),
        intervalS: config.huawei.intervalS,
        access: 'read',
        enabled: 1,
        createdAt: Date.now(),
      });
      console.log(`[hub] seeded huawei connector for ${config.huawei.host}:${config.huawei.port}`);
      await db.insert(kv).values({ key: 'connectors_managed', value: 'seeded' }).onConflictDoNothing();
    }
  }

  await manager.loadFromDb();
  scheduler.start();
  const tick = setInterval(() => void evaluateAndRecord(), 1000);
  tick.unref?.();

  return {
    app,
    db,
    raw,
    manager,
    engine,
    scheduler,
    wsHub,
    startedAt,
    stop: async () => {
      clearInterval(tick);
      scheduler.stop();
      await manager.stopAll();
      await app.close();
      raw.close();
    },
  };
}

/**
 * Rules with elseActions that had fired and not released before a restart
 * stay "on", so the matching "off" command is not lost.
 */
function restoreRuleStates(raw: Database.Database, engine: RulesEngine): void {
  const rows = raw.prepare('SELECT id, name, enabled, dry_run, definition FROM rules').all() as {
    id: number;
    name: string;
    enabled: number;
    dry_run: number;
    definition: string;
  }[];
  const last = raw.prepare(
    `SELECT ts, kind, detail FROM rule_events
     WHERE rule_id = ? AND kind IN ('fired', 'released') ORDER BY ts DESC, id DESC LIMIT 1`,
  );
  for (const row of rows) {
    try {
      const definition = ruleDefinitionSchema.parse(JSON.parse(row.definition));
      if (definition.elseActions.length === 0) continue;
      const ev = last.get(row.id) as { ts: number; kind: string; detail: string } | undefined;
      if (!ev || ev.kind !== 'fired') continue;
      const dryRun = row.dry_run === 1;
      if ((JSON.parse(ev.detail) as { dryRun?: boolean }).dryRun !== dryRun) continue;
      engine.restoreOn(
        { id: row.id, name: row.name, enabled: row.enabled === 1, dryRun, definition },
        ev.ts,
      );
    } catch (err) {
      console.error(`[rules] could not restore state of rule ${row.id}:`, err);
    }
  }
}

// Re-exported for tests/tools that need a row lookup by key.
export async function findConnector(db: Db, key: string) {
  const rows = await db
    .select()
    .from(connectorsTable)
    .where(eq(connectorsTable.key, key))
    .limit(1);
  return rows[0] ?? null;
}
