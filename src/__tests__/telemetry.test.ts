import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Vestry Telemetry SDK Tests -- Phase 1B
 *
 * Pure unit tests for the @vestry/telemetry npm package.
 * No database, no real network calls. Uses fetch mocking.
 *
 * Tests the public API surface:
 * - VestryTelemetry.init()
 * - trackEvent()
 * - trackExecution()
 * - flush()
 * - destroy()
 * - Event batching
 * - Event format matching server contract
 */

// Mock fetch globally
const mockFetch = vi.fn();
global.fetch = mockFetch;

// Also mock navigator.sendBeacon for page unload
Object.defineProperty(global, 'navigator', {
  value: { sendBeacon: vi.fn(() => true) },
  writable: true,
});

describe('VestryTelemetry SDK', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockFetch.mockResolvedValue({
      ok: true,
      status: 202,
      json: () => Promise.resolve({ data: { accepted: 1, rejected: 0 } }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // =====================================================================
  // Package Structure and Exports
  // =====================================================================

  /**
   * REQ-76: VestryTelemetry class must be exported from the package
   *
   * Anti-fake property: The import must resolve to a class/constructor
   * with a static init method. A package with only a .gitkeep would fail.
   */
  it('REQ-76: should export VestryTelemetry class with static init method', async () => {
    const mod = await import('../../src/index.js');
    const VestryTelemetry = mod.VestryTelemetry || mod.default;
    expect(VestryTelemetry).toBeDefined();
    expect(typeof VestryTelemetry.init).toBe('function');
  });

  // =====================================================================
  // Initialization
  // =====================================================================

  /**
   * REQ-77: init() requires appId
   *
   * Anti-fake property: Calling init() without appId must throw an error.
   * An implementation that accepts any config would not throw.
   */
  it('REQ-77: should throw when init() called without appId', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');

    expect(() => {
      VestryTelemetry.init({} as any);
    }).toThrow();
  });

  /**
   * REQ-77: init() succeeds with valid appId
   *
   * Anti-fake property: Must return a VestryTelemetry instance (not null/undefined).
   */
  it('REQ-77: should return instance when init() called with valid appId', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');

    const instance = VestryTelemetry.init({
      appId: 'test-app-id-123',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    expect(instance).toBeDefined();
    expect(typeof instance.trackEvent).toBe('function');
    expect(typeof instance.trackExecution).toBe('function');
    expect(typeof instance.flush).toBe('function');
    expect(typeof instance.destroy).toBe('function');

    instance.destroy();
  });

  /**
   * REQ-77: init() accepts optional userToken and endpoint
   *
   * Anti-fake property: Must not throw when optional params are provided.
   */
  it('REQ-77: should accept optional userToken and endpoint config', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');

    const instance = VestryTelemetry.init({
      appId: 'test-app-id',
      userToken: 'some-jwt-token',
      endpoint: 'https://custom.endpoint.com/api/telemetry/events',
    });

    expect(instance).toBeDefined();
    instance.destroy();
  });

  // =====================================================================
  // Universal Events (REQ-78)
  // =====================================================================

  /**
   * REQ-78: trackEvent queues session.start event
   *
   * Anti-fake property: After tracking an event and flushing, the fetch
   * mock must have been called with a body containing the event type
   * 'session.start'. If trackEvent is a no-op, fetch would not be called.
   */
  it('REQ-78: should queue and send session.start event on flush', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });
    await instance.flush();

    expect(mockFetch).toHaveBeenCalled();
    const callArgs = mockFetch.mock.calls[0];
    const body = JSON.parse(callArgs[1].body);
    expect(body.appId).toBe('test-app');
    const eventTypes = body.events.map((e: any) => e.eventType);
    expect(eventTypes).toContain('session.start');

    instance.destroy();
  });

  /**
   * REQ-78: trackEvent queues feature.use event with properties
   *
   * Anti-fake property: The sent event must include featureName in properties.
   */
  it('REQ-78: should include properties in feature.use event', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'feature.use', properties: { featureName: 'chart-view' } });
    await instance.flush();

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    const featureEvent = body.events.find((e: any) => e.eventType === 'feature.use');
    expect(featureEvent).toBeDefined();
    expect(featureEvent.properties.featureName).toBe('chart-view');

    instance.destroy();
  });

  /**
   * REQ-78: all four universal event types accepted
   *
   * Anti-fake property: Each type must be queued and sent. An implementation
   * that only handles one type would miss the others.
   */
  it('REQ-78: should accept all four universal event types', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });
    instance.trackEvent({ type: 'session.end' });
    instance.trackEvent({ type: 'feature.use', properties: { featureName: 'x' } });
    instance.trackEvent({ type: 'error.occurred', properties: { message: 'test error' } });
    await instance.flush();

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    const types = body.events.map((e: any) => e.eventType);
    expect(types).toContain('session.start');
    expect(types).toContain('session.end');
    expect(types).toContain('feature.use');
    expect(types).toContain('error.occurred');

    instance.destroy();
  });

  // =====================================================================
  // Trade Execution Events (REQ-79)
  // =====================================================================

  /**
   * REQ-79: trackExecution queues execution.report event
   *
   * Anti-fake property: The event must have eventType 'execution.report'
   * and properties containing dateTime, instrument, side, amount.
   */
  it('REQ-79: should queue execution.report with required fields', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    const now = new Date().toISOString();
    instance.trackExecution({
      dateTime: now,
      instrument: 'EUR/USD',
      side: 'buy',
      amount: 10000,
    });
    await instance.flush();

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    const execEvent = body.events.find((e: any) => e.eventType === 'execution.report');
    expect(execEvent).toBeDefined();
    expect(execEvent.properties.dateTime).toBe(now);
    expect(execEvent.properties.instrument).toBe('EUR/USD');
    expect(execEvent.properties.side).toBe('buy');
    expect(execEvent.properties.amount).toBe(10000);

    instance.destroy();
  });

  /**
   * REQ-79: events have timestamp field
   *
   * Anti-fake property: Each event in the batch must have a timestamp
   * field that is a valid ISO 8601 string.
   */
  it('REQ-79: should include ISO 8601 timestamp on every event', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });
    await instance.flush();

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    for (const event of body.events) {
      expect(typeof event.timestamp).toBe('string');
      // Must parse as valid date
      expect(new Date(event.timestamp).toISOString()).toBe(event.timestamp);
    }

    instance.destroy();
  });

  // =====================================================================
  // Batching (REQ-80)
  // =====================================================================

  /**
   * REQ-80: events are NOT sent immediately -- they are queued
   *
   * Anti-fake property: After trackEvent, fetch should NOT have been called.
   * Only after flush() should it be called. An implementation that sends
   * immediately would call fetch before flush.
   */
  it('REQ-80: should not send events immediately (queue first)', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });

    // fetch should NOT have been called yet
    expect(mockFetch).not.toHaveBeenCalled();

    await instance.flush();

    // NOW it should have been called
    expect(mockFetch).toHaveBeenCalledTimes(1);

    instance.destroy();
  });

  /**
   * REQ-80: flush() clears the queue
   *
   * Anti-fake property: After flush, a second flush should not send
   * any events (fetch not called again). If the queue is not cleared,
   * events would be sent twice.
   */
  it('REQ-80: should clear queue after flush', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });
    await instance.flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second flush with no new events
    await instance.flush();
    // Should not have called fetch again (no events to send)
    expect(mockFetch).toHaveBeenCalledTimes(1);

    instance.destroy();
  });

  /**
   * REQ-80: destroy() flushes remaining events
   *
   * Anti-fake property: Events queued before destroy must be sent.
   * A destroy that discards the queue would lose events.
   */
  it('REQ-80: should flush remaining events on destroy', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });
    instance.trackEvent({ type: 'session.end' });
    instance.destroy();

    // destroy should have triggered a flush (either via fetch or sendBeacon)
    const wasFlushed = mockFetch.mock.calls.length > 0 ||
      (navigator.sendBeacon as any).mock?.calls?.length > 0;
    expect(wasFlushed).toBe(true);
  });

  // =====================================================================
  // SDK Request Format (Contract with server)
  // =====================================================================

  /**
   * CONTRACT: SDK request body matches server ingestion contract
   *
   * Anti-fake property: The SDK must send { appId, sessionId, events: [...] }
   * matching the exact structure the server expects. A mismatched field name
   * (e.g., app_id vs appId) would cause server-side validation failure.
   */
  it('CONTRACT: request body matches POST /api/telemetry/events expected format', async () => {
    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'contract-test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });
    instance.trackExecution({
      dateTime: '2026-03-31T12:00:00Z',
      instrument: 'EUR/USD',
      side: 'sell',
      amount: 5000,
    });
    await instance.flush();

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe('https://test.vestry.io/api/telemetry/events');
    expect(options.method).toBe('POST');
    expect(options.headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(options.body);
    // Required top-level fields
    expect(body.appId).toBe('contract-test-app');
    expect(typeof body.sessionId).toBe('string');
    expect(body.sessionId.length).toBeGreaterThan(0);
    expect(body.events).toBeInstanceOf(Array);
    expect(body.events.length).toBeGreaterThanOrEqual(2);

    // Each event must have eventType and timestamp
    for (const event of body.events) {
      expect(typeof event.eventType).toBe('string');
      expect(typeof event.timestamp).toBe('string');
    }

    instance.destroy();
  });

  // =====================================================================
  // Silent Operation (REQ-E10)
  // =====================================================================

  /**
   * REQ-E10: SDK should not throw when endpoint is unreachable
   *
   * Anti-fake property: When fetch rejects, trackEvent and flush must
   * not throw errors that could crash the host app. Silent operation
   * is a core requirement.
   */
  it('REQ-E10: should not throw when flush fails due to network error', async () => {
    mockFetch.mockRejectedValueOnce(new Error('Network error'));

    const { VestryTelemetry } = await import('../../src/index.js');
    const instance = VestryTelemetry.init({
      appId: 'test-app',
      endpoint: 'https://test.vestry.io/api/telemetry/events',
    });

    instance.trackEvent({ type: 'session.start' });

    // flush should not throw even when network fails
    await expect(instance.flush()).resolves.not.toThrow();

    instance.destroy();
  });
});
