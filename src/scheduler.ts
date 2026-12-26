import { Cron } from 'croner';
import type Database from 'better-sqlite3';
import { config } from './config.js';

export interface JobInfo {
  name: string;
  expr: string;
  description: string;
  nextRun: string | null;
}

interface Job extends JobInfo {
  cron: Cron;
}

const RAW_RETENTION_MS = 14 * 24 * 3600 * 1000;
const HOURLY_RETENTION_MS = 400 * 24 * 3600 * 1000;
const EVENTS_RETENTION_MS = 180 * 24 * 3600 * 1000;

/**
 * System cron jobs: downsampling, retention, session cleanup.
 * Connector polling is interval-based (see ConnectorManager) and the
 * rules engine ticks every second; both are listed by the API too.
 */
export class Scheduler {
  private readonly jobs: Job[] = [];

  constructor(private readonly raw: Database.Database) {}

  start(): void {
    this.add('downsample-hourly', '5 * * * *', 'Aggregate raw samples into hourly stats', () => {
      const now = Date.now();
      const hourStart = Math.floor(now / 3600000) * 3600000;
      // (Re)build the last two completed hours; idempotent via OR REPLACE.
      for (const end of [hourStart, hourStart - 3600000]) {
        const start = end - 3600000;
        if (start < 0) continue;
        this.raw
          .prepare(
            `INSERT OR REPLACE INTO samples_hourly (hour_ts, connector_key, metric, avg, min, max, count)
             SELECT ?, connector_key, metric, AVG(value), MIN(value), MAX(value), COUNT(*)
             FROM samples WHERE ts >= ? AND ts < ? GROUP BY connector_key, metric`,
          )
          .run(start, start, end);
      }
    });

    this.add('retention-daily', '30 3 * * *', 'Delete old raw samples, hourly stats, rule events', () => {
      const now = Date.now();
      this.raw.prepare('DELETE FROM samples WHERE ts < ?').run(now - RAW_RETENTION_MS);
      this.raw.prepare('DELETE FROM samples_hourly WHERE hour_ts < ?').run(now - HOURLY_RETENTION_MS);
      this.raw.prepare('DELETE FROM rule_events WHERE ts < ?').run(now - EVENTS_RETENTION_MS);
    });

    this.add('session-cleanup', '15 * * * *', 'Delete expired login sessions', () => {
      this.raw.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    });
  }

  private add(name: string, expr: string, description: string, fn: () => void): void {
    const cron = new Cron(expr, { timezone: config.tz }, () => {
      try {
        fn();
      } catch (err) {
        console.error(`[scheduler] job ${name} failed:`, err);
      }
    });
    this.jobs.push({ name, expr, description, nextRun: null, cron });
  }

  list(): JobInfo[] {
    return this.jobs.map((j) => ({
      name: j.name,
      expr: j.expr,
      description: j.description,
      nextRun: j.cron.nextRun()?.toISOString() ?? null,
    }));
  }

  stop(): void {
    for (const j of this.jobs) j.cron.stop();
  }
}
