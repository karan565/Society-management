import crypto from 'node:crypto';

import { AppError } from '../../lib/http.js';
import { maintenanceAmountForMonth } from '../../services/billing.js';
import { createAuthTag } from './sign.js';
import { claimSlot } from './matching.js';
import {
  TRANSACTION_ID_PATTERN,
  buildUpiLink,
  formatPaise,
  normalizeTransactionId,
  toPaise
} from './utils.js';

const monthOf = (date) => date.toISOString().slice(0, 7);
const dateOnly = (date) => date.toISOString().slice(0, 10);
const PAYMENT_METHOD = 'UPI';
const UPI_SLOT_COUNT = 100;

async function defaultQrGenerator(text) {
  const qrcode = await import('qrcode');
  return (qrcode.default ?? qrcode).toDataURL(text, { errorCorrectionLevel: 'M', margin: 2, width: 320 });
}

export function createUpiService({ config, prisma, now = Date.now, generateQr = defaultQrGenerator, createReceiptLink }) {
  const publicSession = (session) => ({
    sessionId: session.id,
    month: session.month,
    billId: session.billId,
    baseAmount: Number(formatPaise(session.basePaise)),
    amount: Number(formatPaise(session.totalPaise)),
    uniquePaise: session.slot,
    upiLink: session.upiLink,
    upiLinkNoTr: session.upiLinkNoTr,
    qrDataUrl: session.qrDataUrl,
    flow: session.flow,
    status: session.status.toLowerCase(),
    expiresAt: session.expiresAt.toISOString(),
    ttlSeconds: config.ttlSeconds,
    expiresInMs: Math.max(0, session.expiresAt.getTime() - now()),
    verifyAt: session.verifyAt?.toISOString(),
    attempts: session.attempts,
    receiptNo: session.payment?.receiptNo,
    receiptUrl:
      session.status === 'VERIFIED' && session.payment && createReceiptLink
        ? createReceiptLink({ receiptNo: session.payment.receiptNo, userId: session.userId })
        : undefined,
    reviewReason: session.reviewReason || undefined
  });

  async function initialize() {
    if (!config.enabled) return;
    await prisma.upiSlot.createMany({
      data: Array.from({ length: UPI_SLOT_COUNT }, (_, slot) => ({ payeeUpiId: config.payeeId, slot })),
      skipDuplicates: true
    });
    await expireSessions();
  }

  async function ensureQr(session) {
    if (session.qrDataUrl) return session;
    const qrDataUrl = await generateQr(session.upiLink);
    return prisma.upiPaymentSession.update({
      where: { id: session.id },
      data: { qrDataUrl }
    });
  }

  async function createSession({ user, societyId, month }) {
    const nowDate = new Date(now());
    const [society, resident] = await Promise.all([
      prisma.society.findUnique({ where: { id: societyId }, include: { maintenanceOverrides: true } }),
      prisma.user.findFirst({ where: { id: user.id, societyId, role: 'RESIDENT' } })
    ]);
    if (!society) throw new AppError(404, 'The society could not be found.', 'SOCIETY_NOT_FOUND');
    if (!resident) throw new AppError(404, 'The resident could not be found in this society.', 'RESIDENT_NOT_FOUND');

    const currentMonth = monthOf(nowDate);
    const startMonth = [monthOf(society.createdAt), monthOf(resident.createdAt)].sort().pop();
    if (month < startMonth || month > currentMonth) {
      throw new AppError(400, 'This maintenance month is outside your active billing period.', 'INVALID_BILLING_MONTH');
    }

    const scheduledBasePaise = toPaise(maintenanceAmountForMonth(society, month));
    let session;
    try {
      session = await prisma.$transaction(
        async (tx) => {
          await tx.upiPaymentSession.updateMany({
            where: { userId: user.id, societyId, status: 'ACTIVE', expiresAt: { lte: nowDate } },
            data: { status: 'EXPIRED' }
          });

          const billKey = { societyId_userId_month: { societyId, userId: user.id, month } };
          let bill = await tx.maintenanceBill.findUnique({ where: billKey, include: { paymentRequest: true } });
          if (!bill) {
            bill = await tx.maintenanceBill.create({
              data: {
                societyId,
                userId: user.id,
                month,
                amount: formatPaise(scheduledBasePaise),
                dueDate: new Date(`${month}-10T00:00:00.000Z`)
              },
              include: { paymentRequest: true }
            });
          }
          if (bill.status === 'PAID') throw new AppError(409, 'This maintenance month is already paid.', 'BILL_ALREADY_PAID');
          const live = await tx.upiPaymentSession.findFirst({
            where: { userId: user.id, billId: bill.id, status: { in: ['ACTIVE', 'SUBMITTED', 'UNVERIFIED'] } },
            include: { payment: true, paymentRequest: true },
            orderBy: { createdAt: 'desc' }
          });
          const staleActive = live?.status === 'ACTIVE' && live.basePaise !== scheduledBasePaise;
          if (staleActive) {
            await tx.upiPaymentSession.update({ where: { id: live.id }, data: { status: 'EXPIRED' } });
          }
          if (
            live &&
            (live.status === 'SUBMITTED' ||
              (live.status === 'UNVERIFIED' && live.paymentRequest?.status === 'PENDING') ||
              (live.status === 'ACTIVE' && live.expiresAt > nowDate))
          ) {
            return live;
          }
          if (bill.paymentRequest?.status === 'PENDING') {
            throw new AppError(409, 'A payment request for this month is already awaiting review.', 'REQUEST_PENDING');
          }
          // Price from the current maintenance schedule, not the stored row.
          // Paid / request-pending bills were rejected above, so syncing is safe.
          const basePaise = scheduledBasePaise;
          if (toPaise(bill.amount) !== basePaise) {
            await tx.maintenanceBill.update({ where: { id: bill.id }, data: { amount: formatPaise(basePaise) } });
          }

          const rateWindowStart = new Date(nowDate.getTime() - config.sessionRateWindowSeconds * 1000);
          const recentSessions = await tx.upiPaymentSession.count({
            where: { userId: user.id, createdAt: { gte: rateWindowStart } }
          });
          if (recentSessions >= config.sessionCreateLimit) {
            throw new AppError(429, 'Too many UPI QR requests. Please wait a few minutes before trying again.', 'UPI_SESSION_RATE_LIMITED');
          }

          const id = crypto.randomUUID();
          const expiresAt = new Date(nowDate.getTime() + config.ttlSeconds * 1000);
          const releaseAt = new Date(expiresAt.getTime() + config.slotReleaseGraceSeconds * 1000);
          const reference = `MNT${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
          const claim = async () => {
            const rows = await tx.$queryRaw`
            UPDATE "UpiSlot"
            SET "sessionId" = ${id}::uuid, "reservedUntil" = ${releaseAt}
            WHERE "id" = (
              SELECT "id" FROM "UpiSlot"
              WHERE "payeeUpiId" = ${config.payeeId}
                AND (
                  "sessionId" IS NULL
                  OR (
                    "reservedUntil" <= ${nowDate}
                    AND NOT EXISTS (
                      SELECT 1 FROM "UpiPaymentSession" AS payment_session
                      WHERE payment_session."id" = "UpiSlot"."sessionId"
                        AND payment_session."status" IN ('SUBMITTED', 'VERIFIED', 'UNVERIFIED')
                    )
                  )
                )
              ORDER BY random()
              LIMIT 1
              FOR UPDATE SKIP LOCKED
            )
            RETURNING "slot"
          `;
            return rows[0]?.slot;
          };
          const slot = await claimSlot(claim);
          const totalPaise = basePaise + slot;
          const upiLink = buildUpiLink({
            payeeId: config.payeeId,
            payeeName: config.payeeName,
            amountPaise: totalPaise,
            note: `Maintenance ${month}`,
            reference
          });
          const upiLinkNoTr = buildUpiLink({
            payeeId: config.payeeId,
            payeeName: config.payeeName,
            amountPaise: totalPaise,
            note: `Maintenance ${month}`,
            reference,
            includeReference: false
          });
          return tx.upiPaymentSession.create({
            data: {
              id,
              societyId,
              userId: user.id,
              billId: bill.id,
              payeeUpiId: config.payeeId,
              month,
              basePaise,
              totalPaise,
              slot,
              flow: config.flow,
              upiLink,
              upiLinkNoTr,
              qrDataUrl: '',
              status: 'ACTIVE',
              expiresAt,
              releaseAt
            },
            include: { payment: true }
          });
        },
        { isolationLevel: 'Serializable' }
      );
    } catch (error) {
      if (error?.code !== 'P2002' && error?.code !== 'P2034') throw error;
      const existing = await prisma.upiPaymentSession.findFirst({
        where: {
          userId: user.id,
          bill: { is: { societyId, month } },
          status: { in: ['ACTIVE', 'SUBMITTED', 'UNVERIFIED'] }
        },
        include: { payment: true, paymentRequest: true },
        orderBy: { createdAt: 'desc' }
      });
      if (
        !existing ||
        (existing.status === 'ACTIVE' && existing.expiresAt <= nowDate) ||
        (existing.status === 'UNVERIFIED' && existing.paymentRequest?.status !== 'PENDING')
      ) {
        throw error;
      }
      session = existing;
    }

    return publicSession(await ensureQr(session));
  }

  async function getSession({ user, societyId, sessionId }) {
    let session = await prisma.upiPaymentSession.findFirst({
      where: { id: sessionId, userId: user.id, societyId },
      include: { payment: true }
    });
    if (!session) throw new AppError(404, 'This UPI payment session was not found.', 'UPI_SESSION_NOT_FOUND');
    if (session.status === 'ACTIVE' && session.expiresAt.getTime() <= now()) {
      session = await prisma.upiPaymentSession.update({
        where: { id: session.id },
        data: { status: 'EXPIRED' },
        include: { payment: true }
      });
    }
    return publicSession(session);
  }

  async function submit({ user, societyId, sessionId, body }) {
    const requestTime = new Date(now());
    const expiredSession = await prisma.upiPaymentSession.findFirst({
      where: { id: sessionId, userId: user.id, societyId, status: 'ACTIVE', expiresAt: { lte: requestTime } },
      select: { id: true }
    });
    if (expiredSession) {
      await prisma.upiPaymentSession.update({ where: { id: expiredSession.id }, data: { status: 'EXPIRED' } });
      throw new AppError(410, 'This UPI QR has expired. Generate a new QR to pay.', 'UPI_SESSION_EXPIRED');
    }
    try {
      return await prisma.$transaction(
        async (tx) => {
          const session = await tx.upiPaymentSession.findFirst({
            where: { id: sessionId, userId: user.id, societyId },
            include: { bill: { include: { paymentRequest: true } } }
          });
          if (!session) throw new AppError(404, 'This UPI payment session was not found. Please generate a new QR.', 'UPI_SESSION_NOT_FOUND');
          if (session.status !== 'ACTIVE') {
            if (session.status === 'SUBMITTED' || session.status === 'UNVERIFIED' || session.status === 'VERIFIED') {
              return { submitted: true, status: session.status.toLowerCase() };
            }
            throw new AppError(410, 'This UPI QR has expired. Generate a new QR to pay.', 'UPI_SESSION_EXPIRED');
          }
          const submittedAt = new Date(now());
          if (session.expiresAt <= submittedAt) {
            throw new AppError(410, 'This UPI QR has expired. Generate a new QR to pay.', 'UPI_SESSION_EXPIRED');
          }
          if (session.bill.status === 'PAID') throw new AppError(409, 'This maintenance bill is already paid.', 'BILL_ALREADY_PAID');
          if (session.bill.paymentRequest?.status === 'PENDING') {
            throw new AppError(409, 'A payment request for this month is already awaiting review.', 'REQUEST_PENDING');
          }

          let reference;
          let notes;
          let transactionId = null;
          if (session.flow === 'screenshot') {
            transactionId = normalizeTransactionId(body.transactionId);
            if (!TRANSACTION_ID_PATTERN.test(transactionId)) {
              throw new AppError(400, 'Enter a valid UPI transaction ID (12–35 letters/digits).', 'INVALID_TRANSACTION_ID');
            }
            const [payment, request, priorSession] = await Promise.all([
              tx.maintenancePayment.findFirst({
                where: { reference: { equals: transactionId, mode: 'insensitive' }, status: 'RECORDED' },
                select: { id: true }
              }),
              tx.paymentRequest.findFirst({
                where: { reference: { equals: transactionId, mode: 'insensitive' }, status: 'PENDING' },
                select: { id: true }
              }),
              tx.upiPaymentSession.findFirst({
                where: { id: { not: session.id }, transactionId: { equals: transactionId, mode: 'insensitive' } },
                select: { id: true }
              })
            ]);
            if (payment || request || priorSession) {
              throw new AppError(409, 'This transaction ID has already been submitted.', 'TRANSACTION_ID_USED');
            }
            reference = transactionId;
            notes = `UPI QR payment expected Rs.${formatPaise(session.totalPaise)}.`;
          } else {
            if (toPaise(body.amountPaid) !== session.totalPaise) {
              throw new AppError(400, `The amount paid must be exactly Rs.${formatPaise(session.totalPaise)}.`, 'AMOUNT_MISMATCH');
            }
            reference = `UPI-SELF-${formatPaise(session.totalPaise)}`;
            notes =
              `Resident confirmed UPI QR payment expected Rs.${formatPaise(session.totalPaise)} ` +
              `(maintenance bill Rs.${formatPaise(session.basePaise)} plus unique paise).`;
          }
          notes = `${notes} ${createAuthTag(config.signingSecret, {
            userId: session.userId,
            societyId: session.societyId,
            month: session.month,
            totalPaise: session.totalPaise
          })}`;

          const paymentRequest = await tx.paymentRequest.upsert({
            where: { billId: session.billId },
            create: {
              billId: session.billId,
              method: PAYMENT_METHOD,
              paymentDate: new Date(`${dateOnly(submittedAt)}T00:00:00.000Z`),
              reference,
              notes,
              status: 'PENDING',
              submittedById: user.id,
              submittedAt
            },
            update: {
              method: PAYMENT_METHOD,
              paymentDate: new Date(`${dateOnly(submittedAt)}T00:00:00.000Z`),
              reference,
              notes,
              status: 'PENDING',
              submittedById: user.id,
              submittedAt,
              reviewedById: null,
              reviewedAt: null
            }
          });
          await tx.upiPaymentSession.update({
            where: { id: session.id },
            data: {
              status: 'SUBMITTED',
              transactionId,
              submittedAt,
              paymentRequestId: paymentRequest.id,
              verifyAt: new Date(submittedAt.getTime() + config.verifyDelaySeconds * 1000),
              attempts: 0
            }
          });
          return {
            submitted: true,
            status: 'submitted',
            verifyAt: new Date(submittedAt.getTime() + config.verifyDelaySeconds * 1000).toISOString()
          };
        },
        { isolationLevel: 'Serializable' }
      );
    } catch (error) {
      if (error?.code === 'P2002' && sessionId) {
        throw new AppError(409, 'This transaction ID has already been submitted.', 'TRANSACTION_ID_USED');
      }
      throw error;
    }
  }

  async function expireSessions() {
    const nowDate = new Date(now());
    // UPI QR codes cannot be revoked inside payer apps; expiry is enforced by the API and UI.
    await prisma.$transaction(async (tx) => {
      await tx.upiPaymentSession.updateMany({
        where: { status: 'ACTIVE', expiresAt: { lte: nowDate } },
        data: { status: 'EXPIRED' }
      });
      await tx.$executeRaw`
        UPDATE "UpiSlot" AS slot
        SET "sessionId" = NULL, "reservedUntil" = NULL
        WHERE slot."reservedUntil" <= ${nowDate}
          AND NOT EXISTS (
            SELECT 1 FROM "UpiPaymentSession" AS payment_session
            WHERE payment_session."id" = slot."sessionId"
              AND payment_session."status" IN ('SUBMITTED', 'VERIFIED', 'UNVERIFIED')
          )
      `;
    });
  }

  return {
    initialize,
    publicConfig: () => ({
      enabled: config.enabled,
      flow: config.flow,
      ttlSeconds: config.ttlSeconds,
      emailCheck: config.enabled && config.emailCheckEnabled
    }),
    createSession,
    getSession,
    submit,
    expireSessions,
    setReceiptLinkFactory(factory) {
      createReceiptLink = factory;
    }
  };
}
