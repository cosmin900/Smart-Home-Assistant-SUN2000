import type Database from 'better-sqlite3';
import { count, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  clearSessionCookie,
  createSession,
  destroySession,
  requireAdmin,
  requireAuth,
  setSessionCookie,
  SESSION_COOKIE,
} from './auth.js';
import type { ConnectorManager } from './connectors/manager.js';
import { rowToRecord } from './connectors/manager.js';
import { huaweiConfigSchema } from './connectors/huawei.js';
import { lgWebosConfigSchema } from './connectors/lg-webos.js';
import { shellyConfigSchema } from './connectors/shelly.js';
import { truenasConfigSchema } from './connectors/truenas.js';
import { goveeConfigSchema } from './connectors/govee.js';
import { tuyaConfigSchema } from './connectors/tuya.js';
import { slugify, xiaomiConfigSchema, XiaomiMqttConnector } from './connectors/xiaomi.js';
import { CONNECTOR_OUTPUTS } from './connectors/capabilities.js';
import type { Db } from './db/index.js';
import {
  connectors as connectorsTable,
  kv,
  ruleEvents,
  rules as rulesTable,
  users,
} from './db/schema.js';
import type { Scheduler } from './scheduler.js';
import { hashPassword, verifyPassword } from './lib/password.js';
import { ruleDefinitionSchema, type RuleDefinition } from './rules/schema.js';
import type { WsHub } from './ws.js';
import { queryHistory } from './history.js';

export interface ApiDeps {
  db: Db;
  raw: Database.Database;
  manager: ConnectorManager;
  scheduler: Scheduler;
  wsHub: WsHub;
  startedAt: number;
}

/**
 * Deep-walk a parsed rule definition and replace connector references
 * (`connector` / `connectorKey` fields and `key.metric` ids) from oldKey to newKey.
 * Returns the rewritten definition, or null when nothing referenced oldKey.
 */
export function replaceConnectorKey(node: unknown, oldKey: string, newKey: string): unknown | null {
  let changed = false;
  const walk = (n: unknown): unknown => {
    if (Array.isArray(n)) return n.map(walk);
    if (n !== null && typeof n === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(n as Record<string, unknown>)) {
        if ((k === 'connector' || k === 'connectorKey') && v === oldKey) {
          out[k] = newKey;
          changed = true;
        } else if (
          (k === 'metric' || k === 'valueMetric') &&
          typeof v === 'string' &&
          v.startsWith(`${oldKey}.`)
        ) {
          out[k] = `${newKey}${v.slice(oldKey.length)}`;
          changed = true;
        } else {
          out[k] = walk(v);
        }
      }
      return out;
    }
    return n;
  };
  const result = walk(node);
  return changed ? result : null;
}

/** Replace one metric id in a rule definition; null when it was not used. */
function renameMetric(node: unknown, from: string, to: string): unknown | null {
  let changed = false;
  const walk = (n: unknown): unknown => {
    if (Array.isArray(n)) return n.map(walk);
    if (n === null || typeof n !== 'object') return n;
    return Object.fromEntries(
      Object.entries(n).map(([k, v]) => {
        if ((k === 'metric' || k === 'valueMetric') && v === from) {
          changed = true;
          return [k, to];
        }
        return [k, walk(v)];
      }),
    );
  };
  const result = walk(node);
  return changed ? result : null;
}

const CONFIG_SCHEMAS: Record<string, z.ZodTypeAny> = {
  'huawei-modbus': huaweiConfigSchema,
  shelly: shellyConfigSchema,
  tuya: tuyaConfigSchema,
  'lg-webos': lgWebosConfigSchema,
  truenas: truenasConfigSchema,
  'govee-cloud': goveeConfigSchema,
  'xiaomi-mqtt': xiaomiConfigSchema,
};

const usernameSchema = z
  .string()
  .regex(/^[a-z0-9_.-]{3,32}$/i, 'username: 3-32 chars, letters/digits/_.-');
const passwordSchema = z.string().min(8, 'password: at least 8 chars');

// Simple in-memory login throttle: 10 failures / 5 min / IP.
const loginFailures = new Map<string, { count: number; windowStart: number }>();
function loginThrottled(ip: string): boolean {
  const rec = loginFailures.get(ip);
  if (!rec) return false;
  if (Date.now() - rec.windowStart > 5 * 60 * 1000) {
    loginFailures.delete(ip);
    return false;
  }
  return rec.count >= 10;
}
function noteLoginFailure(ip: string): void {
  const rec = loginFailures.get(ip);
  if (!rec || Date.now() - rec.windowStart > 5 * 60 * 1000) {
    loginFailures.set(ip, { count: 1, windowStart: Date.now() });
  } else {
    rec.count += 1;
  }
}

function parseDefinition(raw: string): RuleDefinition | null {
  try {
    return ruleDefinitionSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function registerApi(app: FastifyInstance, deps: ApiDeps): void {
  const { db, raw, manager, scheduler, wsHub } = deps;

  // ---------------- auth ----------------
  app.get('/api/auth/state', async (req) => {
    const [{ value: userCount }] = await db.select({ value: count() }).from(users);
    return {
      setupNeeded: userCount === 0,
      user: req.user ?? null,
    };
  });

  app.post('/api/auth/setup', async (req, reply) => {
    const [{ value: userCount }] = await db.select({ value: count() }).from(users);
    if (userCount > 0) return reply.status(409).send({ error: 'setup already done' });
    const body = z.object({ username: usernameSchema, password: passwordSchema }).parse(req.body);
    const passwordHash = await hashPassword(body.password);
    const [user] = await db
      .insert(users)
      .values({ username: body.username, passwordHash, role: 'admin', createdAt: Date.now() })
      .returning();
    const token = await createSession(db, user.id);
    setSessionCookie(reply, token);
    return { user: { id: user.id, username: user.username, role: 'admin' } };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (loginThrottled(req.ip)) {
      return reply.status(429).send({ error: 'too many failed logins, try again later' });
    }
    const body = z.object({ username: z.string(), password: z.string() }).parse(req.body);
    const rows = await db.select().from(users).where(eq(users.username, body.username)).limit(1);
    const user = rows[0];
    if (!user || !(await verifyPassword(user.passwordHash, body.password))) {
      noteLoginFailure(req.ip);
      return reply.status(401).send({ error: 'invalid credentials' });
    }
    const token = await createSession(db, user.id);
    setSessionCookie(reply, token);
    return { user: { id: user.id, username: user.username, role: user.role } };
  });

  app.post('/api/auth/logout', { preHandler: requireAuth }, async (req, reply) => {
    const token = (req.cookies as Record<string, string | undefined>)[SESSION_COOKIE];
    if (token) await destroySession(db, token);
    clearSessionCookie(reply);
    return { ok: true };
  });

  // ---------------- users (admin) ----------------
  app.get('/api/users', { preHandler: requireAdmin }, async () => {
    const rows = await db
      .select({ id: users.id, username: users.username, role: users.role, createdAt: users.createdAt })
      .from(users);
    return { users: rows };
  });

  app.post('/api/users', { preHandler: requireAdmin }, async (req, reply) => {
    const body = z
      .object({
        username: usernameSchema,
        password: passwordSchema,
        role: z.enum(['admin', 'viewer']).default('viewer'),
      })
      .parse(req.body);
    const existing = await db.select().from(users).where(eq(users.username, body.username)).limit(1);
    if (existing.length > 0) return reply.status(409).send({ error: 'username taken' });
    const passwordHash = await hashPassword(body.password);
    const [user] = await db
      .insert(users)
      .values({ username: body.username, passwordHash, role: body.role, createdAt: Date.now() })
      .returning();
    return { user: { id: user.id, username: user.username, role: user.role } };
  });

  app.delete('/api/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (req.user && req.user.id === id) {
      return reply.status(400).send({ error: 'cannot delete your own account' });
    }
    await db.delete(users).where(eq(users.id, id));
    return { ok: true };
  });

  // ---------------- status ----------------
  app.get('/api/status', { preHandler: requireAuth }, async () => {
    return {
      now: Date.now(),
      startedAt: deps.startedAt,
      uptimeS: Math.round((Date.now() - deps.startedAt) / 1000),
      wsClients: wsHub.size,
      connectors: manager.listHealth(),
      latest: manager.getLatest(),
    };
  });

  // ---------------- connectors ----------------
  app.get('/api/connectors', { preHandler: requireAuth }, async (req) => {
    const rows = await db.select().from(connectorsTable);
    const isAdmin = req.user?.role === 'admin';
    return {
      connectors: rows.map((row) => {
        const record = rowToRecord(row);
        return {
          ...record,
          // Configs hold API keys and passwords: admins only.
          config: isAdmin ? record.config : {},
          health: manager.getHealth(row.key),
          outputs: CONNECTOR_OUTPUTS[record.type] ?? [],
        };
      }),
      types: Object.keys(CONFIG_SCHEMAS),
    };
  });

  const connectorCreateSchema = z.object({
    key: z.string().regex(/^[a-z0-9_-]{2,40}$/i),
    type: z.string().min(1),
    name: z.string().min(1).max(80),
    config: z.record(z.string(), z.unknown()).default({}),
    intervalS: z.number().int().min(5).max(3600).default(30),
    access: z.enum(['read', 'control']).default('read'),
    enabled: z.boolean().default(true),
  });

  function validateConnectorConfig(type: string, cfg: Record<string, unknown>): Record<string, unknown> {
    const schema = CONFIG_SCHEMAS[type];
    if (!schema) throw new Error(`unknown connector type '${type}'`);
    return schema.parse(cfg) as Record<string, unknown>;
  }

  app.post('/api/connectors', { preHandler: requireAdmin }, async (req, reply) => {
    const body = connectorCreateSchema.parse(req.body);
    let validated: Record<string, unknown>;
    try {
      validated = validateConnectorConfig(body.type, body.config);
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
    const existing = await db
      .select()
      .from(connectorsTable)
      .where(eq(connectorsTable.key, body.key))
      .limit(1);
    if (existing.length > 0) return reply.status(409).send({ error: 'connector key taken' });
    await db.insert(connectorsTable).values({
      key: body.key,
      type: body.type,
      name: body.name,
      config: JSON.stringify(validated),
      intervalS: body.intervalS,
      access: body.access,
      enabled: body.enabled ? 1 : 0,
      createdAt: Date.now(),
    });
    await db.insert(kv).values({ key: 'connectors_managed', value: 'user' }).onConflictDoNothing();
    await manager.reloadConnector(body.key);
    return { ok: true };
  });

  app.patch('/api/connectors/:key', { preHandler: requireAdmin }, async (req, reply) => {
    const key = (req.params as { key: string }).key;
    const rows = await db.select().from(connectorsTable).where(eq(connectorsTable.key, key)).limit(1);
    if (rows.length === 0) return reply.status(404).send({ error: 'connector not found' });
    const current = rowToRecord(rows[0]);
    const body = z
      .object({
        name: z.string().min(1).max(80).optional(),
        config: z.record(z.string(), z.unknown()).optional(),
        intervalS: z.number().int().min(5).max(3600).optional(),
        access: z.enum(['read', 'control']).optional(),
        enabled: z.boolean().optional(),
        newKey: z
          .string()
          .min(1)
          .max(64)
          .regex(/^[a-zA-Z0-9][a-zA-Z0-9-_]*$/)
          .optional(),
        type: z.string().min(1).max(64).optional(),
      })
      .parse(req.body);
    const newKey = body.newKey && body.newKey !== key ? body.newKey : key;
    if (newKey !== key) {
      const clash = await db
        .select()
        .from(connectorsTable)
        .where(eq(connectorsTable.key, newKey))
        .limit(1);
      if (clash.length > 0) return reply.status(409).send({ error: 'connector key taken' });
    }
    const newType = body.type ?? current.type;
    let cfg = current.config;
    try {
      if (body.config) {
        // On a type change the provided config replaces the old one wholesale;
        // otherwise it merges over the current config.
        cfg = validateConnectorConfig(
          newType,
          newType !== current.type ? body.config : { ...current.config, ...body.config },
        );
      } else if (newType !== current.type) {
        cfg = validateConnectorConfig(newType, current.config);
      }
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
    const enabledInt = body.enabled === undefined ? (current.enabled ? 1 : 0) : body.enabled ? 1 : 0;
    // One transaction: the connector row plus, on a rename, every place the
    // old key is referenced (sample history and rule definitions).
    const applyUpdate = raw.transaction(() => {
      raw
        .prepare(
          `UPDATE connectors SET key = ?, type = ?, name = ?, config = ?, interval_s = ?, access = ?, enabled = ? WHERE key = ?`,
        )
        .run(
          newKey,
          newType,
          body.name ?? current.name,
          JSON.stringify(cfg),
          body.intervalS ?? current.intervalS,
          body.access ?? current.access,
          enabledInt,
          key,
        );
      if (newKey !== key) {
        raw.prepare(`UPDATE samples SET connector_key = ? WHERE connector_key = ?`).run(newKey, key);
        raw
          .prepare(`UPDATE samples_hourly SET connector_key = ? WHERE connector_key = ?`)
          .run(newKey, key);
        const ruleRows = raw.prepare(`SELECT id, definition FROM rules`).all() as {
          id: number;
          definition: string;
        }[];
        const updRule = raw.prepare(`UPDATE rules SET definition = ? WHERE id = ?`);
        for (const r of ruleRows) {
          const replaced = replaceConnectorKey(JSON.parse(r.definition), key, newKey);
          if (replaced) updRule.run(JSON.stringify(replaced), r.id);
        }
      }
    });
    applyUpdate();
    if (newKey !== key) {
      manager.forgetLatest(key);
      await manager.reloadConnector(key);
    }
    await manager.reloadConnector(newKey);
    return { ok: true, key: newKey };
  });

  // Name a temperature sensor: its history and rules follow the new name.
  app.post('/api/connectors/:key/sensor-name', { preHandler: requireAdmin }, async (req, reply) => {
    const key = (req.params as { key: string }).key;
    const body = z
      .object({ sensor: z.string().min(1).max(80), name: z.string().min(1).max(40) })
      .parse(req.body);
    const driver = manager.getInstance(key);
    if (!(driver instanceof XiaomiMqttConnector)) {
      return reply.status(400).send({ error: 'connector has no nameable sensors' });
    }
    const slug = slugify(body.name);
    if (!slug) return reply.status(400).send({ error: 'name needs letters or digits' });
    if (slug === body.sensor) return { ok: true, sensor: slug };
    const ids = (s: string) => [`temp_${s}_c`, `humidity_${s}_pct`, `battery_${s}_pct`];
    const taken = ids(slug).some((m) => manager.getLatestValue(`${key}.${m}`));
    if (taken) return reply.status(409).send({ error: 'another sensor already has this name' });
    const rooms = driver.renameSensor(body.sensor, body.name);
    if (!rooms) return reply.status(404).send({ error: 'sensor not found' });

    const rows = await db.select().from(connectorsTable).where(eq(connectorsTable.key, key)).limit(1);
    const cfg = { ...rowToRecord(rows[0]).config, rooms };
    const renamed = ids(body.sensor).map((from, i) => ({ from, to: ids(slug)[i] }));
    raw.transaction(() => {
      raw.prepare('UPDATE connectors SET config = ? WHERE key = ?').run(JSON.stringify(cfg), key);
      for (const { from, to } of renamed) {
        for (const table of ['samples', 'samples_hourly']) {
          raw
            .prepare(`UPDATE OR REPLACE ${table} SET metric = ? WHERE connector_key = ? AND metric = ?`)
            .run(to, key, from);
        }
        const ruleRows = raw.prepare('SELECT id, definition FROM rules').all() as {
          id: number;
          definition: string;
        }[];
        for (const r of ruleRows) {
          const next = renameMetric(JSON.parse(r.definition), `${key}.${from}`, `${key}.${to}`);
          if (next) raw.prepare('UPDATE rules SET definition = ? WHERE id = ?').run(JSON.stringify(next), r.id);
        }
      }
    })();
    manager.setRunningConfig(key, cfg);
    for (const { from, to } of renamed) manager.renameLatest(`${key}.${from}`, `${key}.${to}`);
    return { ok: true, sensor: slug };
  });

  app.delete('/api/connectors/:key', { preHandler: requireAdmin }, async (req) => {
    const key = (req.params as { key: string }).key;
    await db.delete(connectorsTable).where(eq(connectorsTable.key, key));
    await manager.reloadConnector(key);
    manager.forgetLatest(key);
    return { ok: true };
  });

  app.post('/api/connectors/:key/poll', { preHandler: requireAdmin }, async (req, reply) => {
    const key = (req.params as { key: string }).key;
    try {
      await manager.pollNow(key);
      return { ok: true, health: manager.getHealth(key) };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/connectors/:key/act', { preHandler: requireAdmin }, async (req, reply) => {
    const key = (req.params as { key: string }).key;
    const body = z
      .object({ output: z.string().min(1), value: z.union([z.boolean(), z.number(), z.string()]) })
      .parse(req.body);
    try {
      await manager.act(key, body.output, body.value);
      return { ok: true };
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ---------------- samples ----------------
  app.get('/api/samples/latest', { preHandler: requireAuth }, async () => {
    return { latest: manager.getLatest() };
  });

  app.get('/api/samples/history', { preHandler: requireAuth }, async (req, reply) => {
    const q = z
      .object({
        metric: z.string().min(3),
        from: z.coerce.number().int().optional(),
        to: z.coerce.number().int().optional(),
        resolution: z.enum(['raw', 'hour', 'auto']).default('raw'),
        /** Target number of points for resolution=auto. */
        points: z.coerce.number().int().min(10).max(2000).default(400),
      })
      .parse(req.query);
    const dot = q.metric.indexOf('.');
    if (dot < 1) return reply.status(400).send({ error: 'metric must be connector.metric' });
    const to = q.to ?? Date.now();
    const from = q.from ?? to - 24 * 3600 * 1000;
    return {
      metric: q.metric,
      resolution: q.resolution,
      ...queryHistory(raw, q.metric.slice(0, dot), q.metric.slice(dot + 1), from, to, q.resolution, q.points),
    };
  });

  app.get('/api/samples/metrics', { preHandler: requireAuth }, async () => {
    const rows = raw
      .prepare(
        `SELECT connector_key || '.' || metric AS id FROM samples GROUP BY connector_key, metric
         UNION SELECT connector_key || '.' || metric FROM samples_hourly GROUP BY connector_key, metric
         ORDER BY id`,
      )
      .all() as { id: string }[];
    return { metrics: rows.map((r) => r.id) };
  });

  // ---------------- rules ----------------
  async function validateRuleTargets(definition: RuleDefinition): Promise<string | null> {
    if (definition.trigger.kind === 'cron' && definition.elseActions.length > 0) {
      return 'a cron rule has no "off" moment; use a time window condition instead';
    }
    for (const action of [...definition.actions, ...definition.elseActions]) {
      if (action.type !== 'connector.set') continue;
      const rows = await db
        .select()
        .from(connectorsTable)
        .where(eq(connectorsTable.key, action.connector))
        .limit(1);
      if (rows.length === 0) return `connector '${action.connector}' does not exist`;
      if (rows[0].access !== 'control') {
        return `connector '${action.connector}' is read-only; rules cannot control it`;
      }
    }
    return null;
  }

  app.get('/api/rules', { preHandler: requireAuth }, async () => {
    const rows = await db.select().from(rulesTable);
    return {
      rules: rows.map((r) => ({
        id: r.id,
        name: r.name,
        enabled: r.enabled === 1,
        dryRun: r.dryRun === 1,
        definition: parseDefinition(r.definition),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
    };
  });

  const ruleFields = z.object({
    name: z.string().min(1).max(120),
    enabled: z.boolean(),
    dryRun: z.boolean(),
    definition: ruleDefinitionSchema,
  });
  // Defaults belong to creation only: an edit must leave omitted fields alone.
  const ruleCreateSchema = ruleFields.extend({
    enabled: z.boolean().default(true),
    dryRun: z.boolean().default(true),
  });

  app.post('/api/rules', { preHandler: requireAdmin }, async (req, reply) => {
    const body = ruleCreateSchema.parse(req.body);
    const targetError = await validateRuleTargets(body.definition);
    if (targetError) return reply.status(400).send({ error: targetError });
    const now = Date.now();
    const [row] = await db
      .insert(rulesTable)
      .values({
        name: body.name,
        enabled: body.enabled ? 1 : 0,
        dryRun: body.dryRun ? 1 : 0,
        definition: JSON.stringify(body.definition),
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return { rule: { id: row.id } };
  });

  app.patch('/api/rules/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const rows = await db.select().from(rulesTable).where(eq(rulesTable.id, id)).limit(1);
    if (rows.length === 0) return reply.status(404).send({ error: 'rule not found' });
    const body = ruleFields.partial().parse(req.body);
    if (body.definition) {
      const targetError = await validateRuleTargets(body.definition);
      if (targetError) return reply.status(400).send({ error: targetError });
    }
    const current = rows[0];
    await db
      .update(rulesTable)
      .set({
        name: body.name ?? current.name,
        enabled: body.enabled === undefined ? current.enabled : body.enabled ? 1 : 0,
        dryRun: body.dryRun === undefined ? current.dryRun : body.dryRun ? 1 : 0,
        definition: body.definition ? JSON.stringify(body.definition) : current.definition,
        updatedAt: Date.now(),
      })
      .where(eq(rulesTable.id, id));
    return { ok: true };
  });

  app.delete('/api/rules/:id', { preHandler: requireAdmin }, async (req) => {
    const id = Number((req.params as { id: string }).id);
    await db.delete(rulesTable).where(eq(rulesTable.id, id));
    return { ok: true };
  });

  app.get('/api/rules/events', { preHandler: requireAuth }, async (req) => {
    const q = z
      .object({
        ruleId: z.coerce.number().int().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse(req.query);
    const base = db.select().from(ruleEvents);
    const rows = q.ruleId
      ? await base.where(eq(ruleEvents.ruleId, q.ruleId)).orderBy(desc(ruleEvents.ts)).limit(q.limit)
      : await base.orderBy(desc(ruleEvents.ts)).limit(q.limit);
    return {
      events: rows.map((r) => ({
        id: r.id,
        ruleId: r.ruleId,
        ts: r.ts,
        kind: r.kind,
        detail: JSON.parse(r.detail) as unknown,
      })),
    };
  });

  // ---------------- crons ----------------
  app.get('/api/crons', { preHandler: requireAuth }, async () => {
    const rows = await db.select().from(connectorsTable);
    const polls = rows
      .filter((r) => r.enabled === 1)
      .map((r) => ({
        name: `poll:${r.key}`,
        expr: `every ${r.intervalS}s`,
        description: `Poll connector ${r.name} (${r.type})`,
        nextRun: null,
      }));
    return {
      jobs: [
        { name: 'rules-tick', expr: 'every 1s', description: 'Rules engine evaluation tick', nextRun: null },
        ...polls,
        ...scheduler.list(),
      ],
    };
  });

  // ---------------- websocket ----------------
  app.get('/api/ws', { websocket: true, preHandler: requireAuth }, (socket) => {
    wsHub.add(socket);
    socket.send(
      JSON.stringify({ type: 'hello', latest: manager.getLatest(), connectors: manager.listHealth() }),
    );
  });
}
