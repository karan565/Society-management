import { useState } from 'react';

import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Snackbar from '@mui/material/Snackbar';

import { useSociety } from 'contexts/SocietyContext';

import { checkUpiTransactions } from './upiApi';
import { useUpiPaymentsConfig } from './useUpiPaymentsConfig';

const REVIEW_REASONS = {
  amount_mismatch: 'credited amount differs',
  duplicate_utr: 'transaction ID already used',
  ambiguous: 'several credits match',
  bank_credit_found: 'bank credit found, accept manually',
  error: 'could not be updated'
};

function summarize(result) {
  if (!result.checked) return { severity: 'info', text: 'No UPI payments are waiting for verification.' };

  const parts = [];
  if (result.accepted.length) {
    parts.push(`${result.accepted.length} payment${result.accepted.length > 1 ? 's' : ''} verified and marked paid`);
  }
  if (result.needsReview.length) {
    const details = result.needsReview
      .map((item) => `${item.apartment || item.month} (${REVIEW_REASONS[item.reason] || item.reason})`)
      .join(', ');
    parts.push(`needs your review: ${details}`);
  }
  if (result.stillWaiting) parts.push(`${result.stillWaiting} not found in the bank emails yet`);

  const severity = result.needsReview.length ? 'warning' : result.accepted.length ? 'success' : 'info';
  return { severity, text: `${parts.join(' · ')}.` };
}

/**
 * Admin button: reads past bank credit emails and automatically marks UPI payment requests as paid
 * when the transaction ID (and amount) match. Renders nothing when the module or the email check is off.
 */
export default function CheckTransactionsButton() {
  const { enabled, emailCheck } = useUpiPaymentsConfig();
  const { activeSocietyId, refreshWorkspace } = useSociety();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  if (!enabled || !emailCheck) return null;

  const handleClick = async () => {
    setBusy(true);
    try {
      const result = await checkUpiTransactions(activeSocietyId);
      if (result.accepted.length) await refreshWorkspace();
      setNotice(summarize(result));
    } catch (error) {
      setNotice({ severity: 'error', text: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button size="small" variant="outlined" onClick={handleClick} disabled={busy}>
        Check transactions
      </Button>
      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={notice?.severity === 'warning' ? 12000 : 7000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
      >
        {notice ? (
          <Alert severity={notice.severity} variant="filled" onClose={() => setNotice(null)} sx={{ width: '100%' }}>
            {notice.text}
          </Alert>
        ) : undefined}
      </Snackbar>
    </>
  );
}
