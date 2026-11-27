import { AppError } from '../../lib/http.js';

export async function claimSlot(claim) {
  const slot = await claim();
  if (!Number.isInteger(slot) || slot < 0 || slot > 99) {
    throw new AppError(503, 'All UPI payment slots are in use. Please try again in a few minutes.', 'UPI_SLOTS_BUSY');
  }
  return slot;
}

export function matchBankCredit({ credits, totalPaise, from, to, transactionId = null }) {
  const withinWindow = credits.filter((credit) => credit.receivedAt >= from && credit.receivedAt <= to);
  if (transactionId) {
    const sameUtr = withinWindow.filter((credit) => credit.utr.toUpperCase() === transactionId.toUpperCase());
    if (!sameUtr.length) return { status: 'no_match' };
    const exact = sameUtr.filter((credit) => credit.amountPaise === totalPaise);
    if (!exact.length) return { status: 'amount_mismatch', credit: sameUtr[0] };
    if (exact.length > 1) return { status: 'ambiguous' };
    return { status: 'matched', credit: exact[0] };
  }

  const exact = withinWindow.filter((credit) => credit.amountPaise === totalPaise);
  if (!exact.length) {
    if (withinWindow.length === 1) return { status: 'amount_mismatch', credit: withinWindow[0] };
    const nearby = withinWindow.filter(
      (credit) => credit.amountPaise >= totalPaise - 99 && credit.amountPaise <= totalPaise + 99
    );
    if (nearby.length === 1) return { status: 'amount_mismatch', credit: nearby[0] };
    if (nearby.length > 1) return { status: 'ambiguous' };
    return { status: 'no_match' };
  }
  if (exact.length > 1) return { status: 'ambiguous' };
  return { status: 'matched', credit: exact[0] };
}

export function computeNightlyWindow(oldestPendingAt, nowMs, maxLookbackDays) {
  if (oldestPendingAt == null) return null;
  const capFrom = nowMs - maxLookbackDays * 24 * 60 * 60 * 1000;
  const requestedFrom = oldestPendingAt - 10 * 60 * 1000;
  return {
    from: Math.max(requestedFrom, capFrom),
    to: nowMs,
    capped: requestedFrom < capFrom
  };
}

export function nextVerificationAttempt(attempts, retrySchedule, nowMs) {
  if (attempts >= retrySchedule.length) return null;
  return {
    attempts: attempts + 1,
    verifyAt: new Date(nowMs + retrySchedule[attempts] * 1000)
  };
}
