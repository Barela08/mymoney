import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSharedUdharInitialStatus,
  computePartialSettlement,
  allocatePersonPartialSettlement,
  canMarkUdharNotTaken,
  getUdharSettlementStatus,
  packStructuredNote,
  unpackStructuredNote,
} from './sharedUdharEngine';

test('already-connected person auto-confirms Udhar without pending request', () => {
  const res = resolveSharedUdharInitialStatus({
    creationMethod: 'manual',
    isAlreadyConnected: true,
  });
  assert.equal(res.initialLifecycle, 'confirmed');
  assert.equal(res.initialConfirmStatus, 'confirmed');
  assert.equal(res.requiresConfirmation, false);
  assert.equal(res.autoConfirmedReason, 'already_connected');
});

test('first-time unconnected user manual entry still requires confirmation', () => {
  const res = resolveSharedUdharInitialStatus({
    creationMethod: 'manual',
    isAlreadyConnected: false,
  });
  assert.equal(res.initialLifecycle, 'pending_confirmation');
  assert.equal(res.initialConfirmStatus, 'pending');
  assert.equal(res.requiresConfirmation, true);
  assert.equal(res.autoConfirmedReason, null);
});

test('QR or pairing code entry always confirms immediately', () => {
  const res = resolveSharedUdharInitialStatus({
    creationMethod: 'qr',
    isAlreadyConnected: false,
  });
  assert.equal(res.initialLifecycle, 'confirmed');
  assert.equal(res.requiresConfirmation, false);
  assert.equal(res.autoConfirmedReason, 'verified_qr_code');
});

test('partial settlement of ₹50 out of ₹100 leaves ₹50 remaining and keeps status confirmed', () => {
  const step1 = computePartialSettlement({
    originalAmount: 100,
    currentBalance: 100,
    alreadyPaid: 0,
    requestedAmount: 50,
  });
  assert.equal(step1.valid, true);
  assert.equal(step1.settledAmount, 50);
  assert.equal(step1.nextPaidAmount, 50);
  assert.equal(step1.nextRemainingBalance, 50);
  assert.equal(step1.isFullSettlement, false);
  assert.equal(step1.nextStatus, 'confirmed');

  // Verify UI settlement status helper recognizes partially settled state
  const uiStatus = getUdharSettlementStatus({
    status: step1.nextStatus,
    original_amount: 100,
    paid_amount: step1.nextPaidAmount,
    current_balance: step1.nextRemainingBalance,
  });
  assert.equal(uiStatus.isPartiallySettled, true);
  assert.equal(uiStatus.label, 'Partially Settled');
  assert.equal(uiStatus.remainingAmount, 50);

  // Settling the remaining ₹50 completes the Udhar to ₹0
  const step2 = computePartialSettlement({
    originalAmount: 100,
    currentBalance: 50,
    alreadyPaid: 50,
    requestedAmount: 50,
  });
  assert.equal(step2.valid, true);
  assert.equal(step2.settledAmount, 50);
  assert.equal(step2.nextPaidAmount, 100);
  assert.equal(step2.nextRemainingBalance, 0);
  assert.equal(step2.isFullSettlement, true);
  assert.equal(step2.nextStatus, 'settled');
});

test('partial settlement rejects invalid or excessive amounts', () => {
  const zeroRes = computePartialSettlement({
    originalAmount: 100,
    currentBalance: 100,
    requestedAmount: 0,
  });
  assert.equal(zeroRes.valid, false);

  const negRes = computePartialSettlement({
    originalAmount: 100,
    currentBalance: 100,
    requestedAmount: -25,
  });
  assert.equal(negRes.valid, false);

  const overRes = computePartialSettlement({
    originalAmount: 100,
    currentBalance: 100,
    requestedAmount: 150,
  });
  assert.equal(overRes.valid, false);
});

test('default settlement without amount settles exact full remaining balance', () => {
  const fullRes = computePartialSettlement({
    originalAmount: 200,
    currentBalance: 75,
    alreadyPaid: 125,
  });
  assert.equal(fullRes.valid, true);
  assert.equal(fullRes.settledAmount, 75);
  assert.equal(fullRes.nextPaidAmount, 200);
  assert.equal(fullRes.nextRemainingBalance, 0);
  assert.equal(fullRes.isFullSettlement, true);
  assert.equal(fullRes.nextStatus, 'settled');
});

test('person-level partial settlement allocates FIFO across multiple open Udhar entries', () => {
  const res = allocatePersonPartialSettlement(
    [
      { id: 'tx-1', remainingBalance: 40 },
      { id: 'tx-2', remainingBalance: 60 },
    ],
    50
  );
  assert.equal(res.valid, true);
  assert.equal(res.totalRemainingBefore, 100);
  assert.equal(res.totalAllocated, 50);
  assert.equal(res.remainingAfter, 50);
  assert.equal(res.isFullSettlement, false);
  assert.deepEqual(res.allocations, [
    { id: 'tx-1', amount: 40, isFullForEntry: true },
    { id: 'tx-2', amount: 10, isFullForEntry: false },
  ]);
});

test('canMarkUdharNotTaken allows deleting active confirmed Udhar but blocks settled or already deleted', () => {
  assert.equal(canMarkUdharNotTaken({ status: 'confirmed' }).allowed, true);
  assert.equal(canMarkUdharNotTaken({ status: 'pending_confirmation' }).allowed, true);
  assert.equal(canMarkUdharNotTaken({ status: 'settled' }).allowed, false);
  assert.equal(canMarkUdharNotTaken({ status: 'cancelled' }).allowed, false);
  assert.equal(canMarkUdharNotTaken({ status: 'deleted' }).allowed, false);
});

test('unpackStructuredNote cleanly strips <!--MM_META:...--> even when plain note is empty', () => {
  const packed = packStructuredNote('', {
    category: 'Personal Loan',
    payment_method: 'UPI',
    lifecycle_status: 'confirmed',
  });
  assert.ok(packed && packed.startsWith('<!--MM_META:'));
  const unpacked = unpackStructuredNote(packed);
  assert.equal(unpacked.note, '');
  assert.equal(unpacked.meta.category, 'Personal Loan');
  assert.equal(unpacked.meta.payment_method, 'UPI');
  assert.equal(unpacked.meta.lifecycle_status, 'confirmed');
});

test('unpackStructuredNote strips double-packed legacy <!--MM_META:...--> blocks and merges metadata', () => {
  const doublePacked =
    '<!--MM_META:{"category":"Room Expense","payment_method":"Cash","lifecycle_status":"pending_confirmation"}-->\n' +
    '<!--MM_META:{"lifecycle_status":"confirmed","payment_method":"UPI"}-->';
  const unpacked = unpackStructuredNote(doublePacked);
  assert.equal(unpacked.note, '');
  assert.equal(unpacked.meta.category, 'Room Expense');
  assert.equal(unpacked.meta.payment_method, 'UPI');
  assert.equal(unpacked.meta.lifecycle_status, 'confirmed');

  const withPlainText = `Dinner split\n${doublePacked}`;
  const unpackedWithText = unpackStructuredNote(withPlainText);
  assert.equal(unpackedWithText.note, 'Dinner split');
  assert.equal(unpackedWithText.meta.lifecycle_status, 'confirmed');
});


