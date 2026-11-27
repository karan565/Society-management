import assert from 'node:assert/strict';
import test from 'node:test';

import { createGmailBankEmailReader, parseHdfcEmail } from './bankEmail.js';
import { loadUpiConfig } from './config.js';
import { createAuthTag, readAuthTag } from './sign.js';
import { TRANSACTION_ID_PATTERN, buildUpiLink, formatPaise, toPaise } from './utils.js';

const baseEnv = {
  UPI_PAYMENTS_ENABLED: 'true',
  UPI_PAYEE_ID: 'society@okhdfcbank',
  UPI_PAYEE_NAME: 'Green Park',
  UPI_CRON_API_KEY: 'test-cron-api-key-with-at-least-32-characters',
  UPI_SIGNING_SECRET: 'test-signing-secret-test-signing-secret',
  GMAIL_CLIENT_ID: 'test-client-id',
  GMAIL_CLIENT_SECRET: 'test-client-secret',
  GMAIL_REFRESH_TOKEN: 'test-refresh-token'
};

test('UPI link supports the QR tr parameter and no-tr tap-to-open link', () => {
  assert.equal(toPaise(1500.03), 150003);
  assert.equal(formatPaise(150003), '1500.03');
  const input = {
    payeeId: 'society@bank',
    payeeName: 'Green Park',
    amountPaise: 150003,
    note: 'Maintenance 2026-11',
    reference: 'MNT1'
  };
  assert.match(buildUpiLink(input), /&tr=MNT1$/);
  assert.doesNotMatch(buildUpiLink({ ...input, includeReference: false }), /(?:\?|&)tr=/);
  assert.ok(TRANSACTION_ID_PATTERN.test('123456789012'));
  assert.ok(TRANSACTION_ID_PATTERN.test('T2611181234567890123'));
  assert.ok(!TRANSACTION_ID_PATTERN.test('12345'));
});

test('configuration validates required verification secrets and retry schedule', () => {
  const config = loadUpiConfig(baseEnv);
  assert.equal(config.ttlSeconds, 120);
  assert.equal(config.slotReleaseGraceSeconds, 180);
  assert.equal(config.verifyDelaySeconds, 60);
  assert.deepEqual(config.verifyRetrySchedule, [180, 600]);
  assert.equal(config.nightlyMaxLookbackDays, 14);
  assert.throws(() => loadUpiConfig({ ...baseEnv, UPI_PAYMENT_FLOW: 'bogus' }), /UPI_PAYMENT_FLOW/);
  assert.throws(() => loadUpiConfig({ ...baseEnv, UPI_VERIFY_RETRY_SCHEDULE: '0,180' }), /UPI_VERIFY_RETRY_SCHEDULE/);
  assert.throws(() => loadUpiConfig({ ...baseEnv, UPI_CRON_API_KEY: 'short' }), /UPI_CRON_API_KEY/);
  assert.throws(() => loadUpiConfig({ ...baseEnv, GMAIL_REFRESH_TOKEN: '' }), /GMAIL_CLIENT_ID.*GMAIL_REFRESH_TOKEN/);
  assert.equal(loadUpiConfig({}).enabled, false);
});

test('signed amount tag is bound to the resident, society and month', () => {
  const secret = 'a-test-secret';
  const context = {
    userId: 'user-1',
    societyId: 'society-1',
    month: '2026-11',
    totalPaise: 150003
  };
  const tag = createAuthTag(secret, context);
  assert.equal(readAuthTag(secret, tag, context), 150003);
  assert.equal(readAuthTag(secret, tag, { ...context, userId: 'user-2' }), null);
  assert.equal(readAuthTag(secret, `${tag} broken`, context), 150003);
});

test('bank email parser fixture recognizes an HDFC credit and declines changed wording', () => {
  const parsed = parseHdfcEmail('Your account has been credited with Rs. 1,500.03 via UPI. UPI Reference No: 401234567890');
  assert.deepEqual(parsed, { amount: 1500.03, utr: '401234567890', senderVpa: 'Unknown' });
  assert.equal(parseHdfcEmail('A transfer was received for Rs 1500.03, UPI ref 401234567890'), null);
  assert.equal(parseHdfcEmail('Rs 1500.03 credited. Account number 401234567890'), null);
});

test('Gmail search is constrained to exact epoch after/before window', async () => {
  let query;
  const emailText = 'Account credited with Rs. 1,500.03. UPI Reference No: 401234567890';
  const gmail = {
    users: {
      messages: {
        list: async ({ q }) => {
          query = q;
          return { data: { messages: [{ id: 'gmail-1' }] } };
        },
        get: async () => ({
          data: {
            id: 'gmail-1',
            internalDate: '1795600000000',
            payload: {
              mimeType: 'text/plain',
              body: { data: Buffer.from(emailText).toString('base64url') }
            }
          }
        })
      }
    }
  };
  const reader = createGmailBankEmailReader({
    config: loadUpiConfig(baseEnv),
    getGmailClient: async () => gmail
  });
  const results = await reader.fetchCreditTransactions({ after: 1795599000000, before: 1795601000000 });
  assert.match(query, /after:1795599000/);
  assert.match(query, /before:1795601000/);
  assert.match(query, /from:alerts@hdfcbank\.bank\.in/);
  assert.equal(results.length, 1);
  assert.equal(results[0].gmailMessageId, 'gmail-1');
  assert.equal(results[0].utr, '401234567890');
});
