/**
 * Single source of truth for DB-enum <-> UI-label mappings.
 * (These were previously duplicated across serializers, validation and controllers.)
 */
const invert = (map) => Object.freeze(Object.fromEntries(Object.entries(map).map(([key, value]) => [value, key])));

export const ROLE_TO_UI = Object.freeze({ SUPER_ADMIN: 'superadmin', ADMIN: 'admin', RESIDENT: 'resident' });

export const PAYMENT_METHOD_TO_UI = Object.freeze({
  CASH: 'Cash',
  UPI: 'UPI',
  CARD: 'Card',
  CHEQUE: 'Cheque',
  NEFT: 'NEFT',
  RTGS: 'RTGS',
  OTHER: 'Other'
});
export const PAYMENT_METHOD_FROM_UI = invert(PAYMENT_METHOD_TO_UI);
export const PAYMENT_METHOD_UI_VALUES = Object.freeze(Object.values(PAYMENT_METHOD_TO_UI));

export const COMPLAINT_TYPE_TO_UI = Object.freeze({ COMPLAINT: 'Complaint', SUGGESTION: 'Suggestion' });
export const COMPLAINT_TYPE_FROM_UI = invert(COMPLAINT_TYPE_TO_UI);

export const COMPLAINT_STATUS_TO_UI = Object.freeze({
  OPEN: 'open',
  IN_PROGRESS: 'in progress',
  REJECTED: 'rejected',
  CLOSED: 'closed',
  COMPLETED: 'completed'
});
export const COMPLAINT_STATUS_FROM_UI = invert(COMPLAINT_STATUS_TO_UI);

export function mapPaymentMethod(method) {
  const parsed = PAYMENT_METHOD_FROM_UI[method];
  if (!parsed) throw new Error('Choose a valid payment method.');
  return parsed;
}

export function mapComplaintType(type) {
  const parsed = COMPLAINT_TYPE_FROM_UI[type];
  if (!parsed) throw new Error('Choose a valid request type.');
  return parsed;
}

export function mapComplaintStatus(status) {
  const parsed = COMPLAINT_STATUS_FROM_UI[status];
  if (!parsed) throw new Error('Choose a valid complaint status.');
  return parsed;
}
