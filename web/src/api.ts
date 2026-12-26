export interface User {
  id: number;
  username: string;
  role: 'admin' | 'viewer';
}

export interface ConnectorHealth {
  status: 'pending' | 'ok' | 'error' | 'disabled';
  lastOkAt: number | null;
  lastError: string | null;
  consecutiveErrors: number;
  info: Record<string, string>;
}

export interface Connector {
  id: number;
  key: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  intervalS: number;
  access: 'read' | 'control';
  enabled: boolean;
  health: ConnectorHealth | null;
  outputs: ConnectorOutput[];
}

export interface ConnectorOutput {
  id: string;
  label: string;
  kind: 'boolean' | 'number';
  stateMetric?: string;
  min?: number;
  max?: number;
  unit?: string;
}

export type RuleAction =
  | { type: 'log'; message?: string }
  | { type: 'webhook'; url: string; method: 'GET' | 'POST' }
  | { type: 'connector.set'; connector: string; output: string; value: boolean | number | string };

export type MetricCondition = {
  kind: 'metric';
  metric: string;
  op: string;
  value: number;
  valueMetric?: string;
  hysteresis?: number;
};
export type TimeCondition = { kind: 'time_window'; from: string; to: string; days: number[] };
export type LeafCondition = MetricCondition | TimeCondition;
export type Condition = LeafCondition | { kind: 'group'; match: 'all' | 'any'; items: LeafCondition[] };

export interface RuleDefinition {
  trigger:
    | { kind: 'threshold'; metric: string; op: string; value: number; hysteresis: number; forS: number }
    | { kind: 'state'; metric: string; equals: number; forS: number }
    | { kind: 'logic'; match: 'all' | 'any'; items: Condition[]; forS: number }
    | { kind: 'cron'; expr: string };
  conditions: Condition[];
  actions: RuleAction[];
  elseActions: RuleAction[];
  offForS: number;
  releaseOnStale: boolean;
  cooldownS: number;
  maxPerDay: number;
  requireFreshS: number;
}

export interface HistoryPoint {
  ts: number;
  value: number;
  min?: number;
  max?: number;
}
export interface History {
  points: HistoryPoint[];
  bucketMs: number;
}

export interface Rule {
  id: number;
  name: string;
  enabled: boolean;
  dryRun: boolean;
  definition: RuleDefinition | null;
  createdAt: number;
  updatedAt: number;
}

export interface RuleEvent {
  id: number;
  ruleId: number | null;
  ts: number;
  kind: string;
  detail: Record<string, unknown>;
}

export interface StatusResponse {
  now: number;
  startedAt: number;
  uptimeS: number;
  wsClients: number;
  connectors: Record<string, ConnectorHealth>;
  latest: Record<string, { value: number; ts: number }>;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { ...(init?.body ? { 'content-type': 'application/json' } : {}), ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      message = body.error ?? body.message ?? message;
    } catch {
      // keep default
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export const api = {
  authState: () => request<{ setupNeeded: boolean; user: User | null }>('/api/auth/state'),
  setup: (username: string, password: string) =>
    request<{ user: User }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  login: (username: string, password: string) =>
    request<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request('/api/auth/logout', { method: 'POST', body: '{}' }),
  status: () => request<StatusResponse>('/api/status'),
  connectors: () => request<{ connectors: Connector[]; types: string[] }>('/api/connectors'),
  createConnector: (body: unknown) =>
    request('/api/connectors', { method: 'POST', body: JSON.stringify(body) }),
  updateConnector: (key: string, body: unknown) =>
    request(`/api/connectors/${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteConnector: (key: string) =>
    request(`/api/connectors/${encodeURIComponent(key)}`, { method: 'DELETE' }),
  pollConnector: (key: string) =>
    request(`/api/connectors/${encodeURIComponent(key)}/poll`, { method: 'POST', body: '{}' }),
  actConnector: (key: string, output: string, value: boolean | number | string) =>
    request(`/api/connectors/${encodeURIComponent(key)}/act`, {
      method: 'POST',
      body: JSON.stringify({ output, value }),
    }),
  history: (metric: string, from: number, to: number, points = 400) =>
    request<History>(
      `/api/samples/history?metric=${encodeURIComponent(metric)}&from=${from}&to=${to}&resolution=auto&points=${points}`,
    ),
  metrics: () => request<{ metrics: string[] }>('/api/samples/metrics'),
  nameSensor: (key: string, sensor: string, name: string) =>
    request<{ ok: true; sensor: string }>(`/api/connectors/${encodeURIComponent(key)}/sensor-name`, {
      method: 'POST',
      body: JSON.stringify({ sensor, name }),
    }),
  rules: () => request<{ rules: Rule[] }>('/api/rules'),
  createRule: (body: unknown) => request('/api/rules', { method: 'POST', body: JSON.stringify(body) }),
  updateRule: (id: number, body: unknown) =>
    request(`/api/rules/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteRule: (id: number) => request(`/api/rules/${id}`, { method: 'DELETE' }),
  ruleEvents: (limit = 100, ruleId?: number) =>
    request<{ events: RuleEvent[] }>(
      `/api/rules/events?limit=${limit}${ruleId ? `&ruleId=${ruleId}` : ''}`,
    ),
  crons: () =>
    request<{ jobs: { name: string; expr: string; description: string; nextRun: string | null }[] }>(
      '/api/crons',
    ),
  users: () => request<{ users: User[] }>('/api/users'),
  createUser: (body: unknown) => request('/api/users', { method: 'POST', body: JSON.stringify(body) }),
  deleteUser: (id: number) => request(`/api/users/${id}`, { method: 'DELETE' }),
};

/** Live updates over the hub WebSocket. Returns an unsubscribe function. */
export function subscribeLive(onMessage: (msg: Record<string, unknown>) => void): () => void {
  let socket: WebSocket | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(`${proto}//${window.location.host}/api/ws`);
    socket.onmessage = (ev) => {
      try {
        onMessage(JSON.parse(String(ev.data)) as Record<string, unknown>);
      } catch {
        // ignore malformed frames
      }
    };
    socket.onclose = () => {
      if (!closed) retry = setTimeout(connect, 3000);
    };
  };
  connect();
  return () => {
    closed = true;
    if (retry) clearTimeout(retry);
    socket?.close();
  };
}

export function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ro-RO', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function fmtDateTime(ts: number): string {
  return new Date(ts).toLocaleString('ro-RO', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
