// REQ-76: Type definitions for @vestry/telemetry SDK

export interface TelemetryConfig {
  appId: string;
  userToken?: string;
  endpoint?: string;
  // B3: Auto-flush interval in milliseconds (default 30000 = 30 seconds)
  batchIntervalMs?: number;
  // B3: Maximum events in queue before auto-flush (default 100)
  maxQueueSize?: number;
  // B3: Maximum retries on flush failure (default 3)
  maxRetries?: number;
  // B3: Enable debug logging (default false)
  debug?: boolean;
}

export interface TrackEventOptions {
  type: string;
  properties?: Record<string, unknown>;
}

export interface TradeExecutionData {
  dateTime: string;
  instrument: string;
  side: 'buy' | 'sell';
  amount: number;
}

export interface TelemetryEvent {
  eventType: string;
  timestamp: string;
  properties?: Record<string, unknown>;
}

export interface TelemetryBatch {
  appId: string;
  sessionId: string;
  events: TelemetryEvent[];
}
