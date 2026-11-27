/**
 * Reads bank credit-alert emails (HDFC UPI format) from Gmail, read-only, and turns them into
 * { utr, amount, senderVpa, date, receivedAt } records.
 */
import { AppError } from '../../lib/http.js';

/* ---------- Email body extraction ---------- */

// Gmail returns base64url (uses - and _), not plain base64
function decodeBase64Url(data) {
  if (!data) return '';
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8');
}

// Walk the MIME tree (multipart emails keep the body inside payload.parts[...])
function collectParts(part, out = { text: [], html: [] }) {
  if (!part) return out;
  const mime = part.mimeType || '';
  if (part.body && part.body.data) {
    if (mime === 'text/plain') out.text.push(decodeBase64Url(part.body.data));
    else if (mime === 'text/html') out.html.push(decodeBase64Url(part.body.data));
  }
  if (Array.isArray(part.parts)) part.parts.forEach((child) => collectParts(child, out));
  return out;
}

function htmlToText(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|tr|td|li|h\d)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"');
}

export function extractEmailText(message) {
  const { text, html } = collectParts(message.payload);
  let content = text.join(' ');
  if (!content.trim() && html.length) content = htmlToText(html.join(' '));
  content = `${message.snippet || ''} ${content}`;
  return content.replace(/\s+/g, ' ').trim();
}

/* ---------- Parser ---------- */

export function parseHdfcEmail(text) {
  if (!text || !/credited/i.test(text)) return null;

  const amountMatch = text.match(/(?:Rs\.?|INR|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
  const utrMatch =
    text.match(/UPI\s*(?:Transaction\s*)?Ref(?:erence)?\s*(?:No|Number|ID)?\.?\s*(?:is)?\s*[:\-]?\s*(\d{12})/i) ||
    text.match(/reference\s*(?:no|number)\.?\s*(?:is)?\s*[:\-]?\s*(\d{12})/i);
  const vpaMatch = text.match(/VPA\s*:?\s*([\w.\-]+@[\w.\-]+)/i);

  if (!amountMatch || !utrMatch) return null;
  return {
    amount: parseFloat(amountMatch[1].replace(/,/g, '')),
    utr: utrMatch[1],
    senderVpa: vpaMatch ? vpaMatch[1] : 'Unknown'
  };
}

/* ---------- Gmail reader ---------- */

async function defaultGmailClient({ clientId, clientSecret, refreshToken }) {
  const { gmail, auth } = await import('@googleapis/gmail');
  const oAuth2Client = new auth.OAuth2(clientId, clientSecret, 'http://localhost');
  oAuth2Client.setCredentials({ refresh_token: refreshToken });
  return gmail({ version: 'v1', auth: oAuth2Client });
}

export function createGmailBankEmailReader({ config, getGmailClient = defaultGmailClient }) {
  let clientPromise = null;
  const client = () => (clientPromise ??= getGmailClient(config.gmail));

  /** Fetches only within the requested Gmail epoch window. */
  async function fetchCreditTransactions({ after, before } = {}) {
    let gmail;
    try {
      gmail = await client();
    } catch (error) {
      throw new AppError(502, 'Gmail authorization failed. Check the Gmail OAuth client and refresh token.', 'BANK_EMAIL_AUTH_FAILED');
    }
    const now = Date.now();
    const defaultAfter = now - config.emailLookbackDays * 24 * 60 * 60 * 1000;
    const query = [
      `from:${config.bankEmailSender}`,
      '"credited"',
      `after:${Math.floor((after ?? defaultAfter) / 1000)}`,
      `before:${Math.floor((before ?? now) / 1000)}`
    ].join(' ');

    const ids = [];
    let pageToken;
    try {
      do {
        const res = await gmail.users.messages.list({
          userId: 'me',
          q: query,
          maxResults: Math.min(100, config.emailMaxMessages - ids.length),
          pageToken
        });
        ids.push(...(res.data.messages || []).map((message) => message.id));
        pageToken = res.data.nextPageToken;
      } while (pageToken && ids.length < config.emailMaxMessages);
    } catch (error) {
      if (error?.code === 401 || error?.response?.status === 401 || error?.code === 400) {
        throw new AppError(
          502,
          'Gmail could not authorize bank-email access. Reauthorize the Gmail refresh token and try again.',
          'BANK_EMAIL_AUTH_FAILED'
        );
      }
      throw new AppError(502, 'Could not read the bank credit emails. Please try again later.', 'BANK_EMAIL_UNAVAILABLE');
    }

    const transactions = [];
    for (let index = 0; index < ids.length; index += 10) {
      let batch;
      try {
        batch = await Promise.all(
          ids.slice(index, index + 10).map((id) => gmail.users.messages.get({ userId: 'me', id, format: 'full' }))
        );
      } catch (error) {
        throw new AppError(502, 'Could not retrieve bank credit email details from Gmail.', 'BANK_EMAIL_UNAVAILABLE');
      }
      for (const { data } of batch) {
        const text = extractEmailText(data);
        const parsed = parseHdfcEmail(text);
        if (parsed) {
          transactions.push({
            ...parsed,
            gmailMessageId: data.id,
            receivedAt: Number(data.internalDate)
          });
        } else if (/credited/i.test(text)) {
          console.warn(`UPI bank email parser did not recognize credit email ${data.id}. Review bankEmail.js fixtures.`);
        }
      }
    }
    const sorted = transactions.sort((a, b) => b.receivedAt - a.receivedAt);
    sorted.messagesRead = ids.length;
    return sorted;
  }

  return { fetchCreditTransactions };
}
