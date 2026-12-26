import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['admin', 'viewer'] }).notNull().default('viewer'),
  createdAt: integer('created_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

export const connectors = sqliteTable('connectors', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull().unique(),
  type: text('type').notNull(),
  name: text('name').notNull(),
  config: text('config').notNull().default('{}'),
  intervalS: integer('interval_s').notNull().default(30),
  access: text('access', { enum: ['read', 'control'] }).notNull().default('read'),
  enabled: integer('enabled').notNull().default(1),
  createdAt: integer('created_at').notNull(),
});

export const samples = sqliteTable('samples', {
  ts: integer('ts').notNull(),
  connectorKey: text('connector_key').notNull(),
  metric: text('metric').notNull(),
  value: real('value').notNull(),
});

export const samplesHourly = sqliteTable('samples_hourly', {
  hourTs: integer('hour_ts').notNull(),
  connectorKey: text('connector_key').notNull(),
  metric: text('metric').notNull(),
  avg: real('avg').notNull(),
  min: real('min').notNull(),
  max: real('max').notNull(),
  count: integer('count').notNull(),
});

export const rules = sqliteTable('rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  enabled: integer('enabled').notNull().default(1),
  dryRun: integer('dry_run').notNull().default(1),
  definition: text('definition').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const ruleEvents = sqliteTable('rule_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ruleId: integer('rule_id'),
  ts: integer('ts').notNull(),
  kind: text('kind').notNull(),
  detail: text('detail').notNull().default('{}'),
});

export const kv = sqliteTable('kv', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
