/**
 * Finds the UPI transaction ID (UTR) in OCR text from a payment screenshot.
 *
 * Priority (best match for the bank's "UPI Reference No." first):
 *   1. a 12-digit number next to a UTR / UPI reference / transaction-ID label
 *   2. any standalone 12-digit number
 *   3. a PhonePe-style ID  (T + 15–25 digits)
 *   4. another labelled alphanumeric ID (12–35 chars)
 */
export const TRANSACTION_ID_PATTERN = /^[A-Za-z0-9]{12,35}$/;

const LABELS = [
  'UTR(?:\\s*(?:No|Number|ID))?',
  'UPI\\s*(?:Transaction\\s*)?(?:Ref(?:erence)?\\.?\\s*)?(?:No|Number|ID)',
  'UPI\\s*Ref(?:erence)?',
  'Transaction\\s*(?:ID|No|Number)',
  'Ref(?:erence)?\\s*(?:ID|No|Number)'
];
const LABEL_THEN_TOKEN = new RegExp(`(?:${LABELS.join('|')})\\.?\\s*[:#\\-]?\\s*([A-Za-z0-9]{10,35})`, 'gi');

// OCR often reads digits as look-alike letters inside an otherwise numeric token.
function fixDigitLookalikes(token) {
  const digits = token.replace(/[Oo]/g, '0').replace(/[lIi|]/g, '1');
  const digitShare = (digits.match(/\d/g) || []).length / digits.length;
  return digitShare >= 0.75 ? digits : token;
}

const unique = (items) => [...new Set(items)];

export function extractTransactionIds(rawText) {
  const text = String(rawText || '').replace(/[ \t]+/g, ' ');
  const labelled12 = [];
  const labelledOther = [];

  for (const match of text.matchAll(LABEL_THEN_TOKEN)) {
    const token = fixDigitLookalikes(match[1]);
    if (/^\d{12}$/.test(token)) labelled12.push(token);
    else if (TRANSACTION_ID_PATTERN.test(token) && /\d/.test(token)) labelledOther.push(token.toUpperCase());
  }

  const standalone12 = [...text.matchAll(/(?<!\d)\d{12}(?!\d)/g)].map((match) => match[0]);
  const phonePe = [...text.matchAll(/\bT\d{15,25}\b/g)].map((match) => match[0]);

  return unique([...labelled12, ...standalone12, ...phonePe, ...labelledOther]);
}

/** True when the expected amount (e.g. 1500.03) appears in the screenshot text. */
export function screenshotMentionsAmount(rawText, amount) {
  const fixed = Number(amount).toFixed(2);
  const [whole, fraction] = fixed.split('.');
  const withCommas = `${Number(whole).toLocaleString('en-IN')}.${fraction}`;
  const compact = String(rawText || '').replace(/\s+/g, '');
  return (
    compact.includes(fixed) || compact.includes(withCommas) || compact.includes(`${Number(whole).toLocaleString('en-US')}.${fraction}`)
  );
}
