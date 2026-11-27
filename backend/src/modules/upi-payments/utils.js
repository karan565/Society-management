/** Pure helpers: money in integer paise, UPI link building, transaction ID checks. */

export const toPaise = (rupees) => Math.round(Number(rupees) * 100);

export function formatPaise(paise) {
  const whole = Math.floor(paise / 100);
  const fraction = String(paise % 100).padStart(2, '0');
  return `${whole}.${fraction}`;
}

/** UPI transaction IDs: 12-digit UTR, PhonePe "T…" IDs, or other 12–35 char alphanumerics. */
export const TRANSACTION_ID_PATTERN = /^[A-Za-z0-9]{12,35}$/;

export const normalizeTransactionId = (value) => String(value ?? '').replace(/\s+/g, '').toUpperCase();

export function buildUpiLink({ payeeId, payeeName, amountPaise, note, reference, includeReference = true }) {
  const enc = encodeURIComponent; // %20 rather than '+', which some UPI apps mishandle
  const parts = [
    `pa=${enc(payeeId)}`,
    `pn=${enc(payeeName)}`,
    `am=${formatPaise(amountPaise)}`,
    'cu=INR',
    `tn=${enc(String(note).slice(0, 80))}`
  ];
  if (includeReference) parts.push(`tr=${enc(String(reference).slice(0, 35))}`);
  return `upi://pay?${parts.join('&')}`;
}
