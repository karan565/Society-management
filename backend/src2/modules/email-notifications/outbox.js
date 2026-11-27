import { createHash } from 'node:crypto';
import { resolveEmailConfig } from './config.js';
import { createReceiptLink } from './receipts.js';

function toPlain(value) {
  if (value === undefined || value === null) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && typeof value.toString === 'function') return value.toString();
  return String(value);
}

async function getDetails(prisma, event, details) {
  let payment = null;
  let bill = null;

  if (details.paymentId && prisma.maintenancePayment?.findUnique) {
    payment = await prisma.maintenancePayment.findUnique({ where: { id: details.paymentId } });
  } else if (details.receiptNo && prisma.maintenancePayment?.findUnique) {
    payment = await prisma.maintenancePayment.findUnique({ where: { receiptNo: details.receiptNo } });
  }

  const billId = details.billId ?? payment?.billId;
  if (billId && prisma.maintenanceBill?.findUnique) {
    bill = await prisma.maintenanceBill.findUnique({ where: { id: billId } });
  } else if (details.receiptNo && prisma.maintenanceBill?.findUnique) {
    bill = await prisma.maintenanceBill.findUnique({ where: { receiptNo: details.receiptNo } });
  }

  const userId = details.userId ?? payment?.userId ?? bill?.userId;
  let user = null;
  if (userId && prisma.user?.findUnique) {
    user = await prisma.user.findUnique({ where: { id: userId } });
  }

  const record = payment ?? bill ?? {};
  const receiptNo = details.receiptNo ?? payment?.receiptNo ?? bill?.receiptNo ?? null;
  const email = details.to ?? details.email ?? user?.email;
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    throw new Error('A valid recipient email is required, either in details.email or the linked user record.');
  }

  const data = {
    event,
    residentName: toPlain(details.residentName ?? details.name ?? user?.name ?? 'Resident'),
    email,
    userId: toPlain(userId),
    societyName: toPlain(details.societyName ?? details.society?.name ?? ''),
    month: toPlain(details.month ?? record.month),
    amount: toPlain(details.amount ?? record.amount),
    receiptNo: toPlain(receiptNo),
    paidAt: toPlain(details.paidAt ?? details.paymentDate ?? record.paidAt ?? record.paymentDate),
    method: toPlain(details.method ?? record.method ?? record.paymentMethod),
    utr: toPlain(details.utr ?? details.reference ?? record.reference ?? record.paymentReference),
    status: toPlain(details.status ?? record.status),
    message: toPlain(details.message ?? '')
  };
  data.name = data.residentName;
  data.paymentDate = data.paidAt;
  data.reference = data.utr;

  if (event === 'payment_verified') {
    if (!receiptNo || !userId) {
      throw new Error('Verified-payment notifications require a receiptNo and userId.');
    }
    const config = resolveEmailConfig({
      validateTransport: false,
      validateReceipts: false
    });
    if (!config.receiptSecret || !config.receiptBaseUrl) {
      throw new Error('Verified-payment email requires EMAIL_RECEIPT_SECRET and EMAIL_RECEIPT_BASE_URL.');
    }
    data.pdfUrl = createReceiptLink(config, receiptNo, toPlain(userId));
  } else {
    data.pdfUrl = details.pdfUrl ? toPlain(details.pdfUrl) : '';
  }
  data.receiptUrl = data.pdfUrl;

  return { email, data, receiptNo, userId };
}

function getDedupeKey(event, details, receiptNo, userId) {
  const identity =
    receiptNo ||
    details.paymentId ||
    details.billId ||
    details.requestId ||
    details.sessionId ||
    details.id ||
    details.reference ||
    `${userId ?? details.email ?? details.to ?? 'unknown'}:${details.month ?? ''}`;
  const digest = createHash('sha256').update(`${event}|${identity}`).digest('hex');
  return `${event}:${digest}`;
}

export async function queuePaymentEvent(prisma, event, details = {}) {
  try {
    if (!prisma?.emailOutbox?.create) throw new Error('Prisma EmailOutbox model is unavailable.');
    if (!['payment_verified', 'payment_under_review', 'payment_not_found'].includes(event)) {
      throw new Error(`Unsupported payment notification event "${event}".`);
    }
    const resolved = await getDetails(prisma, event, details);
    const dedupeKey = getDedupeKey(event, details, resolved.receiptNo, resolved.userId);
    try {
      return await prisma.emailOutbox.create({
        data: {
          to: resolved.email,
          template: resolveEmailConfig({
            validateTransport: false,
            validateReceipts: false
          }).templates[event].name,
          payload: resolved.data,
          status: 'PENDING',
          attempts: 0,
          nextAttemptAt: new Date(),
          dedupeKey
        }
      });
    } catch (error) {
      if (error.code === 'P2002' && prisma.emailOutbox.findUnique) {
        return await prisma.emailOutbox.findUnique({ where: { dedupeKey } });
      }
      throw error;
    }
  } catch (error) {
    console.error(`Unable to queue ${event} email notification: ${error.message}`);
    return { queued: false, error: error.message };
  }
}
