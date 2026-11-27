import crypto from 'node:crypto';

import { AppError } from '../../lib/http.js';
import { writeAudit } from '../../lib/audit.js';
import { recordBillPayment } from '../../services/billing.js';
import { computeNightlyWindow, matchBankCredit, nextVerificationAttempt } from './matching.js';
import { formatPaise } from './utils.js';

const SYSTEM_ACTOR = Object.freeze({ id: null, name: 'Auto-verified (bank email)' });
const SESSION_WINDOW_STATES = ['SUBMITTED', 'UNVERIFIED'];
const isoDate = (date) => date.toISOString().slice(0, 10);

async function optionalEmailEvent(prisma, event, data) {
  try {
    const emailModule = await import('../email-notifications/index.js');
    await emailModule.queuePaymentEvent(prisma, event, data);
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return;
    console.error(`UPI email notification (${event}) could not be queued:`, error?.message || error);
  }
}

async function storeBankCredits(tx, transactions) {
  if (!transactions.length) return;
  await tx.bankCredit.createMany({
    data: transactions.map((transaction) => ({
      gmailMessageId: transaction.gmailMessageId,
      utr: transaction.utr,
      amountPaise: Math.round(Number(transaction.amount) * 100),
      senderVpa: transaction.senderVpa || 'Unknown',
      receivedAt: new Date(transaction.receivedAt)
    })),
    skipDuplicates: true
  });
}

async function flagReview(tx, session, reason, nowDate) {
  await tx.upiPaymentSession.update({
    where: { id: session.id },
    data: {
      status: 'UNVERIFIED',
      verifyAt: null,
      workerLeaseToken: null,
      workerLeaseUntil: null,
      needsManualReview: true,
      reviewReason: reason,
      lastCheckedAt: nowDate
    }
  });
  await tx.upiSlot.updateMany({
    where: { sessionId: session.id },
    data: { sessionId: null, reservedUntil: null }
  });
  await tx.upiReview.upsert({
    where: { billId: session.billId },
    create: { billId: session.billId, reason },
    update: { reason, resolvedAt: null, createdAt: nowDate }
  });
}

async function verifyFromCredits(tx, session, credits, nowDate, { updateRetry = true } = {}) {
  const creditRows = credits.map((credit) => ({
    id: credit.id,
    utr: credit.utr,
    amountPaise: credit.amountPaise,
    receivedAt: credit.receivedAt.getTime()
  }));
  const match = matchBankCredit({
    credits: creditRows,
    totalPaise: session.totalPaise,
    from: session.createdAt.getTime(),
    to: session.expiresAt.getTime(),
    transactionId: session.transactionId
  });

  if (match.status === 'amount_mismatch' || match.status === 'ambiguous') {
    await flagReview(tx, session, match.status, nowDate);
    return { status: 'needs_review', reason: match.status };
  }

  if (match.status === 'no_match') {
    if (!updateRetry) return { status: 'still_pending' };
    const retry = nextVerificationAttempt(session.attempts, session.verifyRetrySchedule || [], nowDate.getTime());
    if (retry) {
      await tx.upiPaymentSession.update({
        where: { id: session.id },
        data: {
          attempts: retry.attempts,
          verifyAt: retry.verifyAt,
          lastCheckedAt: nowDate,
          workerLeaseToken: null,
          workerLeaseUntil: null
        }
      });
      return { status: 'still_pending' };
    }
    await tx.upiPaymentSession.update({
      where: { id: session.id },
      data: {
        status: 'UNVERIFIED',
        verifyAt: null,
        lastCheckedAt: nowDate,
        workerLeaseToken: null,
        workerLeaseUntil: null,
        reviewReason: 'no_bank_credit'
      }
    });
    await tx.upiSlot.updateMany({
      where: { sessionId: session.id },
      data: { sessionId: null, reservedUntil: null }
    });
    return { status: 'not_found' };
  }

  const usedCredit = await tx.bankCredit.findFirst({
    where: {
      utr: { equals: match.credit.utr, mode: 'insensitive' },
      consumedByPaymentId: { not: null }
    },
    select: { id: true }
  });
  if (usedCredit) {
    await flagReview(tx, session, 'duplicate_utr', nowDate);
    return { status: 'needs_review', reason: 'duplicate_utr' };
  }

  const bill = await tx.maintenanceBill.findFirst({
    where: { id: session.billId, societyId: session.societyId },
    include: { paymentRequest: true, resident: true, society: true }
  });
  if (!bill || bill.status !== 'PENDING' || bill.paymentRequest?.status !== 'PENDING') {
    await flagReview(tx, session, 'request_not_pending', nowDate);
    return { status: 'needs_review', reason: 'request_not_pending' };
  }

  const paidBill = await recordBillPayment(
    tx,
    bill,
    {
      method: 'UPI',
      paymentDate: isoDate(new Date(match.credit.receivedAt)),
      reference: match.credit.utr,
      notes: `Auto-verified from bank credit email: UTR ${match.credit.utr}; credited Rs.${formatPaise(match.credit.amountPaise)}.`
    },
    SYSTEM_ACTOR,
    { fromRequest: true }
  );
  const payment = await tx.maintenancePayment.findFirst({
    where: { billId: bill.id, receiptNo: paidBill.receiptNo },
    select: { id: true, receiptNo: true, paidAt: true }
  });
  const consumed = await tx.bankCredit.updateMany({
    where: { id: match.credit.id, consumedByPaymentId: null },
    data: { consumedByPaymentId: payment.id }
  });
  if (!consumed.count) throw new AppError(409, 'This bank credit was matched to another payment.', 'BANK_CREDIT_ALREADY_USED');

  await tx.upiPaymentSession.update({
    where: { id: session.id },
    data: {
      status: 'VERIFIED',
      paymentId: payment.id,
      verifyAt: null,
      lastCheckedAt: nowDate,
      workerLeaseToken: null,
      workerLeaseUntil: null,
      needsManualReview: false,
      reviewReason: null
    }
  });
  await tx.upiSlot.updateMany({
    where: { sessionId: session.id },
    data: { sessionId: null, reservedUntil: null }
  });
  await tx.upiReview.updateMany({ where: { billId: bill.id, resolvedAt: null }, data: { resolvedAt: nowDate } });
  await writeAudit(tx, {
    societyId: session.societyId,
    action: 'maintenance.payment_auto_verified',
    entityType: 'MaintenanceBill',
    entityId: bill.id,
    metadata: {
      utr: match.credit.utr,
      amount: Number(formatPaise(match.credit.amountPaise)),
      receiptNo: payment.receiptNo,
      source: 'bank_email_worker'
    }
  });
  return {
    status: 'verified',
    notification: {
      to: bill.resident.email,
      residentName: bill.resident.name,
      societyName: bill.society.name,
      month: bill.month,
      amount: Number(formatPaise(session.basePaise)),
      utr: match.credit.utr,
      receiptNo: payment.receiptNo,
      paidAt: payment.paidAt.toISOString(),
      userId: bill.userId
    }
  };
}

export function createUpiVerifier({ config, prisma, bankEmail, now = Date.now }) {
  async function notifyBankEmailFailure(error, societyId = null) {
    console.error('UPI bank-email verification failed:', error?.message || error);
    if (error?.code === 'BANK_EMAIL_AUTH_FAILED') {
      await prisma.auditLog.create({
        data: {
          societyId,
          action: 'upi.bank_email_authorization_failed',
          entityType: 'UpiPaymentSession',
          metadata: { message: error.message }
        }
      });
      if (config.adminEmail) {
        await optionalEmailEvent(prisma, 'payment_under_review', {
          to: config.adminEmail,
          id: `gmail-auth-failure-${Math.floor(now() / 3_600_000)}`,
          residentName: 'Administrator',
          societyName: 'UPI bank-email verification',
          message: 'Gmail authorization failed. Reauthorize the Gmail refresh token; payment verification is retrying.',
          month: new Date(now()).toISOString().slice(0, 7),
          utr: ''
        });
      }
    }
  }

  async function verifySession(sessionId, { force = false } = {}) {
    const session = await prisma.upiPaymentSession.findFirst({
      where: { id: sessionId, status: { in: SESSION_WINDOW_STATES } },
      include: { paymentRequest: true }
    });
    if (!session || (session.status === 'SUBMITTED' && !force && session.verifyAt > new Date(now()))) {
      return { status: 'not_due' };
    }

    let transactions;
    try {
      transactions = await bankEmail.fetchCreditTransactions({
        after: session.createdAt.getTime(),
        before: session.expiresAt.getTime()
      });
    } catch (error) {
      await notifyBankEmailFailure(error, session.societyId);
      if (force) throw error;
      await prisma.upiPaymentSession.updateMany({
        where: { id: session.id, status: { in: SESSION_WINDOW_STATES } },
        data: {
          verifyAt: new Date(now() + 60_000),
          lastCheckedAt: new Date(now()),
          workerLeaseToken: null,
          workerLeaseUntil: null
        }
      });
      return { status: 'still_pending' };
    }

    await prisma.$transaction(async (tx) => storeBankCredits(tx, transactions));
    const creditRows = await prisma.bankCredit.findMany({
      where: {
        receivedAt: { gte: session.createdAt, lte: session.expiresAt },
        consumedByPaymentId: null
      },
      orderBy: { receivedAt: 'asc' }
    });
    const currentTime = new Date(now());
    const result = await prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw`
          SELECT "id" FROM "UpiPaymentSession"
          WHERE "id" = ${session.id}::uuid
            AND "status" IN ('SUBMITTED', 'UNVERIFIED')
          FOR UPDATE SKIP LOCKED
        `;
        if (!locked.length) return { status: 'not_due' };
        const current = await tx.upiPaymentSession.findUnique({
          where: { id: session.id },
          include: { paymentRequest: true }
        });
        if (!current || !SESSION_WINDOW_STATES.includes(current.status)) return { status: 'not_due' };
        if (!force && current.status === 'SUBMITTED' && current.verifyAt > currentTime) return { status: 'not_due' };

        const credits = current.transactionId
          ? await tx.bankCredit.findMany({
              where: {
                receivedAt: { gte: current.createdAt, lte: current.expiresAt },
                OR: [
                  { consumedByPaymentId: null },
                  { utr: { equals: current.transactionId, mode: 'insensitive' } }
                ]
              }
            })
          : creditRows;
        const retrySession = { ...current, verifyRetrySchedule: config.verifyRetrySchedule };
        return verifyFromCredits(tx, retrySession, credits, currentTime, { updateRetry: !force });
      },
      { isolationLevel: 'Serializable', timeout: 120_000 }
    );
    result.emailsRead = transactions.messagesRead ?? transactions.length;

    if (result.status === 'verified') {
      await optionalEmailEvent(prisma, 'payment_verified', result.notification);
    } else if (result.status === 'needs_review') {
      const current = await prisma.upiPaymentSession.findUnique({
        where: { id: sessionId },
        include: { bill: { include: { resident: true, society: true } } }
      });
      await optionalEmailEvent(prisma, 'payment_under_review', {
        to: current?.bill.resident.email,
        residentName: current?.bill.resident.name,
        societyName: current?.bill.society.name,
        month: current?.month,
        amount: Number(formatPaise(current?.basePaise ?? 0)),
        userId: current?.userId,
        sessionId,
        reason: result.reason
      });
    } else if (result.status === 'not_found') {
      const current = await prisma.upiPaymentSession.findUnique({
        where: { id: sessionId },
        include: { bill: { include: { resident: true, society: true } } }
      });
      await optionalEmailEvent(prisma, 'payment_not_found', {
        to: current?.bill.resident.email,
        residentName: current?.bill.resident.name,
        societyName: current?.bill.society.name,
        month: current?.month,
        amount: Number(formatPaise(current?.basePaise ?? 0)),
        userId: current?.userId,
        sessionId
      });
    }
    return result;
  }

  async function verifyDue() {
    const nowDate = new Date(now());
    const claimed = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw`
        SELECT "id" FROM "UpiPaymentSession"
        WHERE "status" = 'SUBMITTED'
          AND "verifyAt" <= ${nowDate}
          AND ("workerLeaseUntil" IS NULL OR "workerLeaseUntil" <= ${nowDate})
        ORDER BY "verifyAt"
        LIMIT 20
        FOR UPDATE SKIP LOCKED
      `;
      const claims = [];
      for (const row of rows) {
        const token = crypto.randomUUID();
        await tx.upiPaymentSession.update({
          where: { id: row.id },
          data: { workerLeaseToken: token, workerLeaseUntil: new Date(nowDate.getTime() + 5 * 60_000) }
        });
        claims.push({ id: row.id, token });
      }
      return claims;
    });

    for (const claim of claimed) {
      const session = await prisma.upiPaymentSession.findUnique({ where: { id: claim.id }, select: { workerLeaseToken: true } });
      if (session?.workerLeaseToken !== claim.token) continue;
      try {
        await verifySession(claim.id);
      } catch (error) {
        await prisma.upiPaymentSession.updateMany({
          where: { id: claim.id, workerLeaseToken: claim.token },
          data: { workerLeaseToken: null, workerLeaseUntil: null }
        });
        console.error(`UPI verification worker failed for session ${claim.id}:`, error?.message || error);
      }
    }
  }

  async function checkTransactions({ user, societyId }) {
    const sessions = await prisma.upiPaymentSession.findMany({
      where: {
        societyId,
        status: { in: SESSION_WINDOW_STATES },
        paymentRequest: { is: { status: 'PENDING' } }
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' }
    });
    const summary = { checked: sessions.length, accepted: [], needsReview: [], stillWaiting: 0, emailsRead: 0 };
    for (const { id } of sessions) {
      const result = await verifySession(id, { force: true });
      summary.emailsRead += result.emailsRead || 0;
      if (result.status === 'verified') {
        summary.accepted.push({ month: result.notification.month, apartment: result.notification.residentName, utr: result.notification.utr });
      } else if (result.status === 'needs_review') {
        const session = await prisma.upiPaymentSession.findUnique({
          where: { id },
          include: { bill: { include: { resident: true } } }
        });
        summary.needsReview.push({
          month: session?.month,
          apartment: session?.bill.resident.apartment || session?.bill.resident.name || '',
          reason: result.reason
        });
      } else {
        summary.stillWaiting += 1;
      }
    }
    return { ...summary, checkedBy: user.id };
  }

  async function nightlyReconcile({ dryRun = false } = {}) {
    const nowMs = now();
    const result = await prisma.$transaction(
      async (tx) => {
        const lock = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(71204455123001) AS locked`;
        if (!lock[0]?.locked) {
          return { checked: 0, verified: 0, needsReview: 0, stillPending: 0, emailsRead: 0, lockBusy: true };
        }

        const requests = await tx.paymentRequest.findMany({
          where: { status: 'PENDING', method: 'UPI', bill: { status: 'PENDING' } },
          include: { bill: { include: { resident: true, society: true } } },
          orderBy: { submittedAt: 'asc' }
        });
        if (!requests.length) {
          return { checked: 0, verified: 0, needsReview: 0, stillPending: 0, emailsRead: 0 };
        }

        const sessions = await tx.upiPaymentSession.findMany({
          where: { paymentRequestId: { in: requests.map((request) => request.id) }, status: { in: SESSION_WINDOW_STATES } },
          orderBy: { createdAt: 'asc' }
        });
        const pendingByBill = new Map(requests.map((request) => [request.billId, request]));
        const oldestPendingAt = Math.min(
          ...requests.map((request) => request.submittedAt.getTime()),
          ...sessions.map((session) => session.createdAt.getTime())
        );
        const window = computeNightlyWindow(oldestPendingAt, nowMs, config.nightlyMaxLookbackDays);
        const lowerBoundDate = new Date(window.from);
        let needsReview = 0;
        for (const session of sessions) {
          if (session.createdAt < lowerBoundDate) {
            if (!dryRun) await flagReview(tx, session, 'NEEDS_MANUAL_REVIEW_LOOKBACK_LIMIT', new Date(nowMs));
            needsReview += 1;
          }
        }

        const sessionBills = new Set(sessions.map((session) => session.billId));
        const unmatchedRequests = requests.filter((request) => !sessionBills.has(request.billId));
        for (const request of unmatchedRequests) {
          if (!dryRun) {
            await tx.upiReview.upsert({
              where: { billId: request.billId },
              create: { billId: request.billId, reason: 'NEEDS_MANUAL_REVIEW_NO_QR_SESSION' },
              update: { reason: 'NEEDS_MANUAL_REVIEW_NO_QR_SESSION', resolvedAt: null }
            });
          }
          needsReview += 1;
        }

        const scanSessions = sessions.filter((session) => session.createdAt >= lowerBoundDate);
        if (!scanSessions.length) {
          return {
            checked: requests.length,
            verified: 0,
            needsReview,
            stillPending: Math.max(0, requests.length - needsReview),
            emailsRead: 0
          };
        }

        let transactions;
        try {
          transactions = await bankEmail.fetchCreditTransactions({ after: window.from, before: nowMs });
        } catch (error) {
          await notifyBankEmailFailure(error);
          throw error;
        }
        if (!dryRun) await storeBankCredits(tx, transactions);
        const credits = dryRun
          ? transactions.map((transaction) => ({
              id: transaction.gmailMessageId,
              utr: transaction.utr,
              amountPaise: Math.round(Number(transaction.amount) * 100),
              receivedAt: new Date(transaction.receivedAt),
              consumedByPaymentId: null
            }))
          : await tx.bankCredit.findMany({
              where: { receivedAt: { gte: lowerBoundDate, lte: new Date(nowMs) } },
              orderBy: { receivedAt: 'asc' }
            });

        let verified = 0;
        let stillPending = 0;
        const emailEvents = [];
        for (const session of scanSessions) {
          const currentRequest = pendingByBill.get(session.billId);
          const result = matchBankCredit({
            credits: credits
              .filter((credit) => !credit.consumedByPaymentId)
              .map((credit) => ({
                id: credit.id,
                utr: credit.utr,
                amountPaise: credit.amountPaise,
                receivedAt: credit.receivedAt.getTime()
              })),
            totalPaise: session.totalPaise,
            from: session.createdAt.getTime(),
            to: session.expiresAt.getTime(),
            transactionId: session.transactionId
          });
          if (dryRun) {
            if (result.status === 'matched') verified += 1;
            else if (result.status === 'ambiguous' || result.status === 'amount_mismatch') needsReview += 1;
            else stillPending += 1;
            continue;
          }

          const locked = await tx.$queryRaw`
            SELECT "id" FROM "UpiPaymentSession"
            WHERE "id" = ${session.id}::uuid
              AND "status" IN ('SUBMITTED', 'UNVERIFIED')
            FOR UPDATE SKIP LOCKED
          `;
          if (!locked.length) {
            stillPending += 1;
            continue;
          }
          const sessionForVerification = { ...session, verifyRetrySchedule: [] };
          const result = await verifyFromCredits(tx, sessionForVerification, credits, new Date(nowMs), { updateRetry: false });
          if (result.status === 'verified') {
            verified += 1;
            emailEvents.push({ event: 'payment_verified', data: result.notification });
          } else if (result.status === 'needs_review') {
            needsReview += 1;
            emailEvents.push({
              event: 'payment_under_review',
              data: {
                to: currentRequest?.bill.resident.email,
                residentName: currentRequest?.bill.resident.name,
                societyName: currentRequest?.bill.society.name,
                month: session.month,
                amount: Number(formatPaise(session.basePaise)),
                userId: session.userId,
                reason: result.reason
              }
            });
          } else {
            stillPending += 1;
          }
        }
        return {
          checked: requests.length,
          verified,
          needsReview,
          stillPending,
          emailsRead: transactions.messagesRead ?? transactions.length,
          emailEvents
        };
      },
      { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 10_000 }
    );
    for (const notification of result.emailEvents || []) {
      await optionalEmailEvent(prisma, notification.event, notification.data);
    }
    delete result.emailEvents;
    return result;
  }

  return { verifyDue, verifySession, checkTransactions, nightlyReconcile };
}
