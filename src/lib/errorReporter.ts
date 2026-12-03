import { getStoredSessionToken } from './authApi';

export interface ClientErrorReportPayload {
  severity?: 'critical' | 'high' | 'medium' | 'low';
  category?: 'frontend_runtime' | 'frontend_api';
  title?: string;
  message: string;
  errorCode?: string | null;
  httpStatus?: number | null;
  route?: string | null;
  method?: string | null;
  component?: string | null;
  stack?: string | null;
  metadata?: Record<string, any>;
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]'],
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED_JWT]'],
  [/(password|passcode|pin|secret|token|apiKey|api_key|authorization|smtpPass)\s*[:=]\s*(['"]?)[^'"\s,;}{]+(['"]?)/gi, '$1=[REDACTED]'],
  [/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]'],
];

function scrubClientText(input: unknown, maxLen = 500): string {
  if (input === null || input === undefined) return '';
  let out = String(input);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.length > maxLen ? `${out.slice(0, maxLen)}…` : out;
}

const RECENT_REPORT_TTL_MS = 30_000;
const recentSignatureTimestamps = new Map<string, number>();
let globalHandlersInstalled = false;

function shouldSkipRoutineClientError(payload: ClientErrorReportPayload): boolean {
  const status = typeof payload.httpStatus === 'number' ? payload.httpStatus : null;
  if (status !== null && status >= 400 && status < 500) {
    return true;
  }
  const msg = String(payload.message || '').trim();
  if (!msg) return true;
  if (/ResizeObserver loop/i.test(msg)) return true;
  if (/AbortError|The user aborted a request|cancelled/i.test(msg)) return true;
  if (/client-error/i.test(String(payload.route || ''))) return true;
  return false;
}

function scrubMetadata(meta?: Record<string, any>): Record<string, any> | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const clean: Record<string, any> = {};
  for (const [key, val] of Object.entries(meta).slice(0, 12)) {
    if (/password|token|secret|pin|otp|key|cookie|auth|amount|balance|upi/i.test(key)) {
      clean[key] = '[REDACTED]';
    } else if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      clean[key] = typeof val === 'string' ? scrubClientText(val, 200) : val;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export async function reportClientError(payload: ClientErrorReportPayload): Promise<void> {
  if (typeof window === 'undefined') return;
  if (shouldSkipRoutineClientError(payload)) return;

  const route = payload.route || `${window.location.pathname}${window.location.hash || ''}`.slice(0, 160);
  const cleanMsg = scrubClientText(payload.message, 450);
  const sig = `${payload.category || 'frontend_runtime'}|${payload.httpStatus || ''}|${route}|${cleanMsg.slice(0, 120)}`;
  const now = Date.now();
  const prev = recentSignatureTimestamps.get(sig);
  if (prev && now - prev < RECENT_REPORT_TTL_MS) {
    return;
  }
  recentSignatureTimestamps.set(sig, now);
  if (recentSignatureTimestamps.size > 100) {
    const firstKey = recentSignatureTimestamps.keys().next().value;
    if (firstKey) recentSignatureTimestamps.delete(firstKey);
  }

  const token = getStoredSessionToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const body = JSON.stringify({
    severity: payload.severity,
    category: payload.category || 'frontend_runtime',
    title: payload.title ? scrubClientText(payload.title, 120) : undefined,
    message: cleanMsg,
    errorCode: payload.errorCode ? scrubClientText(payload.errorCode, 60) : undefined,
    httpStatus: typeof payload.httpStatus === 'number' ? payload.httpStatus : undefined,
    route: scrubClientText(route, 160),
    method: payload.method || undefined,
    component: payload.component ? scrubClientText(payload.component, 100) : undefined,
    browserInfo: navigator.userAgent?.slice(0, 160),
    stack: payload.stack ? scrubClientText(payload.stack, 1000) : undefined,
    metadata: scrubMetadata(payload.metadata),
  });

  try {
    await fetch('/api/system/client-error', {
      method: 'POST',
      headers,
      body,
      keepalive: true,
      credentials: 'include',
    });
  } catch {
    // Never recursively throw from error reporting
  }
}

export function reportApiHttpError(params: {
  endpoint: string;
  method?: string;
  status: number;
  message: string;
  errorCode?: string | null;
}): void {
  if (params.status > 0 && params.status < 500) return;
  if (params.endpoint.includes('/api/system/client-error')) return;

  void reportClientError({
    severity: params.status >= 500 ? 'high' : 'medium',
    category: 'frontend_api',
    title: `API Failure (${params.status || 'Network'})`,
    message: params.message || `API request failed (${params.status})`,
    errorCode: params.errorCode || `HTTP_${params.status || 0}`,
    httpStatus: params.status || 503,
    route: params.endpoint.split('?')[0],
    method: params.method || 'GET',
  });
}

export function installGlobalFrontendErrorHandlers(): void {
  if (typeof window === 'undefined' || globalHandlersInstalled) return;
  globalHandlersInstalled = true;

  window.addEventListener('error', (event) => {
    const err = event.error;
    const msg = event.message || err?.message || 'Uncaught window error';
    void reportClientError({
      severity: 'high',
      category: 'frontend_runtime',
      title: 'Uncaught Window Error',
      message: msg,
      stack: err?.stack || (event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : null),
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const status = typeof reason?.status === 'number' ? reason.status : null;
    if (status !== null && status >= 400 && status < 500) return;

    const msg =
      typeof reason === 'string'
        ? reason
        : reason?.message || 'Unhandled Promise Rejection';
    void reportClientError({
      severity: 'high',
      category: 'frontend_runtime',
      title: 'Unhandled Promise Rejection',
      message: msg,
      httpStatus: status,
      errorCode: reason?.code || null,
      stack: reason?.stack || null,
    });
  });
}
