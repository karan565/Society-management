import { apiRequest } from 'api/client';

export const fetchUpiConfig = (societyId) =>
  apiRequest('/upi-payments/config', { societyId, loadingMessage: 'Checking payment options…' });

export const createUpiSession = (month) =>
  apiRequest('/upi-payments/sessions', {
    method: 'POST',
    body: { month },
    silent: true // the modal shows its own loading bar
  }).then((result) => result.session);

export const fetchUpiSession = (sessionId) =>
  apiRequest(`/upi-payments/sessions/${sessionId}`, { silent: true }).then((result) => result.session);

/** screenshot flow -> { transactionId }   |   paid_button flow -> { amountPaid } */
export const submitUpiSession = (sessionId, body) =>
  apiRequest(`/upi-payments/sessions/${sessionId}/submit`, {
    method: 'POST',
    body,
    loadingMessage: 'Submitting your payment…'
  });

/** Admin: match pending UPI payment requests against bank credit emails and mark matches as paid. */
export const checkUpiTransactions = (societyId) =>
  apiRequest('/upi-payments/check-transactions', {
    method: 'POST',
    societyId,
    loadingMessage: 'Checking bank transactions…'
  });
