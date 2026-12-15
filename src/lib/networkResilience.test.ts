import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyNetworkQuality,
  getAdaptiveTimeoutMs,
  getAdaptivePollingIntervalMs,
  shouldRetryRequest,
  computeBackoffDelayMs,
  SwrMemoryCache,
} from './networkResilience';

test('classifyNetworkQuality identifies offline, very-slow (2G/saveData), slow (3G), and good connections', () => {
  assert.equal(classifyNetworkQuality({ onLine: false, effectiveType: '4g' }), 'offline');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: 'slow-2g' }), 'very-slow');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: '2g' }), 'very-slow');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: '4g', saveData: true }), 'very-slow');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: '4g', downlink: 0.25 }), 'very-slow');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: '4g', rtt: 1500 }), 'very-slow');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: '3g' }), 'slow');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: '4g', rtt: 600 }), 'slow');
  assert.equal(classifyNetworkQuality({ onLine: true, effectiveType: '4g', downlink: 8, rtt: 80 }), 'good');
});

test('getAdaptiveTimeoutMs scales up gracefully for slow and very-slow connections', () => {
  assert.equal(getAdaptiveTimeoutMs(10000, 'good'), 10000);
  assert.equal(getAdaptiveTimeoutMs(10000, 'slow'), 20000);
  assert.equal(getAdaptiveTimeoutMs(10000, 'very-slow'), 30000);
  assert.equal(getAdaptiveTimeoutMs(20000, 'very-slow'), 45000);
});

test('getAdaptivePollingIntervalMs backs off background polling on slow and very-slow networks', () => {
  assert.equal(getAdaptivePollingIntervalMs(30000, 'good'), 30000);
  assert.equal(getAdaptivePollingIntervalMs(30000, 'slow'), 67500);
  assert.equal(getAdaptivePollingIntervalMs(30000, 'very-slow'), 120000);
});

test('shouldRetryRequest retries only idempotent GET/HEAD on transient errors and never mutating POSTs', () => {
  assert.equal(
    shouldRetryRequest({ method: 'GET', attempt: 0, maxRetries: 2, isNetworkError: true }),
    true
  );
  assert.equal(
    shouldRetryRequest({ method: 'GET', attempt: 1, maxRetries: 2, status: 503 }),
    true
  );
  assert.equal(
    shouldRetryRequest({ method: 'GET', attempt: 2, maxRetries: 2, status: 503 }),
    false
  );
  assert.equal(
    shouldRetryRequest({ method: 'GET', attempt: 0, maxRetries: 2, status: 401 }),
    false
  );
  assert.equal(
    shouldRetryRequest({ method: 'POST', attempt: 0, maxRetries: 2, isNetworkError: true }),
    false
  );
  assert.equal(
    shouldRetryRequest({ method: 'GET', attempt: 0, maxRetries: 2, isTimeoutError: true, isUserAborted: true }),
    false
  );
});

test('computeBackoffDelayMs increases exponentially within bounds', () => {
  assert.equal(computeBackoffDelayMs(0, 500, 5000, 0), 500);
  assert.equal(computeBackoffDelayMs(1, 500, 5000, 0), 1000);
  assert.equal(computeBackoffDelayMs(2, 500, 5000, 0), 2000);
  assert.equal(computeBackoffDelayMs(5, 500, 5000, 1), 5000);
});

test('SwrMemoryCache handles fresh, stale, expiry, prefix invalidation, and in-flight deduplication', async () => {
  const cache = new SwrMemoryCache(3);
  const t0 = 1000;
  cache.set('/api/admin/users', { count: 10 }, 5000, 15000, t0);

  assert.deepEqual(cache.get('/api/admin/users', t0 + 1000), { value: { count: 10 }, state: 'fresh' });
  assert.deepEqual(cache.get('/api/admin/users', t0 + 8000), { value: { count: 10 }, state: 'stale' });
  assert.equal(cache.get('/api/admin/users', t0 + 20000), null);

  cache.set('/api/admin/users', { a: 1 }, 5000, 10000, t0);
  cache.set('/api/admin/devices', { b: 2 }, 5000, 10000, t0);
  cache.invalidatePrefix('/api/admin/');
  assert.equal(cache.size(), 0);

  let executions = 0;
  const factory = async () => {
    executions += 1;
    await new Promise((r) => setTimeout(r, 15));
    return 'ok';
  };
  const [r1, r2] = await Promise.all([
    cache.dedupe('req-1', factory),
    cache.dedupe('req-1', factory),
  ]);
  assert.equal(r1, 'ok');
  assert.equal(r2, 'ok');
  assert.equal(executions, 1);
});
