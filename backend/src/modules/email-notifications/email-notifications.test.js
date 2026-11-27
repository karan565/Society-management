import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import {
  emailEvents,
  queuePaymentEvent,
  resolveEmailConfig,
  startEmailWorker,
  createReceiptPdfRouter,
  createReceiptLink
} from './index.js';
import { escapeHtml, renderEmail } from './worker.js';

test('configuration selects the classic templates by default and reports missing provider settings', () => {
  const config = resolveEmailConfig({
    env: {},
    validateTransport: false,
    validateReceipts: false
  });
  assert.deepEqual(emailEvents, [
    'payment_verified',
    'payment_under_review',
    'payment_not_found'
  ]);
  assert.equal(config.templates.payment_verified.name, 'classic');
  assert.throws(
    () => resolveEmailConfig({ env: {}, validateReceipts: false }),
    /EMAIL_FROM, EMAIL_API_KEY/
  );
});

test('provider configuration supports SMTP, the API key, and the Resend alias', () => {
  const smtp = resolveEmailConfig({
    env: {
      EMAIL_PROVIDER: 'smtp',
      EMAIL_FROM: 'notifications@example.test',
      SMTP_HOST: 'mail.example.test',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'smtp-password'
    },
    validateReceipts: false
  });
  assert.equal(smtp.provider, 'smtp');
  assert.equal(smtp.smtpPort, 465);
  assert.equal(smtp.smtpSecure, true);

  const api = resolveEmailConfig({
    env: {
      EMAIL_PROVIDER: 'api',
      EMAIL_FROM: 'notifications@example.test',
      EMAIL_API_KEY: 'api-key'
    },
    validateReceipts: false
  });
  assert.equal(api.provider, 'api');
  assert.equal(api.apiKey, 'api-key');
  assert.equal(resolveEmailConfig({
    env: {
      EMAIL_PROVIDER: 'resend',
      EMAIL_FROM: 'notifications@example.test',
      RESEND_API_KEY: 'legacy-api-key'
    },
    validateReceipts: false
  }).provider, 'api');

  assert.throws(
    () => resolveEmailConfig({ env: { EMAIL_PROVIDER: 'smtp' }, validateReceipts: false }),
    /SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD/
  );
});

test('template rendering escapes interpolated values and supplies text alternative', () => {
  const config = resolveEmailConfig({
    env: {},
    logoUrl: 'https://example.test/logo.png',
    brandColour: '#123abc',
    validateTransport: false,
    validateReceipts: false
  });
  const rendered = renderEmail(config, 'payment_under_review', {
    residentName: '<img src=x onerror=alert(1)>',
    societyName: 'North & South',
    month: '2026-11',
    amount: '3500 & more',
    utr: '"quoted"',
    paidAt: '2026-11-26'
  });
  assert.ok(rendered.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!rendered.html.includes('<img src=x'));
  assert.ok(rendered.html.includes('3500 &amp; more'));
  assert.ok(rendered.html.includes('https://example.test/logo.png'));
  assert.ok(rendered.html.includes('color:#123abc'));
  assert.ok(rendered.html.includes('North &amp; South'));
  assert.ok(rendered.html.includes('&quot;quoted&quot;'));
  assert.ok(rendered.html.includes('2026-11-26'));
  assert.ok(rendered.text.includes('<img src=x onerror=alert(1)>'));
});

test('outbox enqueues event once per receipt and never propagates enqueue failures', async () => {
  const rows = new Map();
  const prisma = {
    user: { findUnique: async () => ({ id: 'user-1', name: 'Resident', email: 'resident@example.test' }) },
    emailOutbox: {
      create: async ({ data }) => {
        if (rows.has(data.dedupeKey)) {
          const error = new Error('duplicate key');
          error.code = 'P2002';
          throw error;
        }
        const row = { id: String(rows.size + 1), ...data };
        rows.set(data.dedupeKey, row);
        return row;
      },
      findUnique: async ({ where }) => rows.get(where.dedupeKey)
    }
  };
  const details = {
    userId: 'user-1',
    receiptNo: 'R-100',
    email: 'resident@example.test',
    residentName: 'Resident Name',
    societyName: 'Example Society',
    month: '2026-11',
    amount: '3500',
    utr: 'UTR-100',
    paidAt: '2026-11-26'
  };
  const first = await queuePaymentEvent(prisma, 'payment_under_review', details);
  const second = await queuePaymentEvent(prisma, 'payment_under_review', details);
  assert.equal(first.id, second.id);
  assert.equal(rows.size, 1);
  assert.equal(first.status, 'PENDING');
  assert.deepEqual(
    ['residentName', 'societyName', 'month', 'amount', 'utr', 'receiptNo', 'paidAt', 'pdfUrl'].map((key) => key in first.payload),
    [true, true, true, true, true, true, true, true]
  );
  assert.equal(first.payload.residentName, 'Resident Name');
  assert.equal(first.payload.utr, 'UTR-100');

  const failed = await queuePaymentEvent({ emailOutbox: { create: async () => { throw new Error('db offline'); } } }, 'payment_not_found', {});
  assert.equal(failed.queued, false);
});

test('receipt links sign the receipt, user and expiry', () => {
  const config = {
    receiptSecret: 'test-secret',
    receiptBaseUrl: 'https://example.test',
    receiptTtlSeconds: 300
  };
  const link = new URL(createReceiptLink(config, 'R-100', 'user-1', 1_800_000_000_000));
  assert.equal(link.pathname, '/receipts/R-100');
  assert.equal(link.searchParams.get('userId'), 'user-1');
  assert.equal(link.searchParams.get('expires'), '1800000300');
  assert.match(link.searchParams.get('signature'), /^[a-f0-9]{64}$/);
  assert.equal(escapeHtml(`'&<>"`), '&#39;&amp;&lt;&gt;&quot;');
});

test('worker marks successful sends and retries failures with a backoff', async () => {
  const updates = [];
  const jobs = [
    { id: 'success', to: 'resident@example.test', template: 'classic', payload: { event: 'payment_under_review', name: 'Resident' }, status: 'PENDING', attempts: 0 },
    { id: 'failure', to: 'resident@example.test', template: 'classic', payload: { event: 'payment_not_found', name: 'Resident' }, status: 'PENDING', attempts: 0 }
  ];
  const prisma = {
    emailOutbox: {
      findMany: async () => jobs,
      updateMany: async () => ({ count: 1 }),
      update: async (args) => updates.push(args)
    }
  };
  const config = resolveEmailConfig({
    env: {},
    from: 'notifications@example.test',
    receiptSecret: 'test-secret',
    receiptBaseUrl: 'https://example.test',
    sendEmail: async ({ to, text }) => {
      assert.equal(to, 'resident@example.test');
      assert.ok(text.includes('Resident'));
      if (text.includes('not find')) throw new Error('provider unavailable');
    },
    baseDelayMs: 100,
    maxAttempts: 3
  });
  const worker = await startEmailWorker({ prisma, config });
  try {
    assert.equal(await worker.runOnce(), 2);
  } finally {
    worker.stop();
  }
  assert.equal(updates[0].data.status, 'SENT');
  assert.equal(updates[0].data.attempts, 1);
  assert.equal(updates[1].data.status, 'RETRY');
  assert.equal(updates[1].data.attempts, 1);
  assert.match(updates[1].data.lastError, /provider unavailable/);
});

test('worker delivers through HTTPS API or a configured SMTP transport', async () => {
  const job = {
    id: 'provider-job',
    to: 'resident@example.test',
    payload: {
      event: 'payment_not_found',
      residentName: 'Resident',
      societyName: 'Example Society'
    },
    attempts: 0
  };
  const runWith = async (config) => {
    const updates = [];
    const prisma = {
      emailOutbox: {
        findMany: async () => [job],
        updateMany: async () => ({ count: 1 }),
        update: async (args) => updates.push(args)
      }
    };
    const worker = await startEmailWorker({ prisma, config });
    try {
      await worker.runOnce();
    } finally {
      worker.stop();
    }
    assert.equal(updates[0].data.status, 'SENT');
  };

  let apiRequest;
  const apiConfig = resolveEmailConfig({
    env: {
      EMAIL_PROVIDER: 'api',
      EMAIL_FROM: 'notifications@example.test',
      EMAIL_API_KEY: 'test-api-key',
      EMAIL_RECEIPT_SECRET: 'test-receipt-secret',
      EMAIL_RECEIPT_BASE_URL: 'https://example.test'
    },
    fetchImpl: async (url, options) => {
      apiRequest = { url, options };
      return { ok: true };
    }
  });
  await runWith(apiConfig);
  assert.equal(new URL(apiRequest.url).protocol, 'https:');
  assert.equal(apiRequest.options.headers.Authorization, 'Bearer test-api-key');

  let smtpOptions;
  let smtpMessage;
  const smtpConfig = resolveEmailConfig({
    env: {
      EMAIL_PROVIDER: 'smtp',
      EMAIL_FROM: 'notifications@example.test',
      SMTP_HOST: 'mail.example.test',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'test-smtp-password',
      EMAIL_RECEIPT_SECRET: 'test-receipt-secret',
      EMAIL_RECEIPT_BASE_URL: 'https://example.test'
    },
    smtpTransportFactory: (options) => {
      smtpOptions = options;
      return { sendMail: async (message) => { smtpMessage = message; }, close() {} };
    }
  });
  await runWith(smtpConfig);
  assert.equal(smtpOptions.host, 'mail.example.test');
  assert.equal(smtpOptions.port, 465);
  assert.equal(smtpOptions.secure, true);
  assert.equal(smtpOptions.auth.user, 'mailer');
  assert.equal(smtpMessage.to, 'resident@example.test');
});

test('public receipt route validates signatures and generates a PDF from Prisma records', async () => {
  const secret = 'receipt-test-secret';
  const config = resolveEmailConfig({
    env: {
      EMAIL_RECEIPT_SECRET: secret,
      EMAIL_RECEIPT_BASE_URL: 'https://example.test'
    },
    validateTransport: false
  });
  const prisma = {
    maintenancePayment: {
      findUnique: async () => ({
        userId: 'user-1',
        societyId: 'society-1',
        amount: 3500,
        month: '2026-11',
        method: 'UPI',
        paidAt: new Date('2026-11-01T00:00:00Z'),
        reference: 'transaction-1'
      })
    },
    maintenanceBill: { findUnique: async () => null },
    user: { findUnique: async () => ({ id: 'user-1', name: 'Resident', email: 'resident@example.test', apartment: 'A-1' }) },
    society: { findUnique: async () => ({ name: 'Example Society' }) }
  };
  const app = express();
  app.use(createReceiptPdfRouter({ prisma, config }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const signed = new URL(createReceiptLink({
      receiptSecret: secret,
      receiptBaseUrl: baseUrl,
      receiptTtlSeconds: 300
    }, 'R-100', 'user-1'));
    const pdfResponse = await fetch(`${baseUrl}${signed.pathname}${signed.search}`);
    const pdf = Buffer.from(await pdfResponse.arrayBuffer());
    assert.equal(pdfResponse.status, 200);
    assert.equal(pdfResponse.headers.get('content-type'), 'application/pdf');
    assert.ok(pdf.subarray(0, 5).equals(Buffer.from('%PDF-')));

    const expired = new URL(createReceiptLink({
      receiptSecret: secret,
      receiptBaseUrl: baseUrl,
      receiptTtlSeconds: 1
    }, 'R-100', 'user-1', 0));
    const expiredResponse = await fetch(`${baseUrl}${expired.pathname}${expired.search}`);
    assert.equal(expiredResponse.status, 403);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
