import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const EVENTS = [
  'payment_verified',
  'payment_under_review',
  'payment_not_found'
];

const TEMPLATE_ENV = {
  payment_verified: 'EMAIL_TEMPLATE_PAYMENT_VERIFIED',
  payment_under_review: 'EMAIL_TEMPLATE_PAYMENT_UNDER_REVIEW',
  payment_not_found: 'EMAIL_TEMPLATE_PAYMENT_NOT_FOUND'
};

const DEFAULT_TEMPLATES_PATH = fileURLToPath(
  new URL('./templates/templates.config.json', import.meta.url)
);

function positiveNumber(value, name, fallback) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number.`);
  }
  return parsed;
}

function booleanValue(value, name, fallback = false) {
  if (value === undefined || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (String(value).toLowerCase() === 'true') return true;
  if (String(value).toLowerCase() === 'false') return false;
  throw new Error(`${name} must be "true" or "false".`);
}

function readTemplatesConfig(config) {
  if (config.templatesConfig) return config.templatesConfig;
  const file = config.templatesConfigPath ?? DEFAULT_TEMPLATES_PATH;

  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Unable to load email templates configuration at "${file}": ${error.message}`);
  }
}

export function resolveEmailConfig(overrides = {}) {
  const env = overrides.env ?? process.env;
  const templatesConfig = readTemplatesConfig(overrides);
  const requestedProvider = String(overrides.provider ?? env.EMAIL_PROVIDER ?? 'api').toLowerCase();
  const provider = requestedProvider === 'resend' ? 'api' : requestedProvider;
  const from = overrides.from ?? env.EMAIL_FROM ?? '';
  const apiKey = overrides.apiKey ?? overrides.resendApiKey ?? env.EMAIL_API_KEY ?? env.RESEND_API_KEY ?? '';
  // Gmail API sender: needs a refresh token granted the gmail.send scope (separate from the read-only bank-email token).
  const gmail = {
    clientId: overrides.gmailClientId ?? env.GMAIL_CLIENT_ID ?? '',
    clientSecret: overrides.gmailClientSecret ?? env.GMAIL_CLIENT_SECRET ?? '',
    refreshToken: overrides.gmailSendRefreshToken ?? env.GMAIL_SEND_REFRESH_TOKEN ?? ''
  };
  const smtpHost = overrides.smtpHost ?? env.SMTP_HOST ?? '';
  const smtpPortValue = overrides.smtpPort ?? env.SMTP_PORT;
  const smtpPort = positiveNumber(smtpPortValue, 'SMTP_PORT', 587);
  if (!Number.isInteger(smtpPort) || smtpPort > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }
  const smtpSecure = booleanValue(
    overrides.smtpSecure ?? env.SMTP_SECURE,
    'SMTP_SECURE',
    false
  );
  const smtpUser = overrides.smtpUser ?? env.SMTP_USER ?? '';
  const smtpPassword = overrides.smtpPassword ?? env.SMTP_PASSWORD ?? '';
  const receiptSecret = overrides.receiptSecret ?? env.EMAIL_RECEIPT_SECRET ?? '';
  const receiptBaseUrl = overrides.receiptBaseUrl ?? env.EMAIL_RECEIPT_BASE_URL ?? '';
  const logoUrl = overrides.logoUrl ?? env.EMAIL_LOGO_URL ?? templatesConfig.brand?.logoUrl ?? '';
  const brandColour =
    overrides.brandColour ??
    env.EMAIL_BRAND_COLOUR ??
    templatesConfig.brand?.brandColour ??
    templatesConfig.brand?.colour ??
    '#175cd3';
  const receiptTtlDaysValue = overrides.receiptTtlDays ?? env.EMAIL_PDF_LINK_TTL_DAYS;
  const receiptTtlDays = positiveNumber(receiptTtlDaysValue, 'EMAIL_PDF_LINK_TTL_DAYS', 30);
  if (!Number.isInteger(receiptTtlDays) || receiptTtlDays > 3650) {
    throw new Error('EMAIL_PDF_LINK_TTL_DAYS must be a whole number from 1 to 3650.');
  }
  const receiptTtlSeconds = overrides.receiptTtlSeconds ?? (env.EMAIL_RECEIPT_TTL_SECONDS
    ? positiveNumber(env.EMAIL_RECEIPT_TTL_SECONDS, 'EMAIL_RECEIPT_TTL_SECONDS', 30 * 24 * 60 * 60)
    : receiptTtlDays * 24 * 60 * 60);

  if (!['smtp', 'api', 'gmail'].includes(provider)) {
    throw new Error('EMAIL_PROVIDER must be "smtp", "api" or "gmail" ("resend" is accepted as an alias for "api").');
  }
  if (!templatesConfig.brand?.name || typeof templatesConfig.brand.name !== 'string') {
    throw new Error('Email templates configuration must define brand.name.');
  }
  if (typeof templatesConfig.footer !== 'string') {
    throw new Error('Email templates configuration must define a footer string.');
  }
  if (!/^#[a-f0-9]{3}(?:[a-f0-9]{3}|[a-f0-9]{5})?$/i.test(brandColour)) {
    throw new Error('Email brand colour must be a 3, 6, or 8 digit hexadecimal CSS colour.');
  }
  if (logoUrl) {
    try {
      if (new URL(logoUrl).protocol !== 'https:') throw new Error();
    } catch {
      throw new Error('Email logo URL must be an absolute https URL.');
    }
  }

  const templates = {};
  for (const event of EVENTS) {
    const envName = TEMPLATE_ENV[event];
    const name = overrides.templateNames?.[event] ?? env[envName] ?? 'classic';
    if (typeof name !== 'string' || !/^[a-z0-9_-]+$/i.test(name)) {
      throw new Error(`${envName} must contain only letters, numbers, "_" or "-".`);
    }

    const definition = templatesConfig.templates?.[event]?.[name];
    if (!definition || typeof definition.file !== 'string' || typeof definition.subject !== 'string') {
      throw new Error(`${envName} selects unknown template "${name}" for ${event}.`);
    }
    if (path.basename(definition.file) !== definition.file || !definition.file.endsWith('.html')) {
      throw new Error(`Template file for ${event} must be a local .html filename.`);
    }
    templates[event] = { name, ...definition };
  }

  if (overrides.validateTransport !== false && !overrides.sendEmail) {
    const missing = [];
    if (!from) missing.push('EMAIL_FROM');
    if (provider === 'api' && !apiKey) missing.push('EMAIL_API_KEY (or RESEND_API_KEY)');
    if (provider === 'gmail') {
      if (!gmail.clientId) missing.push('GMAIL_CLIENT_ID');
      if (!gmail.clientSecret) missing.push('GMAIL_CLIENT_SECRET');
      if (!gmail.refreshToken) missing.push('GMAIL_SEND_REFRESH_TOKEN');
    }
    if (provider === 'smtp') {
      if (!smtpHost) missing.push('SMTP_HOST');
      if (smtpPortValue === undefined || smtpPortValue === '') missing.push('SMTP_PORT');
      if (
        (env.SMTP_SECURE === undefined || env.SMTP_SECURE === '') &&
        overrides.smtpSecure === undefined
      ) missing.push('SMTP_SECURE');
      if (!smtpUser) missing.push('SMTP_USER');
      if (!smtpPassword) missing.push('SMTP_PASSWORD');
    }
    if (missing.length) {
      throw new Error(`Email configuration is missing required environment variable(s): ${missing.join(', ')}.`);
    }
  }

  if (overrides.validateReceipts !== false) {
    const missing = [];
    if (receiptSecret.length < 32) missing.push('EMAIL_RECEIPT_SECRET (at least 32 characters)');
    if (!receiptBaseUrl) missing.push('EMAIL_RECEIPT_BASE_URL');
    if (missing.length) {
      throw new Error(`Receipt configuration is missing required environment variable(s): ${missing.join(', ')}.`);
    }
    try {
      const base = new URL(receiptBaseUrl);
      if (!['http:', 'https:'].includes(base.protocol)) throw new Error();
    } catch {
      throw new Error('EMAIL_RECEIPT_BASE_URL must be an absolute http(s) URL.');
    }
  }

  return {
    ...overrides,
    provider,
    from,
    apiKey,
    resendApiKey: apiKey,
    gmail,
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser,
    smtpPassword,
    smtpTransportFactory: overrides.smtpTransportFactory,
    logoUrl,
    brandColour,
    receiptSecret,
    receiptBaseUrl: receiptBaseUrl.replace(/\/+$/, ''),
    receiptTtlSeconds,
    templatesConfig,
    templates,
    pollIntervalMs: positiveNumber(
      overrides.pollIntervalMs ?? env.EMAIL_WORKER_POLL_INTERVAL_MS,
      'EMAIL_WORKER_POLL_INTERVAL_MS',
      5000
    ),
    batchSize: positiveNumber(
      overrides.batchSize ?? env.EMAIL_WORKER_BATCH_SIZE,
      'EMAIL_WORKER_BATCH_SIZE',
      10
    ),
    maxAttempts: positiveNumber(
      overrides.maxAttempts ?? env.EMAIL_WORKER_MAX_ATTEMPTS,
      'EMAIL_WORKER_MAX_ATTEMPTS',
      8
    ),
    baseDelayMs: positiveNumber(
      overrides.baseDelayMs ?? env.EMAIL_WORKER_BASE_DELAY_MS,
      'EMAIL_WORKER_BASE_DELAY_MS',
      30_000
    ),
    maxDelayMs: positiveNumber(
      overrides.maxDelayMs ?? env.EMAIL_WORKER_MAX_DELAY_MS,
      'EMAIL_WORKER_MAX_DELAY_MS',
      6 * 60 * 60 * 1000
    ),
    requestTimeoutMs: positiveNumber(
      overrides.requestTimeoutMs ?? env.EMAIL_REQUEST_TIMEOUT_MS,
      'EMAIL_REQUEST_TIMEOUT_MS',
      15_000
    ),
    fetchImpl: overrides.fetchImpl ?? globalThis.fetch
  };
}

export const emailEvents = Object.freeze([...EVENTS]);
export const templateEnvironmentNames = Object.freeze({ ...TEMPLATE_ENV });
