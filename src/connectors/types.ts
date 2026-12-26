export interface SamplePoint {
  metric: string;
  value: number;
}

export interface PollResult {
  samples: SamplePoint[];
  /** Non-numeric facts (model, serial, status label) shown in the UI. */
  info?: Record<string, string>;
}

export type ConnectorStatus = 'pending' | 'ok' | 'error' | 'disabled';

export interface ConnectorHealth {
  status: ConnectorStatus;
  lastOkAt: number | null;
  lastError: string | null;
  consecutiveErrors: number;
  info: Record<string, string>;
}

export interface ConnectorRecord {
  id: number;
  key: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  intervalS: number;
  access: 'read' | 'control';
  enabled: boolean;
}

export interface Connector {
  readonly key: string;
  readonly type: string;
  start(): Promise<void>;
  poll(): Promise<PollResult>;
  /** Only for connectors whose record has access = 'control'. */
  act?(output: string, value: unknown): Promise<void>;
  stop(): Promise<void>;
  /**
   * Optional: return config changes the manager should persist
   * (e.g. a pairing key learned at runtime). Called after each poll.
   */
  takeConfigUpdates?(): Record<string, unknown> | null;
}

export type ConnectorFactory = (record: ConnectorRecord) => Connector;

/** Canonical metric id used by rules, samples API and the WebUI. */
export function metricId(connectorKey: string, metric: string): string {
  return `${connectorKey}.${metric}`;
}
