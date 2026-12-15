/**
 * Adaptive Network Resilience Layer
 * My Money Manager by HackifyPro
 *
 * Optimizes timeouts, retries, request deduplication, stale-while-revalidate caching,
 * and background polling cadence for slow/intermittent networks (2G, slow-2G, weak 3G, Save-Data).
 */

export type NetworkQuality = 'offline' | 'very-slow' | 'slow' | 'good';

export interface NetworkConnectionSnapshot {
  onLine: boolean;
  effectiveType?: string | null;
  saveData?: boolean;
  downlink?: number | null;
  rtt?: number | null;
}

export interface NetworkStatus extends NetworkConnectionSnapshot {
  quality: NetworkQuality;
  isLowBandwidth: boolean;
}

/**
 * Pure classifier for network quality from navigator + Network Information API hints.
 */
export function classifyNetworkQuality(snapshot: NetworkConnectionSnapshot): NetworkQuality {
  if (!snapshot.onLine) return 'offline';

  const eff = (snapshot.effectiveType || '').toLowerCase().trim();
  const saveData = Boolean(snapshot.saveData);
  const downlink = typeof snapshot.downlink === 'number' && Number.isFinite(snapshot.downlink) ? snapshot.downlink : null;
  const rtt = typeof snapshot.rtt === 'number' && Number.isFinite(snapshot.rtt) ? snapshot.rtt : null;

  if (
    saveData ||
    eff === 'slow-2g' ||
    eff === '2g' ||
    (downlink !== null && downlink > 0 && downlink <= 0.4) ||
    (rtt !== null && rtt >= 1200)
  ) {
    return 'very-slow';
  }

  if (
    eff === '3g' ||
    (downlink !== null && downlink > 0 && downlink <= 1.5) ||
    (rtt !== null && rtt >= 450)
  ) {
    return 'slow';
  }

  return 'good';
}

/**
 * Read current browser network status safely (works in SSR / Node / Safari / Firefox / Chrome).
 */
export function getNetworkStatus(): NetworkStatus {
  if (typeof navigator === 'undefined') {
    return {
      onLine: true,
      effectiveType: '4g',
      saveData: false,
      downlink: null,
      rtt: null,
      quality: 'good',
      isLowBandwidth: false,
    };
  }

  const conn: any =
    (navigator as any).connection ||
    (navigator as any).mozConnection ||
    (navigator as any).webkitConnection ||
    null;

  const snapshot: NetworkConnectionSnapshot = {
    onLine: navigator.onLine !== false,
    effectiveType: typeof conn?.effectiveType === 'string' ? conn.effectiveType : null,
    saveData: Boolean(conn?.saveData),
    downlink: typeof conn?.downlink === 'number' ? conn.downlink : null,
    rtt: typeof conn?.rtt === 'number' ? conn.rtt : null,
  };

  const quality = classifyNetworkQuality(snapshot);
  return {
    ...snapshot,
    quality,
    isLowBandwidth: quality === 'very-slow' || quality === 'offline',
  };
}

/**
 * Scale request timeout gracefully so slow 2G/3G requests finish instead of aborting prematurely.
 */
export function getAdaptiveTimeoutMs(baseTimeoutMs = 12000, quality: NetworkQuality = getNetworkStatus().quality): number {
  const safeBase = Math.max(4000, Math.round(baseTimeoutMs));
  switch (quality) {
    case 'very-slow':
      return Math.min(45000, Math.max(safeBase * 3, 30000));
    case 'slow':
      return Math.min(35000, Math.max(Math.round(safeBase * 2), 20000));
    case 'offline':
      return Math.min(10000, safeBase);
    default:
      return safeBase;
  }
}

/**
 * Scale polling intervals up on slow/save-data connections to preserve bandwidth and battery.
 */
export function getAdaptivePollingIntervalMs(
  baseIntervalMs: number,
  quality: NetworkQuality = getNetworkStatus().quality
): number {
  const safeBase = Math.max(5000, Math.round(baseIntervalMs));
  switch (quality) {
    case 'very-slow':
      return safeBase * 4;
    case 'slow':
      return Math.round(safeBase * 2.25);
    case 'offline':
      return safeBase * 4;
    default:
      return safeBase;
  }
}

/**
 * Determine whether a failed HTTP request can safely be retried.
 * Only retries idempotent GET/HEAD requests on transient transport errors or 408/429/502/503/504.
 */
export function shouldRetryRequest(params: {
  method?: string;
  attempt: number;
  maxRetries: number;
  status?: number | null;
  isNetworkError?: boolean;
  isTimeoutError?: boolean;
  isUserAborted?: boolean;
}): boolean {
  if (params.isUserAborted) return false;
  if (params.attempt >= params.maxRetries) return false;

  const method = (params.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;

  if (params.isNetworkError || params.isTimeoutError) return true;
  const s = params.status;
  return s === 408 || s === 429 || s === 502 || s === 503 || s === 504;
}

/**
 * Compute bounded exponential backoff with deterministic optional jitter.
 */
export function computeBackoffDelayMs(attempt: number, baseDelayMs = 600, maxDelayMs = 6000, randomFactor = Math.random()): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt)));
  const clampedRandom = Math.max(0, Math.min(1, randomFactor));
  const jitter = Math.round(exp * 0.25 * clampedRandom);
  return Math.min(maxDelayMs, exp + jitter);
}

/**
 * Subscribe to browser online/offline & Network Information API changes,
 * and toggle `.low-bandwidth` on documentElement so CSS reduces compositor cost on 2G/Save-Data.
 */
export function subscribeNetworkStatus(listener: (status: NetworkStatus) => void): () => void {
  if (typeof window === 'undefined') return () => {};

  const applyAndNotify = () => {
    const status = getNetworkStatus();
    try {
      document.documentElement.classList.toggle('low-bandwidth', status.isLowBandwidth);
    } catch {
      // ignore DOM errors
    }
    listener(status);
  };

  applyAndNotify();

  window.addEventListener('online', applyAndNotify);
  window.addEventListener('offline', applyAndNotify);

  const conn: any =
    (navigator as any).connection ||
    (navigator as any).mozConnection ||
    (navigator as any).webkitConnection ||
    null;

  if (conn && typeof conn.addEventListener === 'function') {
    conn.addEventListener('change', applyAndNotify);
  }

  return () => {
    window.removeEventListener('online', applyAndNotify);
    window.removeEventListener('offline', applyAndNotify);
    if (conn && typeof conn.removeEventListener === 'function') {
      conn.removeEventListener('change', applyAndNotify);
    }
  };
}

/**
 * Lightweight bounded in-memory Stale-While-Revalidate cache + in-flight request deduplicator.
 */
export interface SwrCacheEntry<T> {
  value: T;
  storedAt: number;
  freshUntil: number;
  staleUntil: number;
}

export class SwrMemoryCache {
  private store = new Map<string, SwrCacheEntry<any>>();
  private inFlight = new Map<string, Promise<any>>();
  private maxEntries: number;

  constructor(maxEntries = 120) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string, now = Date.now()): { value: T; state: 'fresh' | 'stale' } | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (now <= entry.freshUntil) {
      return { value: entry.value as T, state: 'fresh' };
    }
    if (now <= entry.staleUntil) {
      return { value: entry.value as T, state: 'stale' };
    }
    this.store.delete(key);
    return null;
  }

  set<T>(key: string, value: T, freshTtlMs: number, staleTtlMs: number, now = Date.now()): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      storedAt: now,
      freshUntil: now + Math.max(0, freshTtlMs),
      staleUntil: now + Math.max(freshTtlMs, staleTtlMs),
    });
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }

  async dedupe<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing as Promise<T>;
    const promise = factory().finally(() => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  size(): number {
    return this.store.size;
  }
}

export interface ResilientFetchOptions extends RequestInit {
  baseTimeoutMs?: number;
  maxRetries?: number;
}

/**
 * Fetch wrapper with adaptive slow-network timeouts and automatic GET retry with backoff.
 */
export async function resilientFetch(input: RequestInfo | URL, options: ResilientFetchOptions = {}): Promise<Response> {
  const {
    baseTimeoutMs = 12000,
    maxRetries = 2,
    signal: externalSignal,
    ...fetchInit
  } = options;

  const method = (fetchInit.method || 'GET').toUpperCase();
  let attempt = 0;

  while (true) {
    const statusInfo = getNetworkStatus();
    const timeoutMs = getAdaptiveTimeoutMs(baseTimeoutMs, statusInfo.quality);
    const controller = !externalSignal ? new AbortController() : null;
    let didTimeout = false;
    const timeoutId = controller
      ? setTimeout(() => {
          didTimeout = true;
          controller.abort();
        }, timeoutMs)
      : null;

    try {
      const res = await fetch(input, {
        ...fetchInit,
        signal: externalSignal || controller?.signal,
      });

      if (timeoutId) clearTimeout(timeoutId);

      if (
        !res.ok &&
        shouldRetryRequest({
          method,
          attempt,
          maxRetries,
          status: res.status,
          isUserAborted: Boolean(externalSignal?.aborted),
        })
      ) {
        const delayMs = computeBackoffDelayMs(attempt);
        attempt += 1;
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      return res;
    } catch (err: any) {
      if (timeoutId) clearTimeout(timeoutId);

      const isUserAborted = Boolean(externalSignal?.aborted);
      const isTimeoutError = didTimeout || err?.name === 'AbortError';
      const isNetworkError = !isUserAborted && (err instanceof TypeError || !isTimeoutError);

      if (
        shouldRetryRequest({
          method,
          attempt,
          maxRetries,
          isNetworkError,
          isTimeoutError,
          isUserAborted,
        })
      ) {
        const delayMs = computeBackoffDelayMs(attempt);
        attempt += 1;
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      if (didTimeout) {
        const timeoutErr = new Error('Request timed out on slow connection. Please try again.');
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      }

      throw err;
    }
  }
}

/**
 * Shared global SWR cache instance for lightweight API read responses.
 */
export const apiSwrCache = new SwrMemoryCache(150);
