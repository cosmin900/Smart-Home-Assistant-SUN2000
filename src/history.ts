import type Database from 'better-sqlite3';

export interface HistoryPoint {
  ts: number;
  value: number;
  min?: number;
  max?: number;
}

export interface History {
  points: HistoryPoint[];
  /** Width of one bucket; 0 when the points are unaggregated samples. */
  bucketMs: number;
}

/** Raw samples are kept 14 days; older ranges come from the hourly table. */
const RAW_RANGE_MS = 13 * 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;

export function queryHistory(
  raw: Database.Database,
  connectorKey: string,
  metric: string,
  from: number,
  to: number,
  resolution: 'raw' | 'hour' | 'auto',
  points: number,
): History {
  if (resolution === 'raw') {
    const rows = raw
      .prepare(
        'SELECT ts, value FROM samples WHERE connector_key = ? AND metric = ? AND ts >= ? AND ts <= ? ORDER BY ts LIMIT 20000',
      )
      .all(connectorKey, metric, from, to) as HistoryPoint[];
    return { points: rows, bucketMs: 0 };
  }
  if (resolution === 'hour') {
    const rows = raw
      .prepare(
        'SELECT hour_ts AS ts, avg AS value, min, max FROM samples_hourly WHERE connector_key = ? AND metric = ? AND hour_ts >= ? AND hour_ts <= ? ORDER BY hour_ts',
      )
      .all(connectorKey, metric, from, to) as HistoryPoint[];
    return { points: rows, bucketMs: HOUR_MS };
  }

  const useHourly = to - from > RAW_RANGE_MS;
  const step = Math.ceil(Math.max(1000, (to - from) / points) / 1000) * 1000;
  const bucketMs = useHourly ? Math.max(HOUR_MS, Math.ceil(step / HOUR_MS) * HOUR_MS) : step;

  // Hours already aggregated come from samples_hourly, the newest ones from raw.
  let rawFrom = from;
  if (useHourly) {
    const last = raw
      .prepare('SELECT MAX(hour_ts) AS ts FROM samples_hourly WHERE connector_key = ? AND metric = ?')
      .get(connectorKey, metric) as { ts: number | null };
    if (last.ts !== null) rawFrom = Math.max(from, last.ts + HOUR_MS);
  }
  const rows = raw
    .prepare(
      `SELECT CAST(ts / @bucket AS INTEGER) * @bucket AS ts,
              SUM(total) / SUM(n) AS value, MIN(lo) AS min, MAX(hi) AS max
       FROM (
         SELECT hour_ts AS ts, avg * count AS total, count AS n, min AS lo, max AS hi
         FROM samples_hourly
         WHERE @hourly = 1 AND connector_key = @key AND metric = @metric
           AND hour_ts >= @from AND hour_ts <= @to
         UNION ALL
         SELECT ts, value, 1, value, value FROM samples
         WHERE connector_key = @key AND metric = @metric AND ts >= @rawFrom AND ts <= @to
       )
       GROUP BY 1 ORDER BY 1`,
    )
    .all({
      bucket: bucketMs,
      hourly: useHourly ? 1 : 0,
      key: connectorKey,
      metric,
      from,
      rawFrom,
      to,
    }) as HistoryPoint[];
  return { points: rows, bucketMs };
}
