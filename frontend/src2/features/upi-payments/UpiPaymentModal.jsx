import { useCallback, useEffect, useRef, useState } from 'react';

import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import LinearProgress from '@mui/material/LinearProgress';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

import { useSociety } from 'contexts/SocietyContext';

import { TRANSACTION_ID_PATTERN, extractTransactionIds, screenshotMentionsAmount } from './extractTransactionId';
import { readScreenshotText } from './readScreenshot';
import { createUpiSession, fetchUpiSession, submitUpiSession } from './upiApi';

const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
const monthLabel = (month) => new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const clock = (ms) => {
  const total = Math.ceil(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * UPI QR payment dialog.
 *
 * props
 *  - bill:        the maintenance bill being paid ({ month, ... }); the dialog is open while this is set
 *  - onClose:     called to close the dialog
 *  - onSubmitted: called with a success message after the payment request was filed
 *  - onUseOtherMethod: optional; shows an "Other method" button (e.g. to fall back to the manual form)
 *
 * Behaviour (flow is chosen by UPI_PAYMENT_FLOW on the backend):
 *  - screenshot  : upload screenshot -> transaction ID is read in the browser -> only the ID is sent
 *  - paid_button : press "I have paid" -> the paid amount is sent
 */
export default function UpiPaymentModal({ bill, onClose, onSubmitted, onUseOtherMethod }) {
  const { refreshWorkspace } = useSociety();
  const [session, setSession] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [pollError, setPollError] = useState('');

  const [previewUrl, setPreviewUrl] = useState('');
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [transactionId, setTransactionId] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [amountWarning, setAmountWarning] = useState(false);
  const [readNote, setReadNote] = useState('');
  const [inputMethod, setInputMethod] = useState('screenshot');
  const requestToken = useRef(0);
  const verifiedSessionRef = useRef('');

  const month = bill?.month;
  const open = Boolean(bill);

  const resetScreenshot = useCallback(() => {
    setPreviewUrl((url) => {
      if (url) URL.revokeObjectURL(url);
      return '';
    });
    setReading(false);
    setProgress(0);
    setTransactionId('');
    setCandidates([]);
    setAmountWarning(false);
    setReadNote('');
    setInputMethod('screenshot');
  }, []);

  const loadSession = useCallback(async () => {
    const token = ++requestToken.current;
    setLoadError('');
    setError('');
    setPollError('');
    setSession(null);
    resetScreenshot();
    try {
      const created = await createUpiSession(month);
      if (token !== requestToken.current) return;
      setSession(created);
      setNow(Date.now());
    } catch (requestError) {
      if (token === requestToken.current) setLoadError(requestError.message);
    }
  }, [month, resetScreenshot]);

  useEffect(() => {
    if (!open) return undefined;
    void loadSession();
    return () => {
      requestToken.current += 1;
      resetScreenshot();
    };
  }, [open, loadSession, resetScreenshot]);

  useEffect(() => {
    if (!session) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [session]);

  const deadline = session?.expiresAt ? new Date(session.expiresAt).getTime() : 0;
  const remainingMs = session ? Math.max(0, deadline - now) : 0;
  const qrExpired = Boolean(session) && (session.status !== 'active' || remainingMs === 0);
  const isScreenshotFlow = session?.flow === 'screenshot';
  const isVerifying = session?.status === 'submitted' || session?.status === 'unverified';
  const isVerified = session?.status === 'verified';
  const idIsValid = TRANSACTION_ID_PATTERN.test(transactionId.replace(/\s+/g, ''));

  useEffect(() => {
    if (!session || !['submitted', 'unverified'].includes(session.status)) return undefined;
    let active = true;
    const poll = async () => {
      try {
        const updated = await fetchUpiSession(session.sessionId);
        if (!active) return;
        setSession((current) => (current?.sessionId === updated.sessionId ? updated : current));
        setPollError('');
        if (updated.status === 'verified' && verifiedSessionRef.current !== updated.sessionId) {
          verifiedSessionRef.current = updated.sessionId;
          try {
            await refreshWorkspace();
          } catch (refreshError) {
            console.error('Unable to refresh maintenance after UPI verification.', refreshError);
          }
          onSubmitted?.(`Your UPI payment for ${monthLabel(updated.month)} was verified.`);
        }
      } catch {
        if (active) setPollError('We could not check the payment status just now. We will retry automatically.');
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [session?.sessionId, session?.status, refreshWorkspace, onSubmitted]);

  const handleScreenshot = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError('');
    if (!file.type.startsWith('image/')) {
      setError('Please choose an image (PNG or JPG screenshot).');
      return;
    }
    if (file.size > MAX_SCREENSHOT_BYTES) {
      setError('That image is too large. Please use a screenshot under 8 MB.');
      return;
    }

    resetScreenshot();
    setPreviewUrl(URL.createObjectURL(file));
    setReading(true);
    try {
      const text = await readScreenshotText(file, setProgress);
      const found = extractTransactionIds(text);
      setCandidates(found);
      setTransactionId(found[0] || '');
      setAmountWarning(!screenshotMentionsAmount(text, session.amount));
      setReadNote(
        found.length ? '' : 'We could not find a transaction ID in this screenshot. Type it in below or try a clearer screenshot.'
      );
    } catch {
      setReadNote('We could not read this screenshot. Type the transaction ID below or try again.');
    } finally {
      setReading(false);
    }
  };

  const handleInputMethodChange = (event) => {
    const nextMethod = event.target.value;
    resetScreenshot();
    setInputMethod(nextMethod);
  };

  const handleSubmit = async () => {
    setError('');
    setSubmitting(true);
    try {
      const body = isScreenshotFlow ? { transactionId: transactionId.replace(/\s+/g, '') } : { amountPaid: session.amount };
      const result = await submitUpiSession(session.sessionId, body);
      setSession((current) =>
        current?.sessionId === session.sessionId
          ? { ...current, status: result.session.status, verifyAt: result.session.verifyAt }
          : current
      );
      try {
        await refreshWorkspace();
      } catch (refreshError) {
        console.error('Unable to refresh maintenance after UPI submission.', refreshError);
      }
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setSubmitting(false);
    }
  };

  const busy = submitting || reading;

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="xs">
      <DialogTitle>Pay maintenance via UPI{month ? ` · ${monthLabel(month)}` : ''}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1, alignItems: 'center' }}>
          {loadError && (
            <Alert severity="error" sx={{ width: '100%' }}>
              {loadError}
            </Alert>
          )}
          {!session && !loadError && <LinearProgress sx={{ width: '100%' }} />}

          {session && (
            <>
              <Box sx={{ textAlign: 'center' }}>
                <Typography variant="h2">{money.format(session.amount)}</Typography>
                <Typography color="text.secondary" variant="body2">
                  Pay exactly this amount — it includes {money.format(session.uniquePaise / 100)} added so your payment can be identified.
                </Typography>
              </Box>

              {session.status === 'active' && !qrExpired ? (
                <>
                  <Box
                    component="img"
                    src={session.qrDataUrl}
                    alt={`UPI QR code to pay ${money.format(session.amount)}`}
                    sx={{ width: 240, height: 240, border: 1, borderColor: 'divider', borderRadius: 2, p: 1, bgcolor: '#fff' }}
                  />
                  <Chip color={remainingMs < 30000 ? 'warning' : 'success'} label={`Valid for ${clock(remainingMs)}`} />
                  <Button variant="outlined" href={session.upiLinkNoTr || session.upiLink} fullWidth>
                    Open in UPI app
                  </Button>
                  <Button
                    component="a"
                    href={session.qrDataUrl}
                    download={`maintenance-${session.month}-upi-qr.png`}
                    size="small"
                  >
                    Save QR image
                  </Button>
                  <Typography color="text.secondary" variant="caption">
                    Scan the QR with any UPI app, or on your phone tap “Open in UPI app”.
                  </Typography>
                </>
              ) : session.status === 'active' ? (
                <Alert
                  severity="warning"
                  sx={{ width: '100%' }}
                  action={
                    <Button color="inherit" size="small" onClick={loadSession} disabled={busy}>
                      New QR
                    </Button>
                  }
                >
                  This QR has expired. Payment submission is closed. Generate a new QR if you have not paid.
                </Alert>
              ) : null}

              {isVerifying && (
                <Alert severity={session.status === 'unverified' ? 'warning' : 'info'} sx={{ width: '100%' }}>
                  {session.status === 'unverified'
                    ? 'Not verified yet. We will keep checking and email you; your payment request remains pending for admin review.'
                    : `Verifying your payment…${session.verifyAt ? ` Next check in ${clock(Math.max(0, new Date(session.verifyAt).getTime() - now))}.` : ''}`}
                </Alert>
              )}
              {pollError && <Alert severity="info" sx={{ width: '100%' }}>{pollError}</Alert>}
              {isVerified && (
                <Alert
                  severity="success"
                  sx={{ width: '100%' }}
                  action={
                    session.receiptUrl ? (
                      <Button color="inherit" size="small" href={session.receiptUrl} target="_blank" rel="noreferrer">
                        Download receipt
                      </Button>
                    ) : undefined
                  }
                >
                  Payment verified successfully. {session.receiptNo ? `Receipt ${session.receiptNo} is ready.` : 'Your receipt is ready.'}
                </Alert>
              )}

              {session.status === 'active' && !qrExpired && (
                <Stack spacing={1.5} sx={{ width: '100%' }}>
                  {isScreenshotFlow ? (
                    <>
                      <Typography variant="subtitle2">After paying, choose how to provide your transaction ID</Typography>
                      <RadioGroup row value={inputMethod} onChange={handleInputMethodChange}>
                        <FormControlLabel value="screenshot" control={<Radio />} label="Upload screenshot" />
                        <FormControlLabel value="manual" control={<Radio />} label="Enter ID manually" />
                      </RadioGroup>

                      {inputMethod === 'screenshot' ? (
                        <>
                          <Button component="label" variant="contained" disabled={busy}>
                            {previewUrl ? 'Choose a different screenshot' : 'Upload screenshot'}
                            <input hidden type="file" accept="image/*" onChange={handleScreenshot} />
                          </Button>

                          {previewUrl && (
                            <Box
                              component="img"
                              src={previewUrl}
                              alt="Selected payment screenshot"
                              sx={{ maxHeight: 140, objectFit: 'contain', borderRadius: 1, border: 1, borderColor: 'divider' }}
                            />
                          )}
                          {reading && (
                            <Box>
                              <Typography variant="caption" color="text.secondary">
                                Reading the transaction ID from your screenshot…
                              </Typography>
                              <LinearProgress variant={progress > 0 ? 'determinate' : 'indeterminate'} value={progress * 100} />
                            </Box>
                          )}
                          {readNote && <Alert severity="info">{readNote}</Alert>}
                          {previewUrl && !reading && (
                            <>
                              <TextField
                                label="UPI transaction ID"
                                value={transactionId}
                                onChange={(event) => setTransactionId(event.target.value)}
                                helperText="Check this matches the ID in your screenshot. Only this ID is sent."
                                error={Boolean(transactionId) && !idIsValid}
                                slotProps={{ htmlInput: { maxLength: 40 } }}
                              />
                              {candidates.length > 1 && (
                                <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                                  {candidates.map((candidate) => (
                                    <Chip
                                      key={candidate}
                                      size="small"
                                      label={candidate}
                                      variant={candidate === transactionId ? 'filled' : 'outlined'}
                                      onClick={() => setTransactionId(candidate)}
                                    />
                                  ))}
                                </Stack>
                              )}
                              {amountWarning && (
                                <Alert severity="warning">
                                  We could not see {money.format(session.amount)} in the screenshot. Make sure you paid the exact amount shown.
                                </Alert>
                              )}
                            </>
                          )}
                        </>
                      ) : (
                          <TextField
                            label="UPI transaction ID"
                            value={transactionId}
                            onChange={(event) => setTransactionId(event.target.value)}
                            helperText="Enter the ID shown by your UPI app or bank. Only this ID is sent."
                            error={Boolean(transactionId) && !idIsValid}
                            slotProps={{ htmlInput: { maxLength: 40 } }}
                          />
                      )}
                    </>
                  ) : (
                    <Typography color="text.secondary" variant="body2">
                      After you finish paying in your UPI app, come back here and press “I have paid”.
                    </Typography>
                  )}
                </Stack>
              )}
              {error && (
                <Alert severity="error" sx={{ width: '100%' }}>
                  {error}
                </Alert>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        {onUseOtherMethod && (
          <Button onClick={onUseOtherMethod} disabled={busy || (session && session.status !== 'active')} sx={{ mr: 'auto' }}>
            Other method
          </Button>
        )}
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        {loadError && <Button onClick={loadSession}>Try again</Button>}
        {session?.status === 'active' && !qrExpired && (
          <Button
            variant="contained"
            onClick={handleSubmit}
            disabled={busy || (isScreenshotFlow && (!idIsValid || (inputMethod === 'screenshot' && !previewUrl)))}
          >
            {isScreenshotFlow ? 'Submit transaction ID' : 'I have paid'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
