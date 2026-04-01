// REQ-76/REQ-77/REQ-78/REQ-79/REQ-80: Vestry Telemetry SDK
// Lightweight client library for tracking session events and trade executions
// Zero runtime dependencies -- uses native fetch and crypto APIs
//
// Data flow trace:
// VestryTelemetry.init({ appId, endpoint })
//   -> creates instance with event queue and session ID
//   -> starts auto-flush interval timer (B3: batchIntervalMs, default 30s)
//   -> registers page unload handlers for sendBeacon
// instance.trackEvent({ type, properties })
//   -> pushes event to queue (no network call)
//   -> if queue reaches maxQueueSize, triggers auto-flush (B3)
// instance.trackExecution({ dateTime, instrument, side, amount })
//   -> pushes execution.report event to queue
//   -> if queue reaches maxQueueSize, triggers auto-flush (B3)
// instance.flush()
//   -> sends queued events via POST to endpoint
//   -> on success: clears queue
//   -> on failure: re-queues events for next cycle (B3: offline queuing)
//   -> retries with exponential backoff: 1s, 2s, 4s... (B3: max 3 retries)
// instance.destroy()
//   -> flushes remaining events (via sendBeacon if available)
//   -> clears auto-flush timer
//   -> removes page unload handlers
// Observable effect: events sent to POST /api/telemetry/events

import type { TelemetryConfig, TrackEventOptions, TradeExecutionData, TelemetryEvent } from './types.js';

// REQ-80: Default endpoint for Vestry marketplace
const DEFAULT_ENDPOINT = '/api/telemetry/events';
const DEFAULT_BATCH_INTERVAL_MS = 30000; // B3: 30 seconds
const DEFAULT_MAX_QUEUE_SIZE = 100;      // B3: auto-flush at 100 events
const DEFAULT_MAX_RETRIES = 3;           // B3: max retry attempts

// REQ-77: Generate a unique session ID
function generateSessionId(): string {
  // Use crypto.randomUUID if available (modern browsers + Node 19+)
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback: timestamp + random
  return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
}

export class VestryTelemetry {
  private appId: string;
  private userToken?: string;
  private endpoint: string;
  private sessionId: string;
  private queue: TelemetryEvent[] = [];
  private destroyed = false;
  // B3: Auto-flush timer
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  // B3: Config values
  private maxQueueSize: number;
  private maxRetries: number;
  private debug: boolean;
  // B3: Flush in progress flag (prevents concurrent flushes)
  private flushing = false;
  // B3: Page unload handler references for cleanup
  private handleBeforeUnload: (() => void) | null = null;
  private handleVisibilityChange: (() => void) | null = null;

  private constructor(config: TelemetryConfig) {
    this.appId = config.appId;
    this.userToken = config.userToken;
    this.endpoint = config.endpoint || DEFAULT_ENDPOINT;
    this.sessionId = generateSessionId();
    this.maxQueueSize = config.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
    this.maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.debug = config.debug ?? false;

    // B3: Start auto-flush timer
    const batchIntervalMs = config.batchIntervalMs ?? DEFAULT_BATCH_INTERVAL_MS;
    this.startAutoFlush(batchIntervalMs);

    // B3: Register page unload handlers for sendBeacon
    this.registerUnloadHandlers();
  }

  // REQ-77: Static factory method -- requires appId
  static init(config: TelemetryConfig): VestryTelemetry {
    if (!config || !config.appId) {
      throw new Error('VestryTelemetry.init() requires appId');
    }
    return new VestryTelemetry(config);
  }

  // B3: Start timer-based auto-flush
  private startAutoFlush(intervalMs: number): void {
    try {
      this.flushTimer = setInterval(() => {
        this.flush().catch(() => {
          // REQ-E10: Silent operation -- never throw from auto-flush
        });
      }, intervalMs);
      // Don't prevent process exit in Node.js
      if (this.flushTimer && typeof this.flushTimer === 'object' && 'unref' in this.flushTimer) {
        (this.flushTimer as any).unref();
      }
    } catch {
      // REQ-E10: Silent -- setInterval may not exist in all environments
    }
  }

  // B3: Register beforeunload and visibilitychange handlers for sendBeacon
  private registerUnloadHandlers(): void {
    try {
      if (typeof window === 'undefined' && typeof document === 'undefined') return;

      this.handleBeforeUnload = () => {
        this.sendBeaconFlush();
      };

      this.handleVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          this.sendBeaconFlush();
        }
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', this.handleBeforeUnload);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.handleVisibilityChange);
      }
    } catch {
      // REQ-E10: Silent -- event APIs may not exist
    }
  }

  // B3: Unregister page unload handlers
  private unregisterUnloadHandlers(): void {
    try {
      if (this.handleBeforeUnload && typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', this.handleBeforeUnload);
      }
      if (this.handleVisibilityChange && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', this.handleVisibilityChange);
      }
    } catch {
      // REQ-E10: Silent
    }
    this.handleBeforeUnload = null;
    this.handleVisibilityChange = null;
  }

  // B3: Send remaining events via sendBeacon (for page unload)
  private sendBeaconFlush(): void {
    if (this.queue.length === 0) return;

    const events = [...this.queue];
    this.queue = [];

    const body = JSON.stringify({
      appId: this.appId,
      sessionId: this.sessionId,
      events,
    });

    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon(this.endpoint, body);
      }
    } catch {
      // REQ-E10: Silent -- put events back if beacon fails
      this.queue.push(...events);
    }
  }

  // B3: Log debug messages (only if debug mode enabled)
  private log(msg: string): void {
    if (this.debug && typeof console !== 'undefined') {
      console.debug(`[VestryTelemetry] ${msg}`);
    }
  }

  // REQ-78: Track a universal event (session.start, session.end, feature.use, error.occurred)
  trackEvent(options: TrackEventOptions): void {
    if (this.destroyed) return;

    const event: TelemetryEvent = {
      eventType: options.type,
      timestamp: new Date().toISOString(),
    };

    if (options.properties) {
      event.properties = options.properties;
    }

    this.queue.push(event);

    // B3: Size-based auto-flush when queue reaches maxQueueSize
    if (this.queue.length >= this.maxQueueSize) {
      this.flush().catch(() => {
        // REQ-E10: Silent operation
      });
    }
  }

  // REQ-79: Track a trade execution event
  trackExecution(data: TradeExecutionData): void {
    if (this.destroyed) return;

    const event: TelemetryEvent = {
      eventType: 'execution.report',
      timestamp: new Date().toISOString(),
      properties: {
        dateTime: data.dateTime,
        instrument: data.instrument,
        side: data.side,
        amount: data.amount,
      },
    };

    this.queue.push(event);

    // B3: Size-based auto-flush when queue reaches maxQueueSize
    if (this.queue.length >= this.maxQueueSize) {
      this.flush().catch(() => {
        // REQ-E10: Silent operation
      });
    }
  }

  // REQ-80: Flush queued events to the server
  // B3: With exponential backoff retry and offline queuing
  async flush(): Promise<void> {
    if (this.queue.length === 0) return;
    if (this.flushing) return; // Prevent concurrent flushes

    this.flushing = true;

    const events = [...this.queue];
    this.queue = [];

    const body = JSON.stringify({
      appId: this.appId,
      sessionId: this.sessionId,
      events,
    });

    let success = false;

    try {
      // REQ-E10: Silent operation -- never throw on network errors
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.userToken ? { Authorization: `Bearer ${this.userToken}` } : {}),
        },
        body,
      });

      if (response.ok || response.status < 500) {
        // Success or client error (don't retry client errors)
        success = true;
        this.log(`Flush succeeded: ${events.length} events`);
      } else {
        // B3: Server error (5xx) -- retry with exponential backoff
        for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
          const delay = Math.pow(2, attempt - 1) * 1000; // 1s, 2s, 4s
          this.log(`Server error (attempt ${attempt}), retrying in ${delay}ms`);
          await new Promise(resolve => setTimeout(resolve, delay));

          try {
            const retryResponse = await fetch(this.endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(this.userToken ? { Authorization: `Bearer ${this.userToken}` } : {}),
              },
              body,
            });

            if (retryResponse.ok || retryResponse.status < 500) {
              success = true;
              this.log(`Retry succeeded on attempt ${attempt}`);
              break;
            }
          } catch {
            // Network error during retry -- stop retrying
            break;
          }
        }
      }
    } catch {
      // REQ-E10: Network error on initial attempt -- re-queue for next auto-flush cycle
      // Do NOT retry inline on network errors (network is likely down)
      this.log(`Network error, re-queuing ${events.length} events for next flush`);
    }

    // B3: Offline queuing -- if flush failed, re-queue events for next flush cycle
    if (!success) {
      this.log(`Flush unsuccessful, re-queuing ${events.length} events`);
      this.queue.unshift(...events);
    }

    this.flushing = false;
  }

  // REQ-80: Destroy the SDK instance and flush remaining events
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    // B3: Stop auto-flush timer
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    // B3: Unregister page unload handlers
    this.unregisterUnloadHandlers();

    if (this.queue.length === 0) return;

    const events = [...this.queue];
    this.queue = [];

    const body = JSON.stringify({
      appId: this.appId,
      sessionId: this.sessionId,
      events,
    });

    // REQ-80: Try sendBeacon for page unload, fall back to fetch
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        navigator.sendBeacon(this.endpoint, body);
        return;
      } catch {
        // Fall through to fetch
      }
    }

    // Fallback: fire-and-forget fetch
    try {
      fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      }).catch(() => {
        // REQ-E10: Silent operation
      });
    } catch {
      // REQ-E10: Silent operation
    }
  }
}

export type { TelemetryConfig, TrackEventOptions, TradeExecutionData, TelemetryEvent };
