import crypto from 'node:crypto';

/**
 * Tamper-proof tag stored in the payment request notes. It binds the amount the server
 * expects (bill + unique paise) to this resident, society and month, so the "Check transactions"
 * auto-verification can trust the amount without a database column.
 */
const TAG_PATTERN = /\[upi-auth (\d+):([0-9a-f]{24})\]/;

const mac = (secret, { userId, societyId, month, totalPaise }) =>
  crypto.createHmac('sha256', secret).update(`${userId}|${societyId}|${month}|${totalPaise}`).digest('hex').slice(0, 24);

export function createAuthTag(secret, fields) {
  return `[upi-auth ${fields.totalPaise}:${mac(secret, fields)}]`;
}

/** Returns the signed total in paise, or null when the tag is missing or does not verify. */
export function readAuthTag(secret, notes, { userId, societyId, month }) {
  const match = TAG_PATTERN.exec(String(notes ?? ''));
  if (!match) return null;
  const totalPaise = Number(match[1]);
  const expected = Buffer.from(mac(secret, { userId, societyId, month, totalPaise }));
  const given = Buffer.from(match[2]);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? totalPaise : null;
}
