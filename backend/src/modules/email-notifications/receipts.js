import { createHmac, timingSafeEqual } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { Router } from 'express';
import { PAYMENT_METHOD_TO_UI } from '../../lib/mappings.js';
import { resolveEmailConfig } from './config.js';
import { drawReceipt } from './receiptPdf.js';

function signatureFor(secret, receiptNo, userId, expiry) {
  return createHmac('sha256', secret)
    .update(`${receiptNo}|${userId}|${expiry}`)
    .digest('hex');
}

export function createReceiptLink(config, receiptNo, userId, now = Date.now()) {
  if (!config.receiptSecret || !config.receiptBaseUrl) {
    throw new Error('Receipt links require EMAIL_RECEIPT_SECRET and EMAIL_RECEIPT_BASE_URL.');
  }
  const expiry = Math.floor(now / 1000) + config.receiptTtlSeconds;
  const signature = signatureFor(config.receiptSecret, receiptNo, userId, expiry);
  const url = new URL(`${config.receiptBaseUrl}/receipts/${encodeURIComponent(receiptNo)}`);
  url.searchParams.set('userId', userId);
  url.searchParams.set('expires', String(expiry));
  url.searchParams.set('signature', signature);
  return url.toString();
}

function validSignature(config, receiptNo, userId, expiry, signature, now = Date.now()) {
  if (!receiptNo || !userId || !/^\d+$/.test(String(expiry)) || !/^[a-f0-9]{64}$/i.test(signature ?? '')) {
    return false;
  }
  const expirySeconds = Number(expiry);
  if (!Number.isSafeInteger(expirySeconds) || expirySeconds <= Math.floor(now / 1000)) return false;
  const expected = Buffer.from(signatureFor(config.receiptSecret, receiptNo, userId, expirySeconds), 'hex');
  const supplied = Buffer.from(signature, 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function findReceiptRecords(prisma, receiptNo) {
  const [payment, bill] = await Promise.all([
    prisma.maintenancePayment?.findUnique
      ? prisma.maintenancePayment.findUnique({ where: { receiptNo } })
      : null,
    prisma.maintenanceBill?.findUnique
      ? prisma.maintenanceBill.findUnique({ where: { receiptNo } })
      : null
  ]);
  return { payment, bill };
}

export function createReceiptPdfRouter({ prisma, config = {} }) {
  if (!prisma) throw new Error('createReceiptPdfRouter requires a Prisma client.');
  const resolved = config.templates ? config : resolveEmailConfig({
    ...config,
    validateTransport: false,
    validateReceipts: true
  });
  const router = Router();

  router.get('/receipts/:receiptNo', async (req, res) => {
    const { receiptNo } = req.params;
    const { userId, expires, signature } = req.query;
    if (!validSignature(resolved, receiptNo, userId, expires, signature)) {
      return res.status(403).json({ error: 'Receipt link is invalid or expired.' });
    }

    try {
      const { payment, bill } = await findReceiptRecords(prisma, receiptNo);
      const expectedUserId = payment?.userId ?? bill?.userId;
      if (!payment && !bill) return res.status(404).json({ error: 'Receipt not found.' });
      if (expectedUserId !== userId) return res.status(403).json({ error: 'Receipt link is invalid or expired.' });

      const user = await prisma.user.findUnique({ where: { id: expectedUserId } });
      if (!user) return res.status(404).json({ error: 'Receipt owner not found.' });
      const societyId = payment?.societyId ?? bill?.societyId;
      const society = societyId
        ? await prisma.society.findUnique({ where: { id: societyId } })
        : null;

      const record = payment ?? bill;
      const doc = new PDFDocument({ size: 'A4', margin: 0 });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="receipt-${receiptNo.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf"`
      );
      doc.pipe(res);
      drawReceipt(doc, {
        receiptNo,
        month: record.month,
        amount: record.amount,
        paidAt: record.paidAt ?? record.paymentDate ?? record.createdAt,
        method: PAYMENT_METHOD_TO_UI[payment?.method ?? bill?.paymentMethod] ?? '',
        reference: payment?.reference || bill?.paymentReference || '',
        notes: payment?.notes || bill?.paymentNotes || '',
        acceptedBy: bill?.paymentAcceptedByName || '',
        residentName: user.name,
        apartment: user.apartment,
        email: user.email,
        societyName: society?.name,
        address: society?.address
      });
      doc.end();
    } catch (error) {
      console.error(`Unable to generate receipt ${receiptNo}: ${error.message}`);
      if (!res.headersSent) res.status(500).json({ error: 'Unable to generate receipt.' });
    }
  });

  return router;
}

export const receiptSignature = signatureFor;