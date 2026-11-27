import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { resolveEmailConfig } from './config.js';

const TEMPLATE_DIRECTORY = fileURLToPath(new URL('./templates/', import.meta.url));

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function interpolate(template, values) {
  const withOptionalSections = template.replace(
    /{{#([a-zA-Z0-9_]+)}}([\s\S]*?){{\/\1}}/g,
    (_match, key, content) => values[key] ? content : ''
  );
  return withOptionalSections.replace(
    /{{\s*([a-zA-Z0-9_]+)\s*}}/g,
    (_match, key) => escapeHtml(values[key] ?? '')
  );
}

function htmlToText(html) {
  return html
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function renderEmail(config, event, payload) {
  const template = config.templates[event];
  if (!template) throw new Error(`No email template configured for ${event}.`);
  const htmlTemplate = readFileSync(path.join(TEMPLATE_DIRECTORY, template.file), 'utf8');
  const values = {
    ...payload,
    brandName: config.templatesConfig.brand.name,
    logoUrl: config.logoUrl ?? config.templatesConfig.brand.logoUrl ?? '',
    brandColour: config.brandColour ?? config.templatesConfig.brand.brandColour ?? config.templatesConfig.brand.colour ?? '#175cd3',
    footer: config.templatesConfig.footer,
    residentName: payload.residentName ?? payload.name ?? '',
    name: payload.name ?? payload.residentName ?? '',
    societyName: payload.societyName ?? '',
    month: payload.month ?? '',
    amount: payload.amount ?? '',
    utr: payload.utr ?? payload.reference ?? '',
    reference: payload.reference ?? payload.utr ?? '',
    receiptNo: payload.receiptNo ?? '',
    paidAt: payload.paidAt ?? payload.paymentDate ?? '',
    paymentDate: payload.paymentDate ?? payload.paidAt ?? '',
    pdfUrl: payload.pdfUrl ?? payload.receiptUrl ?? '',
    receiptUrl: payload.receiptUrl ?? payload.pdfUrl ?? ''
  };
  const html = interpolate(htmlTemplate, values);
  const subject = interpolate(template.subject, values).replace(/[\r\n]/g, ' ').trim();
  return { subject, html, text: htmlToText(html) };
}

async function sendWithApi(config, message) {
  if (typeof config.fetchImpl !== 'function') throw new Error('This Node.js runtime does not provide fetch().');
  const response = await config.fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(config.requestTimeoutMs)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Resend request failed (${response.status}): ${detail}`);
  }
}

function getSmtpTransport(config) {
  if (!config.smtpTransport) {
    const options = {
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure,
      auth: {
        user: config.smtpUser,
        pass: config.smtpPassword
      },
      connectionTimeout: config.requestTimeoutMs,
      greetingTimeout: config.requestTimeoutMs,
      socketTimeout: config.requestTimeoutMs
    };
    const factory = config.smtpTransportFactory ?? nodemailer.createTransport;
    config.smtpTransport = factory(options);
  }
  return config.smtpTransport;
}

async function sendWithSmtp(config, message) {
  await getSmtpTransport(config).sendMail(message);
}

async function sendEmail(config, message) {
  if (typeof config.sendEmail === 'function') return config.sendEmail(message);
  if (config.provider === 'smtp') return sendWithSmtp(config, message);
  return sendWithApi(config, message);
}

async function sendJob(prisma, config, job) {
  const now = new Date();
  const retryStatuses = ['PENDING', 'RETRY'];
  const staleBefore = new Date(now.getTime() - Math.max(config.requestTimeoutMs * 2, 60_000));
  const claim = await prisma.emailOutbox.updateMany({
    where: {
      id: job.id,
      attempts: job.attempts,
      OR: [
        { status: { in: retryStatuses }, nextAttemptAt: { lte: now } },
        { status: 'PROCESSING', updatedAt: { lte: staleBefore } }
      ]
    },
    data: { status: 'PROCESSING', updatedAt: now }
  });
  if (!claim.count) return false;

  try {
    const payload = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
    const event = payload.event;
    const rendered = renderEmail(config, event, payload);
    await sendEmail(config, {
      from: config.from,
      to: job.to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text
    });
    await prisma.emailOutbox.update({
      where: { id: job.id },
      data: { status: 'SENT', attempts: job.attempts + 1, lastError: null }
    });
  } catch (error) {
    const attempts = job.attempts + 1;
    const terminal = attempts >= config.maxAttempts;
    const delay = Math.min(config.baseDelayMs * (2 ** (attempts - 1)), config.maxDelayMs);
    await prisma.emailOutbox.update({
      where: { id: job.id },
      data: {
        status: terminal ? 'FAILED' : 'RETRY',
        attempts,
        nextAttemptAt: new Date(Date.now() + delay),
        lastError: String(error.message ?? error).slice(0, 1000)
      }
    });
    console.error(`Email delivery failed for outbox item ${job.id}: ${error.message}`);
  }
  return true;
}

export async function startEmailWorker({ prisma, config = {} }) {
  if (!prisma?.emailOutbox) throw new Error('startEmailWorker requires Prisma EmailOutbox.');
  const resolved = config.templates ? config : resolveEmailConfig(config);
  let stopped = false;
  let scheduled = null;
  let running = false;

  const runOnce = async () => {
    if (running) return 0;
    running = true;
    try {
      const now = new Date();
      const jobs = await prisma.emailOutbox.findMany({
        where: {
          OR: [
            { status: { in: ['PENDING', 'RETRY'] }, nextAttemptAt: { lte: now } },
            { status: 'PROCESSING', updatedAt: { lte: new Date(now.getTime() - Math.max(resolved.requestTimeoutMs * 2, 60_000)) } }
          ]
        },
        orderBy: { createdAt: 'asc' },
        take: resolved.batchSize
      });
      let processed = 0;
      for (const job of jobs) {
        if (await sendJob(prisma, resolved, job)) processed += 1;
      }
      return processed;
    } finally {
      running = false;
    }
  };

  const schedule = () => {
    if (stopped) return;
    scheduled = setTimeout(async () => {
      try {
        await runOnce();
      } catch (error) {
        console.error(`Email worker iteration failed: ${error.message}`);
      }
      schedule();
    }, resolved.pollIntervalMs);
    scheduled.unref?.();
  };

  schedule();
  return {
    runOnce,
    stop() {
      stopped = true;
      if (scheduled) clearTimeout(scheduled);
      resolved.smtpTransport?.close?.();
    }
  };
}
