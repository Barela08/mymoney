import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inferCategoryFromReason,
  parseManualOrSmsPaymentText,
  getDefaultDetectionSettings,
  UPI_EXPENSE_CATEGORIES,
} from '../src/lib/upiDetectionEngine.ts';

test('inferCategoryFromReason maps Hindi, Hinglish, and English phrases accurately', () => {
  assert.equal(inferCategoryFromReason('Chai aur samosa'), 'Food');
  assert.equal(inferCategoryFromReason('Subah ki sabzi aur doodh'), 'Groceries');
  assert.equal(inferCategoryFromReason('Bike me petrol dalwaya'), 'Fuel');
  assert.equal(inferCategoryFromReason('Bukhar ki dawai'), 'Medical');
  assert.equal(inferCategoryFromReason('Room ka kiraya'), 'Rent');
  assert.equal(inferCategoryFromReason('Jio prepaid recharge'), 'Recharge');
  assert.equal(inferCategoryFromReason('Bijli ka bill'), 'Bills');
  assert.equal(inferCategoryFromReason('Auto se station'), 'Travel');
  assert.equal(inferCategoryFromReason('College exam fees'), 'Education');
  assert.equal(inferCategoryFromReason('Haircut salon'), 'Personal');
});

test('inferCategoryFromReason falls back to merchant hints when reason is generic', () => {
  assert.equal(inferCategoryFromReason('Payment', 'Swiggy'), 'Food');
  assert.equal(inferCategoryFromReason('Order', 'Apollo Pharmacy'), 'Medical');
  assert.equal(inferCategoryFromReason('Misc unknown', 'Random Vendor'), 'Other');
});

test('parseManualOrSmsPaymentText extracts real outgoing UPI details and rejects OTP/failed/credit messages', () => {
  const valid = parseManualOrSmsPaymentText(
    'Paid ₹345.50 to Swiggy via Google Pay. UTR: 432918273645'
  );
  assert.ok(valid);
  assert.equal(valid.amountRupees, 345.5);
  assert.equal(valid.merchantName, 'Swiggy');
  assert.equal(valid.sourceApp, 'Google Pay');
  assert.equal(valid.utrNumber, '432918273645');
  assert.equal(valid.inferredCategory, 'Food');

  // Must strictly reject OTP, failed payments, and incoming credits
  assert.equal(parseManualOrSmsPaymentText('Your OTP is 491820 for Rs 500 transaction'), null);
  assert.equal(parseManualOrSmsPaymentText('Payment of ₹499 to Zomato failed'), null);
  assert.equal(parseManualOrSmsPaymentText('You received ₹2,000 from Rahul via PhonePe'), null);
});

test('default detection settings enable automatic detection, side dock, auto-save-on-reason, and overlay bubble', () => {
  const defaults = getDefaultDetectionSettings();
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.sideDockEnabled, true);
  assert.equal(defaults.autoSaveOnReason, true);
  assert.equal(defaults.overlayBubbleEnabled, true);
  assert.ok(UPI_EXPENSE_CATEGORIES.length >= 10);
});
