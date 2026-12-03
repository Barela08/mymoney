import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  scrubSensitiveText,
  sanitizeErrorMetadata,
  isRoutineValidationError,
  captureSystemError,
  captureFrontendClientError,
  listSystemErrors,
  resolveSystemError,
  reopenSystemError,
  getErrorMonitorSummary,
} from '../server/errorMonitor.js';
import { notifyTransactionCreated, notifyFinancialAlert } from '../server/notificationService.js';

const ERROR_LOG_FILE = path.resolve(process.cwd(), '.data', 'system-error-logs.json');

function snapshotErrorFile(): string | null {
  try {
    return fs.existsSync(ERROR_LOG_FILE) ? fs.readFileSync(ERROR_LOG_FILE, 'utf8') : null;
  } catch {
    return null;
  }
}

function restoreErrorFile(snapshot: string | null): void {
  try {
    if (snapshot === null) {
      if (fs.existsSync(ERROR_LOG_FILE)) fs.unlinkSync(ERROR_LOG_FILE);
    } else {
      fs.mkdirSync(path.dirname(ERROR_LOG_FILE), { recursive: true });
      fs.writeFileSync(ERROR_LOG_FILE, snapshot, 'utf8');
    }
  } catch {
    // ignore cleanup failure in read-only env
  }
}

test('scrubSensitiveText redacts secrets, tokens, URIs, and passwords', () => {
  const dirty =
    'Authorization Bearer sk-live-abc123def456 token=mySecretToken postgres://admin:superpass@db.example.com:5432/prod AIzaSyA1234567890abcdefghijklmno password=pass123';
  const clean = scrubSensitiveText(dirty);
  assert.equal(clean.includes('sk-live-abc123def456'), false);
  assert.equal(clean.includes('mySecretToken'), false);
  assert.equal(clean.includes('superpass'), false);
  assert.equal(clean.includes('AIzaSyA1234567890abcdefghijklmno'), false);
  assert.equal(clean.includes('pass123'), false);
  assert.match(clean, /\[REDACTED/);
});

test('sanitizeErrorMetadata masks secret and financial amount/balance keys', () => {
  const sanitized = sanitizeErrorMetadata({
    route: '/api/udhar',
    password: 'hidden',
    amount: 5000,
    balance: 12000,
    upi_id: 'alice@upi',
    safeCount: 3,
  });
  assert.equal(sanitized.route, '/api/udhar');
  assert.equal(sanitized.safeCount, 3);
  assert.equal(sanitized.password, '[REDACTED]');
  assert.equal(sanitized.amount, '[REDACTED]');
  assert.equal(sanitized.balance, '[REDACTED]');
  assert.equal(sanitized.upi_id, '[REDACTED]');
});

test('isRoutineValidationError ignores routine 4xx and AbortError while keeping 5xx and auth/server failures', () => {
  assert.equal(isRoutineValidationError({ httpStatus: 400, message: 'Invalid input' }), true);
  assert.equal(isRoutineValidationError({ httpStatus: 404, message: 'Not found' }), true);
  assert.equal(isRoutineValidationError({ httpStatus: 422, message: 'Validation error' }), true);
  assert.equal(isRoutineValidationError({ httpStatus: null, message: 'AbortError: The user aborted a request' }), true);

  assert.equal(isRoutineValidationError({ httpStatus: 500, message: 'Database connection lost' }), false);
  assert.equal(isRoutineValidationError({ httpStatus: 503, message: 'Service unavailable' }), false);
  assert.equal(isRoutineValidationError({ httpStatus: 401, message: 'Unauthorized token tampering' }), false);
  assert.equal(isRoutineValidationError({ httpStatus: 429, message: 'Rate limit exceeded' }), false);
});

test('errorMonitor captures, deduplicates, resolves, and auto-reopens recurring errors', async () => {
  const before = snapshotErrorFile();
  const uniqueMarker = `unit-test-${Date.now()}`;
  try {
    const routineIgnored = await captureFrontendClientError({
      ip: '127.0.0.99',
      payload: {
        httpStatus: 400,
        message: `Routine validation ${uniqueMarker}`,
        route: '/api/transactions',
      },
    });
    assert.equal(routineIgnored.captured, false);
    assert.equal(routineIgnored.ignoredReason, 'routine_validation_error');

    const first = await captureSystemError({
      severity: 'medium',
      source: 'backend',
      category: 'backend_api',
      title: `Database Timeout ${uniqueMarker}`,
      message: `PostgREST upstream failure ${uniqueMarker} Bearer secretToken999`,
      httpStatus: 502,
      route: '/api/udhar',
      method: 'POST',
    });
    assert.ok(first);
    assert.equal(first.occurrenceCount, 1);
    assert.equal(first.status, 'open');
    assert.equal(first.message.includes('secretToken999'), false);

    // Trigger duplicate signature -> occurrenceCount increments to 2
    const second = await captureSystemError({
      severity: 'high',
      source: 'backend',
      category: 'backend_api',
      title: `Database Timeout ${uniqueMarker}`,
      message: `PostgREST upstream failure ${uniqueMarker} Bearer anotherSecret111`,
      httpStatus: 502,
      route: '/api/udhar',
      method: 'POST',
    });
    assert.ok(second);
    assert.equal(second.id, first.id);
    assert.equal(second.occurrenceCount, 2);
    assert.equal(second.severity, 'high');

    // Resolve with note
    const resolved = await resolveSystemError({
      id: first.id,
      adminEmail: 'qa-admin@example.com',
      notes: 'Pool restarted',
    });
    assert.ok(resolved);
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.resolvedBy, 'qa-admin@example.com');
    assert.equal(resolved.resolutionNotes, 'Pool restarted');

    // Recurring error after resolution auto-reopens
    const reopened = await captureSystemError({
      severity: 'high',
      source: 'backend',
      category: 'backend_api',
      title: `Database Timeout ${uniqueMarker}`,
      message: `PostgREST upstream failure ${uniqueMarker} Bearer thirdToken777`,
      httpStatus: 502,
      route: '/api/udhar',
      method: 'POST',
    });
    assert.ok(reopened);
    assert.equal(reopened.status, 'reopened');
    assert.equal(reopened.occurrenceCount, 3);

    // Explicit reopen after resolve works cleanly
    await resolveSystemError({ id: first.id, adminEmail: 'qa-admin@example.com' });
    const manuallyReopened = await reopenSystemError({ id: first.id });
    assert.ok(manuallyReopened);
    assert.equal(manuallyReopened.status, 'reopened');

    const listed = await listSystemErrors({ search: uniqueMarker });
    assert.equal(listed.length >= 1, true);
    const summary = await getErrorMonitorSummary();
    assert.equal(typeof summary.openCount, 'number');
    assert.equal(typeof summary.totalTrackedIssues, 'number');
  } finally {
    restoreErrorFile(before);
  }
});

test('Email policy: ordinary transactions & routine alerts never send emails; Udhaar emails are gated & idempotent', async () => {
  const notifSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'notificationService.ts'), 'utf8');
  const emailSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'email.ts'), 'utf8');
  const restUdharSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'supabaseRestUdhar.ts'), 'utf8');
  const apiSource = fs.readFileSync(path.resolve(process.cwd(), 'server', 'api.ts'), 'utf8');

  // Verify notifyTransactionCreated does not request email channel
  const txStart = notifSource.indexOf('export async function notifyTransactionCreated');
  const txEnd = notifSource.indexOf('export async function notifyFinancialAlert');
  const txBody = notifSource.slice(txStart, txEnd);
  assert.equal(txBody.includes("'email'"), false);

  // Verify notifyFinancialAlert only permits email for 'security' or 'udhar'
  const alertEnd = notifSource.indexOf('export async function notifySecurityAlert');
  const alertBody = notifSource.slice(txEnd, alertEnd);
  assert.match(alertBody, /params\.category === 'security' \|\| params\.category === 'udhar'/);

  // Runtime check: calling notifyTransactionCreated and notifyFinancialAlert for 'budget' returns no email channel failure/attempt
  const txRes = await notifyTransactionCreated('00000000-0000-0000-0000-000000000099', {
    id: `tx-test-${Date.now()}`,
    title: 'Coffee',
    amount: 120,
    type: 'expense',
  });
  assert.equal(txRes.suppressedBy, undefined);

  const budgetRes = await notifyFinancialAlert({
    userId: '00000000-0000-0000-0000-000000000099',
    title: 'Budget 80%',
    message: 'Budget warning',
    category: 'budget',
    dedupeKey: `budget-test-${Date.now()}`,
  });
  assert.equal(budgetRes.suppressedBy, undefined);

  // Verify Udhaar email functions enforce preference check and deterministic idempotency keys
  assert.match(emailSource, /canUserReceiveUdharEmail/);
  assert.match(emailSource, /udhar_create_init:/);
  assert.match(emailSource, /udhar_accept_creator:/);
  assert.match(emailSource, /udhar_reject_creator:/);

  // Verify repayUdharRest has no dead fallbackPendingRequests loop and enforces local isolation
  const repayFnStart = restUdharSource.indexOf('export async function repayUdharRest');
  const repayFnEnd = restUdharSource.indexOf('export async function', repayFnStart + 20);
  const repayFnBody = restUdharSource.slice(repayFnStart, repayFnEnd > -1 ? repayFnEnd : undefined);
  assert.equal(repayFnBody.includes('fallbackPendingRequests'), false);

  // Verify is_local_only enforcement exists on both PG and REST Udhaar/contact handlers
  assert.match(restUdharSource, /is_local_only/);
  assert.match(apiSource, /is_local_only/);
});
