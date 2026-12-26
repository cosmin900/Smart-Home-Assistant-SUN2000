import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

/** Minimal JSON-over-HTTP(S) helper with TLS verification control (LAN devices with self-signed certs). */
export function httpJson<T>(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: unknown; timeoutMs?: number; rejectUnauthorized?: boolean } = {},
): Promise<T> {
  return new Promise((resolvePromise, rejectPromise) => {
    const u = new URL(url);
    const isHttps = u.protocol === 'https:';
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = (isHttps ? httpsRequest : httpRequest)(
      {
        hostname: u.hostname,
        port: u.port ? Number(u.port) : isHttps ? 443 : 80,
        path: u.pathname + u.search,
        method: opts.method ?? 'GET',
        headers: {
          'content-type': 'application/json',
          ...(body ? { 'content-length': Buffer.byteLength(body) } : {}),
          ...(opts.headers ?? {}),
        },
        rejectUnauthorized: opts.rejectUnauthorized ?? true,
        timeout: opts.timeoutMs ?? 8000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            rejectPromise(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
            return;
          }
          try {
            resolvePromise(JSON.parse(text) as T);
          } catch {
            rejectPromise(new Error(`invalid JSON from ${url}`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`request timeout: ${url}`)));
    req.on('error', rejectPromise);
    if (body) req.write(body);
    req.end();
  });
}
