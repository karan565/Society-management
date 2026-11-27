import assert from 'node:assert/strict';
import test from 'node:test';

import { extractTransactionIds, screenshotMentionsAmount } from './extractTransactionId.js';

test('Google Pay style: UPI transaction ID label', () => {
  const text = 'Payment successful\n₹1,500.03\nUPI transaction ID\n401234567890\nFrom: Ravi Kumar';
  assert.equal(extractTransactionIds(text)[0], '401234567890');
});

test('PhonePe style: prefers the 12-digit UTR over the T… transaction ID', () => {
  const text = 'Transaction Successful ₹1500.03\nTransaction ID T2611181234567890123\nUTR No. 401234567890';
  assert.deepEqual(extractTransactionIds(text), ['401234567890', 'T2611181234567890123']);
});

test('Paytm style: UPI Ref No', () => {
  const text = 'Paid Successfully\nUPI Ref No: 401234567890\nOrder ID 20261118111212800110168';
  assert.equal(extractTransactionIds(text)[0], '401234567890');
});

test('repairs OCR letter/digit mix-ups in a numeric token', () => {
  assert.equal(extractTransactionIds('UTR: 4O1234567890')[0], '401234567890'); // letter O read for zero
  assert.equal(extractTransactionIds('UPI Ref No. 4012345l7890')[0], '401234517890'); // lowercase L read for one
});

test('falls back to any standalone 12-digit number and ignores phone numbers / longer digit runs', () => {
  assert.deepEqual(extractTransactionIds('Paid to 9876543210 ref 401234567890 acct 12345678901234'), ['401234567890']);
});

test('returns nothing when no ID is present', () => {
  assert.deepEqual(extractTransactionIds('Payment failed. Please retry.'), []);
  assert.deepEqual(extractTransactionIds(''), []);
});

test('amount check tolerates commas and spacing', () => {
  assert.equal(screenshotMentionsAmount('Paid ₹ 1,500.03 successfully', 1500.03), true);
  assert.equal(screenshotMentionsAmount('Paid 1500.03', 1500.03), true);
  assert.equal(screenshotMentionsAmount('Paid 1500.00', 1500.03), false);
});
