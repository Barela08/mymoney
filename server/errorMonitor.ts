import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { query, isDatabaseAvailable } from './db.js';
import { APP_CONFIG } from './config.js';
import { getEffectiveSupportAlertEmail } from './adminSettingsStore.js';

export type ErrorSeverity = 'critical' | 'high' | 'medium' | 'low';
export type ErrorSource = 'frontend' | 'backend' | 'worker';
export type ErrorCategory =
  | 'frontend_runtime'
  | 'frontend_api'
  | 'backend_api'
  | 'database'
  | 'email_smtp'
  | 'push_notification'
  | 'auth_security'
  | 'process_uncaught'
  | 'service_health';

export type ErrorResolutionStatus = 'open' | 'resolved' | 'reopened';

export interface SystemErrorRecord {
  id: string;
  referenceId: string;
  signature: string;
  severity: ErrorSeverity;
  source: ErrorSource;
  category: ErrorCategory;
  status: ErrorResolutionStatus;
  title: string;
  message: string;
  errorCode: string | null;
  httpStatus: number | null;
  route: string | null;
  method: string | null;
  component: string | null;
  environment: string;
  browserInfo: string | null;
  userIdHash: string | null;
  stackPreview: string | null;
  suggestedFix: string;
  occurrenceCount: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNotes: string | null;
  alertEmailSent: boolean;
  alertPushSent: boolean;
  metadata: Record<string, any>;
}

const PRIMARY_ERROR_FILE = path.resolve(process.cwd(), '.data', 'system-error-logs.json');
const TMP_ERROR_FILE = path.resolve(os.tmpdir(), 'mymoney-system-error-logs.json');

const MAX_RECORDS = 300;
const ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const GLOBAL_EMAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_EMAILS_PER_WINDOW = 10;

let memoryErrors: SystemErrorRecord[] | null = null;
let pgSchemaInitialized = false;
const signatureAlertCooldownMap = new Map<string, number>();
const sentEmailTimestamps: number[] = [];

const pendingAlertEmailQueue: Array<{
  errorId: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  attempts: number;
  nextRetryAt: number;
}> = [];

const SENSITIVE_KEY_PATTERN =
  /password|pass|secret|token|authorization|cookie|apikey|api_key|smtp|private_key|auth|cvv|pin|otp|amount|balance|upi/i;

export function scrubSensitiveText(input: unknown, maxLen = 600): string {
  const raw = String(input ?? '')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[REDACTED_JWT]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, '[REDACTED_SUPABASE_KEY]')
    .replace(/(?:postgres(?:ql)?|mysql|redis):\/\/[^@\s]+@[^\s]+/gi, '[REDACTED_CONNECTION_URI]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}:[^\s@]+/g, '[REDACTED_CREDENTIAL]')
    .replace(
      /(password|pass|token|secret|api[_-]?key|authorization)\s*[:=]\s*["']?[^\s,"';}]+/gi,
      (_match, key: string) => `${key}=[REDACTED]`
    );
  return raw.trim().slice(0, maxLen);
}

export function sanitizeErrorMetadata(meta: unknown, depth = 0): Record<string, any> {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) || depth > 3) return {};
  const out: Record<string, any> = {};
  const entries = Object.entries(meta as Record<string, unknown>).slice(0, 20);
  for (const [k, v] of entries) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (v === null || v === undefined) {
      out[k] = null;
    } else if (typeof v === 'string') {
      out[k] = scrubSensitiveText(v, 240);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v;
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeErrorMetadata(v, depth + 1);
    }
  }
  return out;
}

function hashUserId(userId?: string | null): string | null {
  const clean = String(userId || '').trim();
  if (!clean) return null;
  return 'usr_' + crypto.createHash('sha256').update(clean).digest('hex').slice(0, 12);
}

function normalizeMessageForSignature(message: string): string {
  return message
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b\d{4,}\b/g, '<num>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

function buildSignature(parts: {
  source: ErrorSource;
  category: ErrorCategory;
  route?: string | null;
  errorCode?: string | null;
  message: string;
}): string {
  const raw = [
    parts.source,
    parts.category,
    (parts.route || '').split('?')[0].toLowerCase(),
    parts.errorCode || '',
    normalizeMessageForSignature(parts.message),
  ].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
}

export function isRoutineValidationError(params: { httpStatus?: number | null; message?: string; errorCode?: string | null }): boolean {
  const status = Number(params.httpStatus || 0);
  if (status >= 400 && status < 500 && status !== 401 && status !== 403 && status !== 429) {
    return true;
  }
  const msg = String(params.message || '').toLowerCase();
  if (
    msg.includes('aborterror') ||
    msg.includes('the user aborted a request') ||
    msg.includes('validation error') ||
    msg.includes('missing required field')
  ) {
    return true;
  }
  return false;
}

function suggestFixForError(
  category: ErrorCategory,
  message: string,
  route?: string | null,
  httpStatus?: number | null
): string {
  const lower = message.toLowerCase();
  if (category === 'email_smtp' || lower.includes('smtp') || lower.includes('nodemailer')) {
    return 'Verify SMTP host, port, and App Password in Admin → Settings → SMTP Email Configuration.';
  }
  if (category === 'push_notification' || lower.includes('vapid') || lower.includes('web push')) {
    return 'Check persistent VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY env variables and clear expired push subscriptions.';
  }
  if (category === 'database' || lower.includes('postgrest') || lower.includes('econnrefused') || lower.includes('postgres')) {
    return 'Inspect PostgreSQL / Supabase connection health, pool limits, and REST API availability in Service Health.';
  }
  if (category === 'frontend_runtime' || lower.includes('chunkloaderror') || lower.includes('dynamically imported module')) {
    return 'Check browser bundle chunk loading and ensure recent deployment assets match active service worker cache.';
  }
  if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return 'Upstream service returned a gateway/timeout error. Review backend latency and provider status.';
  }
  if (route && route.includes('/udhar')) {
    return 'Inspect Udhaar ledger endpoints, Supabase REST queries, and linked user validation for the affected route.';
  }
  return 'Review the sanitized stack preview and affected route telemetry, then verify reproduction in staging.';
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function loadStore(): SystemErrorRecord[] {
  if (memoryErrors) return memoryErrors;
  for (const target of [PRIMARY_ERROR_FILE, TMP_ERROR_FILE]) {
    try {
      if (fs.existsSync(target)) {
        const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
        if (Array.isArray(parsed)) {
          memoryErrors = parsed;
          return memoryErrors;
        }
      }
    } catch {
      // ignore corrupt or unreadable cache
    }
  }
  memoryErrors = [];
  return memoryErrors;
}

function saveStore(records: SystemErrorRecord[]): void {
  const sliced = records.slice(0, MAX_RECORDS);
  memoryErrors = sliced;
  for (const target of [PRIMARY_ERROR_FILE, TMP_ERROR_FILE]) {
    try {
      const dir = path.dirname(target);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, JSON.stringify(sliced, null, 2), 'utf8');
      return;
    } catch {
      // try fallback tmp path
    }
  }
}

async function ensurePgTable(): Promise<void> {
  if (pgSchemaInitialized || !isDatabaseAvailable()) return;
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS public.system_error_logs (
        id TEXT PRIMARY KEY,
        reference_id TEXT NOT NULL,
        signature TEXT NOT NULL UNIQUE,
        severity TEXT NOT NULL,
        source TEXT NOT NULL,
        category TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        error_code TEXT,
        http_status INTEGER,
        route TEXT,
        method TEXT,
        component TEXT,
        environment TEXT,
        browser_info TEXT,
        user_id_hash TEXT,
        stack_preview TEXT,
        suggested_fix TEXT,
        occurrence_count INTEGER NOT NULL DEFAULT 1,
        first_occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        resolved_at TIMESTAMPTZ,
        resolved_by TEXT,
        resolution_notes TEXT,
        alert_email_sent BOOLEAN NOT NULL DEFAULT FALSE,
        alert_push_sent BOOLEAN NOT NULL DEFAULT FALSE,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb
      )
    `);
    pgSchemaInitialized = true;
  } catch {
    // Non-fatal: continue with file/memory fallback
  }
}

async function persistRecordToPg(rec: SystemErrorRecord): Promise<void> {
  if (!isDatabaseAvailable()) return;
  try {
    await ensurePgTable();
    await query(
      `INSERT INTO public.system_error_logs (
        id, reference_id, signature, severity, source, category, status,
        title, message, error_code, http_status, route, method, component,
        environment, browser_info, user_id_hash, stack_preview, suggested_fix,
        occurrence_count, first_occurred_at, last_occurred_at, resolved_at,
        resolved_by, resolution_notes, alert_email_sent, alert_push_sent, metadata
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13, $14,
        $15, $16, $17, $18, $19,
        $20, $21, $22, $23,
        $24, $25, $26, $27, $28::jsonb
      )
      ON CONFLICT (signature) DO UPDATE SET
        severity = CASE
          WHEN EXCLUDED.severity = 'critical' THEN 'critical'
          WHEN public.system_error_logs.severity = 'critical' THEN 'critical'
          ELSE EXCLUDED.severity
        END,
        status = CASE
          WHEN public.system_error_logs.status = 'resolved' THEN 'reopened'
          ELSE public.system_error_logs.status
        END,
        title = EXCLUDED.title,
        message = EXCLUDED.message,
        http_status = COALESCE(EXCLUDED.http_status, public.system_error_logs.http_status),
        stack_preview = COALESCE(EXCLUDED.stack_preview, public.system_error_logs.stack_preview),
        occurrence_count = public.system_error_logs.occurrence_count + 1,
        last_occurred_at = EXCLUDED.last_occurred_at,
        alert_email_sent = public.system_error_logs.alert_email_sent OR EXCLUDED.alert_email_sent,
        alert_push_sent = public.system_error_logs.alert_push_sent OR EXCLUDED.alert_push_sent,
        metadata = EXCLUDED.metadata`,
      [
        rec.id,
        rec.referenceId,
        rec.signature,
        rec.severity,
        rec.source,
        rec.category,
        rec.status,
        rec.title,
        rec.message,
        rec.errorCode,
        rec.httpStatus,
        rec.route,
        rec.method,
        rec.component,
        rec.environment,
        rec.browserInfo,
        rec.userIdHash,
        rec.stackPreview,
        rec.suggestedFix,
        rec.occurrenceCount,
        rec.firstOccurredAt,
        rec.lastOccurredAt,
        rec.resolvedAt,
        rec.resolvedBy,
        rec.resolutionNotes,
        rec.alertEmailSent,
        rec.alertPushSent,
        JSON.stringify(rec.metadata || {}),
      ]
    );
  } catch {
    // Already persisted in local JSON store
  }
}

function canSendAlertEmailNow(signature: string): boolean {
  const now = Date.now();
  const lastSigSent = signatureAlertCooldownMap.get(signature) || 0;
  if (now - lastSigSent < ALERT_COOLDOWN_MS) return false;

  while (sentEmailTimestamps.length > 0 && now - sentEmailTimestamps[0] > GLOBAL_EMAIL_WINDOW_MS) {
    sentEmailTimestamps.shift();
  }
  if (sentEmailTimestamps.length >= MAX_EMAILS_PER_WINDOW) return false;

  signatureAlertCooldownMap.set(signature, now);
  sentEmailTimestamps.push(now);
  return true;
}

function buildAdminErrorEmailPayload(rec: SystemErrorRecord): { subject: string; html: string; text: string } {
  const subject = `${APP_CONFIG.appName} – Critical Production Error`;
  const istTime = new Date(rec.lastOccurredAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST';
  const badgeColor = rec.severity === 'critical' ? '#991b1b' : '#b45309';

  const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
  <div style="background:${badgeColor};padding:20px 24px;color:#ffffff;">
    <div style="font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">${escapeHtml(APP_CONFIG.appName)} · ${escapeHtml(rec.severity)} Production Error</div>
    <h2 style="margin:6px 0 0;font-size:18px;">${escapeHtml(rec.title)}</h2>
  </div>
  <div style="padding:22px 24px;color:#0f172a;font-size:13px;line-height:1.6;">
    <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">
      <tr><td style="padding:5px 0;color:#64748b;width:160px;"><strong>Reference ID</strong></td><td><code>${escapeHtml(rec.referenceId)}</code></td></tr>
      <tr><td style="padding:5px 0;color:#64748b;"><strong>Severity</strong></td><td style="text-transform:uppercase;font-weight:700;color:${badgeColor};">${escapeHtml(rec.severity)}</td></tr>
      <tr><td style="padding:5px 0;color:#64748b;"><strong>Source / Category</strong></td><td>${escapeHtml(rec.source)} · ${escapeHtml(rec.category)}</td></tr>
      <tr><td style="padding:5px 0;color:#64748b;"><strong>Endpoint / Component</strong></td><td>${escapeHtml([rec.method, rec.route || rec.component].filter(Boolean).join(' ') || 'N/A')}</td></tr>
      <tr><td style="padding:5px 0;color:#64748b;"><strong>Occurrences</strong></td><td>${rec.occurrenceCount} (Last: ${escapeHtml(istTime)})</td></tr>
      <tr><td style="padding:5px 0;color:#64748b;"><strong>Environment</strong></td><td>${escapeHtml(rec.environment)}</td></tr>
    </table>
    <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:12px 14px;margin-bottom:14px;color:#991b1b;">
      <strong>Sanitized Error Message:</strong><br/>${escapeHtml(rec.message)}
    </div>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;">
      <strong>Suggested Fix:</strong><br/>${escapeHtml(rec.suggestedFix)}
    </div>
  </div>
</div>`;

  const text = `${subject}\nRef: ${rec.referenceId}\nSeverity: ${rec.severity.toUpperCase()}\nSource: ${rec.source} (${rec.category})\nTarget: ${[rec.method, rec.route || rec.component].filter(Boolean).join(' ') || 'N/A'}\nTime: ${istTime}\nOccurrences: ${rec.occurrenceCount}\nMessage: ${rec.message}\nSuggested Fix: ${rec.suggestedFix}`;

  return { subject, html, text };
}

async function dispatchAdminAlertsForError(rec: SystemErrorRecord, forceAlert = false): Promise<void> {
  if (rec.severity === 'low') return;

  // In-app & Push Alert via existing Admin notification channel
  if (rec.severity === 'critical' || rec.severity === 'high' || rec.severity === 'medium') {
    try {
      const { recordAdminNotification } = await import('./notificationService.js');
      const ok = await recordAdminNotification({
        eventType: rec.severity === 'medium' ? 'push_failure' : 'critical_alert',
        title:
          rec.severity === 'medium'
            ? `[Medium Error] ${rec.title}`
            : `[${rec.severity.toUpperCase()} Error] ${rec.title}`,
        message: `${rec.message.slice(0, 180)} (Ref: ${rec.referenceId}${rec.route ? ` · ${rec.route}` : ''})`,
        metadata: {
          errorId: rec.id,
          referenceId: rec.referenceId,
          severity: rec.severity,
          category: rec.category,
          source: rec.source,
          route: rec.route,
          occurrenceCount: rec.occurrenceCount,
          deepLink: '/myadmin?tab=system',
        },
      });
      if (ok) rec.alertPushSent = true;
    } catch {
      // Never throw inside error monitor
    }
  }

  // Email alert ONLY for Critical / High severity (prevent inbox noise)
  if ((rec.severity === 'critical' || rec.severity === 'high') && (forceAlert || canSendAlertEmailNow(rec.signature))) {
    try {
      const to = await getEffectiveSupportAlertEmail().catch(() => APP_CONFIG.supportEmail);
      const emailPayload = buildAdminErrorEmailPayload(rec);
      const { sendEmailDetailed } = await import('./email.js');
      const res = await sendEmailDetailed({
        to,
        subject: emailPayload.subject,
        html: emailPayload.html,
        text: emailPayload.text,
        emailType: 'admin_production_error_alert',
      });
      if (res.success) {
        rec.alertEmailSent = true;
      } else if (pendingAlertEmailQueue.length < 40) {
        pendingAlertEmailQueue.push({
          errorId: rec.id,
          to,
          subject: emailPayload.subject,
          html: emailPayload.html,
          text: emailPayload.text,
          attempts: 1,
          nextRetryAt: Date.now() + 60_000,
        });
      }
    } catch {
      // Non-fatal
    }
  }
}

export async function drainErrorAlertRetryQueue(): Promise<{ attempted: number; delivered: number; remaining: number }> {
  const now = Date.now();
  let attempted = 0;
  let delivered = 0;

  for (let i = pendingAlertEmailQueue.length - 1; i >= 0; i--) {
    const item = pendingAlertEmailQueue[i];
    if (item.nextRetryAt > now) continue;
    attempted += 1;
    item.attempts += 1;
    try {
      const { sendEmailDetailed } = await import('./email.js');
      const res = await sendEmailDetailed({
        to: item.to,
        subject: item.subject,
        html: item.html,
        text: item.text,
        emailType: 'admin_production_error_retry',
      });
      if (res.success) {
        delivered += 1;
        const list = loadStore();
        const found = list.find((r) => r.id === item.errorId);
        if (found) {
          found.alertEmailSent = true;
          saveStore(list);
        }
        pendingAlertEmailQueue.splice(i, 1);
      } else if (item.attempts >= 5) {
        pendingAlertEmailQueue.splice(i, 1);
      } else {
        item.nextRetryAt = Date.now() + Math.min(900_000, 60_000 * Math.pow(2, item.attempts));
      }
    } catch {
      item.nextRetryAt = Date.now() + 120_000;
    }
  }

  return { attempted, delivered, remaining: pendingAlertEmailQueue.length };
}

export interface CaptureSystemErrorInput {
  severity?: ErrorSeverity;
  source: ErrorSource;
  category: ErrorCategory;
  title?: string;
  message: string;
  errorCode?: string | null;
  httpStatus?: number | null;
  route?: string | null;
  method?: string | null;
  component?: string | null;
  browserInfo?: string | null;
  userId?: string | null;
  stack?: string | null;
  metadata?: Record<string, any>;
  forceAlert?: boolean;
}

export async function captureSystemError(input: CaptureSystemErrorInput): Promise<SystemErrorRecord | null> {
  if (
    !input.forceAlert &&
    isRoutineValidationError({
      httpStatus: input.httpStatus,
      message: input.message,
      errorCode: input.errorCode,
    })
  ) {
    return null;
  }

  const cleanMessage = scrubSensitiveText(input.message || 'Unknown error', 500) || 'Unknown error';
  const cleanTitle =
    scrubSensitiveText(input.title || cleanMessage.split('\n')[0] || 'System Error', 140) || 'System Error';
  const cleanRoute = input.route ? scrubSensitiveText(input.route.split('?')[0], 180) : null;
  const cleanComponent = input.component ? scrubSensitiveText(input.component, 120) : null;
  const cleanStack = input.stack ? scrubSensitiveText(input.stack, 1200) : null;
  const severity: ErrorSeverity = input.severity || (input.httpStatus && input.httpStatus >= 500 ? 'high' : 'medium');

  const signature = buildSignature({
    source: input.source,
    category: input.category,
    route: cleanRoute || cleanComponent,
    errorCode: input.errorCode || (input.httpStatus ? String(input.httpStatus) : null),
    message: cleanMessage,
  });

  const nowIso = new Date().toISOString();
  const list = loadStore();
  let existing = list.find((r) => r.signature === signature);
  let shouldDispatchAlert = Boolean(input.forceAlert);

  if (existing) {
    const wasResolved = existing.status === 'resolved';
    existing.occurrenceCount += 1;
    existing.lastOccurredAt = nowIso;
    existing.message = cleanMessage;
    if (cleanStack) existing.stackPreview = cleanStack;
    if (severity === 'critical' || (severity === 'high' && existing.severity === 'medium')) {
      existing.severity = severity;
    }
    if (wasResolved) {
      existing.status = 'reopened';
      existing.resolvedAt = null;
      shouldDispatchAlert = true;
    } else if (existing.occurrenceCount % 10 === 0) {
      shouldDispatchAlert = true;
    }
    existing.metadata = {
      ...existing.metadata,
      ...sanitizeErrorMetadata(input.metadata),
      lastUserIdHash: hashUserId(input.userId),
    };
    saveStore(list);
  } else {
    const refToken = crypto.randomBytes(3).toString('hex').toUpperCase();
    existing = {
      id: `err_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      referenceId: `ERR-${refToken}`,
      signature,
      severity,
      source: input.source,
      category: input.category,
      status: 'open',
      title: cleanTitle,
      message: cleanMessage,
      errorCode: input.errorCode ? scrubSensitiveText(input.errorCode, 60) : null,
      httpStatus: typeof input.httpStatus === 'number' ? input.httpStatus : null,
      route: cleanRoute,
      method: input.method ? String(input.method).toUpperCase().slice(0, 12) : null,
      component: cleanComponent,
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'production',
      browserInfo: input.browserInfo ? scrubSensitiveText(input.browserInfo, 180) : null,
      userIdHash: hashUserId(input.userId),
      stackPreview: cleanStack,
      suggestedFix: suggestFixForError(input.category, cleanMessage, cleanRoute, input.httpStatus),
      occurrenceCount: 1,
      firstOccurredAt: nowIso,
      lastOccurredAt: nowIso,
      resolvedAt: null,
      resolvedBy: null,
      resolutionNotes: null,
      alertEmailSent: false,
      alertPushSent: false,
      metadata: sanitizeErrorMetadata(input.metadata),
    };
    list.unshift(existing);
    saveStore(list);
    shouldDispatchAlert = true;
  }

  if (shouldDispatchAlert) {
    await dispatchAdminAlertsForError(existing, input.forceAlert).catch(() => {});
    saveStore(list);
  }

  await persistRecordToPg(existing).catch(() => {});
  return existing;
}

const clientIpRateMap = new Map<string, { count: number; resetAt: number }>();

export async function captureFrontendClientError(params: {
  ip: string;
  userId?: string | null;
  userAgent?: string | null;
  payload: Record<string, any>;
}): Promise<{ captured: boolean; ignoredReason?: string; error?: SystemErrorRecord | null }> {
  const now = Date.now();
  const bucket = clientIpRateMap.get(params.ip) || { count: 0, resetAt: now + 60_000 };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + 60_000;
  }
  bucket.count += 1;
  clientIpRateMap.set(params.ip, bucket);
  if (bucket.count > 20) {
    return { captured: false, ignoredReason: 'rate_limited' };
  }

  const p = params.payload || {};
  const httpStatus = typeof p.httpStatus === 'number' ? p.httpStatus : null;
  const message = String(p.message || '').trim();
  if (!message) {
    return { captured: false, ignoredReason: 'empty_message' };
  }

  if (isRoutineValidationError({ httpStatus, message, errorCode: p.errorCode })) {
    return { captured: false, ignoredReason: 'routine_validation_error' };
  }

  const category: ErrorCategory =
    p.category === 'frontend_api' || (httpStatus && httpStatus >= 500) ? 'frontend_api' : 'frontend_runtime';
  const severity: ErrorSeverity =
    p.severity === 'critical' || p.severity === 'high' || p.severity === 'medium' || p.severity === 'low'
      ? p.severity
      : category === 'frontend_runtime'
      ? 'high'
      : httpStatus && httpStatus >= 500
      ? 'high'
      : 'medium';

  const rec = await captureSystemError({
    severity,
    source: 'frontend',
    category,
    title: typeof p.title === 'string' ? p.title : undefined,
    message,
    errorCode: typeof p.errorCode === 'string' ? p.errorCode : null,
    httpStatus,
    route: typeof p.route === 'string' ? p.route : null,
    method: typeof p.method === 'string' ? p.method : null,
    component: typeof p.component === 'string' ? p.component : null,
    browserInfo: params.userAgent || (typeof p.browserInfo === 'string' ? p.browserInfo : null),
    userId: params.userId || null,
    stack: typeof p.stack === 'string' ? p.stack : null,
    metadata: typeof p.metadata === 'object' ? p.metadata : undefined,
  });

  return { captured: Boolean(rec), error: rec };
}

export async function listSystemErrors(filters?: {
  severity?: string;
  status?: string;
  category?: string;
  search?: string;
  limit?: number;
}): Promise<SystemErrorRecord[]> {
  let records = [...loadStore()];

  if (isDatabaseAvailable()) {
    try {
      await ensurePgTable();
      const res = await query(
        `SELECT * FROM public.system_error_logs ORDER BY last_occurred_at DESC LIMIT 250`
      );
      if (res.rows && res.rows.length > 0) {
        const bySig = new Map<string, SystemErrorRecord>();
        for (const row of res.rows) {
          bySig.set(row.signature, {
            id: row.id,
            referenceId: row.reference_id,
            signature: row.signature,
            severity: row.severity,
            source: row.source,
            category: row.category,
            status: row.status,
            title: row.title,
            message: row.message,
            errorCode: row.error_code,
            httpStatus: row.http_status,
            route: row.route,
            method: row.method,
            component: row.component,
            environment: row.environment || 'production',
            browserInfo: row.browser_info,
            userIdHash: row.user_id_hash,
            stackPreview: row.stack_preview,
            suggestedFix: row.suggested_fix || 'Review error logs and recent changes.',
            occurrenceCount: Number(row.occurrence_count || 1),
            firstOccurredAt: new Date(row.first_occurred_at).toISOString(),
            lastOccurredAt: new Date(row.last_occurred_at).toISOString(),
            resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
            resolvedBy: row.resolved_by || null,
            resolutionNotes: row.resolution_notes || null,
            alertEmailSent: Boolean(row.alert_email_sent),
            alertPushSent: Boolean(row.alert_push_sent),
            metadata: row.metadata || {},
          });
        }
        for (const mem of records) {
          if (!bySig.has(mem.signature)) bySig.set(mem.signature, mem);
        }
        records = Array.from(bySig.values());
      }
    } catch {
      // use local records
    }
  }

  records.sort((a, b) => new Date(b.lastOccurredAt).getTime() - new Date(a.lastOccurredAt).getTime());

  if (filters?.severity && filters.severity !== 'all') {
    records = records.filter((r) => r.severity === filters.severity);
  }
  if (filters?.status && filters.status !== 'all') {
    records = records.filter((r) => r.status === filters.status);
  }
  if (filters?.category && filters.category !== 'all') {
    records = records.filter((r) => r.category === filters.category);
  }
  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    records = records.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.message.toLowerCase().includes(q) ||
        r.referenceId.toLowerCase().includes(q) ||
        (r.route || '').toLowerCase().includes(q) ||
        (r.component || '').toLowerCase().includes(q)
    );
  }

  const limit = Math.min(200, Math.max(1, Number(filters?.limit || 100)));
  return records.slice(0, limit);
}

export async function resolveSystemError(params: {
  id: string;
  adminEmail: string;
  notes?: string;
}): Promise<SystemErrorRecord | null> {
  const list = loadStore();
  const nowIso = new Date().toISOString();
  const found = list.find((r) => r.id === params.id || r.referenceId === params.id);
  if (found) {
    found.status = 'resolved';
    found.resolvedAt = nowIso;
    found.resolvedBy = params.adminEmail;
    found.resolutionNotes = params.notes ? scrubSensitiveText(params.notes, 300) : null;
    saveStore(list);
  }

  if (isDatabaseAvailable()) {
    try {
      await ensurePgTable();
      const res = await query(
        `UPDATE public.system_error_logs
         SET status = 'resolved', resolved_at = NOW(), resolved_by = $2, resolution_notes = $3
         WHERE id = $1 OR reference_id = $1
         RETURNING *`,
        [params.id, params.adminEmail, params.notes ? scrubSensitiveText(params.notes, 300) : null]
      );
      if (res.rows[0] && found) return found;
    } catch {
      // ignore
    }
  }
  return found || null;
}

export async function reopenSystemError(params: { id: string }): Promise<SystemErrorRecord | null> {
  const list = loadStore();
  const found = list.find((r) => r.id === params.id || r.referenceId === params.id);
  if (found) {
    found.status = 'reopened';
    found.resolvedAt = null;
    found.resolvedBy = null;
    saveStore(list);
  }

  if (isDatabaseAvailable()) {
    try {
      await ensurePgTable();
      await query(
        `UPDATE public.system_error_logs
         SET status = 'reopened', resolved_at = NULL, resolved_by = NULL
         WHERE id = $1 OR reference_id = $1`,
        [params.id]
      );
    } catch {
      // ignore
    }
  }
  return found || null;
}

export async function getErrorMonitorSummary() {
  const all = await listSystemErrors({ limit: 250 });
  const now = Date.now();
  const oneDayAgo = now - 24 * 60 * 60 * 1000;

  let openCount = 0;
  let criticalOpenCount = 0;
  let highOpenCount = 0;
  let mediumOpenCount = 0;
  let lowOpenCount = 0;
  let resolvedCount = 0;
  let errorsLast24h = 0;

  for (const r of all) {
    if (new Date(r.lastOccurredAt).getTime() >= oneDayAgo) {
      errorsLast24h += r.occurrenceCount;
    }
    if (r.status === 'resolved') {
      resolvedCount += 1;
    } else {
      openCount += 1;
      if (r.severity === 'critical') criticalOpenCount += 1;
      else if (r.severity === 'high') highOpenCount += 1;
      else if (r.severity === 'medium') mediumOpenCount += 1;
      else lowOpenCount += 1;
    }
  }

  return {
    totalTrackedIssues: all.length,
    openCount,
    criticalOpenCount,
    highOpenCount,
    mediumOpenCount,
    lowOpenCount,
    resolvedCount,
    errorsLast24h,
    queuedAlertEmails: pendingAlertEmailQueue.length,
    lastErrorAt: all[0]?.lastOccurredAt || null,
  };
}

export function installGlobalProcessErrorHandlers(): void {
  const g = globalThis as typeof globalThis & { __myMoneyErrorHandlersInstalled?: boolean };
  if (g.__myMoneyErrorHandlersInstalled || process.env.NODE_ENV === 'test') return;
  g.__myMoneyErrorHandlersInstalled = true;

  process.on('unhandledRejection', (reason: any) => {
    const msg = reason instanceof Error ? reason.message : String(reason || 'Unhandled promise rejection');
    const stack = reason instanceof Error ? reason.stack : undefined;
    void captureSystemError({
      severity: 'high',
      source: 'backend',
      category: 'process_uncaught',
      title: 'Unhandled Promise Rejection',
      message: msg,
      stack,
    }).catch(() => {});
  });

  process.on('uncaughtExceptionMonitor', (err: Error, origin: string) => {
    void captureSystemError({
      severity: 'critical',
      source: 'backend',
      category: 'process_uncaught',
      title: `Uncaught Exception (${origin})`,
      message: err?.message || 'Uncaught process exception',
      stack: err?.stack,
    }).catch(() => {});
  });
}
