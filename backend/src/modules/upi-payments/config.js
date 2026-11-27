import 'dotenv/config';
import crypto from 'node:crypto';

/**
 * UPI payments module configuration (all values come from backend/.env).
 * See env.example in this folder for the full list.
 */
const FLOWS = Object.freeze(['screenshot', 'paid_button']);
const VPA_PATTERN = /^[\w.\-]{2,256}@[A-Za-z][\w.\-]{1,63}$/;

function readInt(env, name, fallback, min, max) {
  const raw = String(env[name] ?? '').trim();
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number between ${min} and ${max}.`);
  }
  return value;
}

function readRetrySchedule(env) {
  const raw = String(env.UPI_VERIFY_RETRY_SCHEDULE ?? '180,600').trim();
  const schedule = raw
    .split(',')
    .map((value) => Number(value.trim()));
  if (!schedule.length || schedule.length > 5 || schedule.some((value) => !Number.isInteger(value) || value < 1 || value > 86400)) {
    throw new Error('UPI_VERIFY_RETRY_SCHEDULE must be a comma-separated list of 1–5 whole seconds values between 1 and 86400.');
  }
  return Object.freeze(schedule);
}

export function loadUpiConfig(env = process.env) {
  const enabled = String(env.UPI_PAYMENTS_ENABLED ?? '').trim().toLowerCase() === 'true';
  const cronApiKey = String(env.UPI_CRON_API_KEY ?? '').trim();
  const transactionCheck = String(env.UPI_TRANSACTION_CHECK ?? '').trim().toLowerCase();
  if (transactionCheck && !['true', 'false'].includes(transactionCheck)) {
    throw new Error('UPI_TRANSACTION_CHECK must be true or false.');
  }
  const flow = transactionCheck
    ? transactionCheck === 'true'
      ? 'screenshot'
      : 'paid_button'
    : String(env.UPI_PAYMENT_FLOW ?? 'screenshot').trim().toLowerCase() || 'screenshot';
  if (!FLOWS.includes(flow)) {
    throw new Error(`UPI_PAYMENT_FLOW must be one of: ${FLOWS.join(', ')}.`);
  }

  const config = {
    enabled,
    flow,
    payeeId: String(env.UPI_PAYEE_ID ?? '').trim(),
    payeeName: String(env.UPI_PAYEE_NAME ?? '').trim() || 'Society Maintenance',
    ttlSeconds: readInt(env, 'UPI_QR_TTL_SECONDS', 120, 30, 900),
    slotReleaseGraceSeconds: readInt(env, 'UPI_SLOT_RELEASE_GRACE_SECONDS', 180, 0, 1800),
    verifyDelaySeconds: readInt(env, 'UPI_VERIFY_DELAY_SECONDS', 60, 1, 3600),
    verifyRetrySchedule: readRetrySchedule(env),
    sessionCreateLimit: readInt(env, 'UPI_SESSION_CREATE_LIMIT', 5, 1, 50),
    sessionRateWindowSeconds: readInt(env, 'UPI_SESSION_RATE_WINDOW_SECONDS', 600, 1, 86400),
    nightlyMaxLookbackDays: readInt(env, 'UPI_NIGHTLY_MAX_LOOKBACK_DAYS', 14, 1, 365),
    cronApiKeyHash: crypto.createHash('sha256').update(cronApiKey).digest(),
    cronApiKeyConfigured: cronApiKey.length >= 32 && !/^(replace-|your-|change-me)/i.test(cronApiKey),
    // "Check transactions": read past bank credit alert emails and verify exact bank credits.
    emailCheckEnabled: String(env.UPI_EMAIL_CHECK_ENABLED ?? 'false').trim().toLowerCase() === 'true',
    bankEmailSender: String(env.UPI_BANK_EMAIL_SENDER ?? '').trim() || 'alerts@hdfcbank.bank.in',
    emailLookbackDays: readInt(env, 'UPI_EMAIL_LOOKBACK_DAYS', 30, 1, 365),
    emailMaxMessages: readInt(env, 'UPI_EMAIL_MAX_MESSAGES', 100, 10, 500),
    emailCacheSeconds: readInt(env, 'UPI_EMAIL_CACHE_SECONDS', 15, 0, 300),
    adminEmail: String(env.UPI_ADMIN_EMAIL ?? '').trim(),
    signingSecret: String(env.UPI_SIGNING_SECRET ?? env.JWT_ACCESS_SECRET ?? '').trim(),
    gmail: {
      clientId: String(env.GMAIL_CLIENT_ID ?? '').trim(),
      clientSecret: String(env.GMAIL_CLIENT_SECRET ?? '').trim(),
      refreshToken: String(env.GMAIL_REFRESH_TOKEN ?? '').trim()
    }
  };

  if (enabled && !VPA_PATTERN.test(config.payeeId)) {
    throw new Error('UPI_PAYEE_ID must be a valid UPI ID such as name@bank when UPI_PAYMENTS_ENABLED=true.');
  }
  if (enabled && !config.signingSecret) {
    throw new Error('UPI_SIGNING_SECRET (or JWT_ACCESS_SECRET) is required when UPI_PAYMENTS_ENABLED=true.');
  }
  if (enabled && !config.cronApiKeyConfigured) {
    throw new Error('UPI_CRON_API_KEY must contain at least 32 characters when UPI_PAYMENTS_ENABLED=true.');
  }
  if (enabled && !(config.gmail.clientId && config.gmail.clientSecret && config.gmail.refreshToken)) {
    throw new Error(
      'GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN are required when UPI_PAYMENTS_ENABLED=true for bank verification.'
    );
  }
  return Object.freeze(config);
}

export const upiConfig = loadUpiConfig();
