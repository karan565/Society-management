import { dateOnly } from './dates.js';
import {
  COMPLAINT_STATUS_TO_UI,
  COMPLAINT_TYPE_TO_UI,
  PAYMENT_METHOD_TO_UI,
  ROLE_TO_UI
} from './mappings.js';

export function serializeSociety(society) {
  return {
    ...society,
    maintenanceAmount: Number(society.maintenanceAmount),
    maintenanceOverrides: (society.maintenanceOverrides || []).map((override) => ({
      month: override.month,
      amount: Number(override.amount)
    }))
  };
}

export function serializeUser(user) {
  return {
    id: user.id,
    societyId: user.societyId,
    name: user.name,
    email: user.email,
    role: ROLE_TO_UI[user.role] || user.role.toLowerCase(),
    title: user.title,
    apartment: user.apartment,
    phone: user.phone,
    isActive: user.isActive,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    ...(user.society ? { society: serializeSociety(user.society) } : {})
  };
}

export function serializeBill(bill) {
  return {
    id: bill.id,
    societyId: bill.societyId,
    userId: bill.userId,
    month: bill.month,
    amount: Number(bill.amount),
    status: bill.status.toLowerCase(),
    dueDate: dateOnly(bill.dueDate),
    paidAt: bill.paidAt?.toISOString(),
    paymentMethod: bill.paymentMethod ? PAYMENT_METHOD_TO_UI[bill.paymentMethod] : undefined,
    paymentReference: bill.paymentReference || undefined,
    paymentNotes: bill.paymentNotes || undefined,
    paymentAcceptedBy: bill.paymentAcceptedByName || undefined,
    paymentRecordedAt: bill.paymentRecordedAt?.toISOString(),
    receiptNo: bill.receiptNo || undefined,
    ...(bill.paymentRequest?.status === 'PENDING'
      ? {
          paymentRequest: {
            method: PAYMENT_METHOD_TO_UI[bill.paymentRequest.method],
            paymentDate: dateOnly(bill.paymentRequest.paymentDate),
            reference: bill.paymentRequest.reference,
            notes: bill.paymentRequest.notes,
            submittedAt: bill.paymentRequest.submittedAt.toISOString(),
            submittedBy: bill.paymentRequest.submittedById
          }
        }
      : {})
  };
}

export function serializeRevertedPayment(payment) {
  return {
    id: payment.id,
    userId: payment.userId,
    month: payment.month,
    amount: Number(payment.amount),
    method: PAYMENT_METHOD_TO_UI[payment.method],
    reference: payment.reference || undefined,
    receiptNo: payment.receiptNo,
    paidAt: payment.paidAt.toISOString(),
    revertedAt: payment.revertedAt?.toISOString()
  };
}

export function serializeTransaction(transaction) {
  return {
    id: transaction.id,
    societyId: transaction.societyId,
    type: transaction.type.toLowerCase(),
    title: transaction.title,
    amount: Number(transaction.amount),
    date: dateOnly(transaction.date),
    notes: transaction.notes,
    createdAt: transaction.createdAt.toISOString(),
    updatedAt: transaction.updatedAt.toISOString()
  };
}

export function serializeComplaint(complaint) {
  return {
    id: complaint.id,
    societyId: complaint.societyId,
    userId: complaint.userId,
    type: COMPLAINT_TYPE_TO_UI[complaint.type],
    title: complaint.title,
    description: complaint.description,
    status: COMPLAINT_STATUS_TO_UI[complaint.status],
    createdAt: complaint.createdAt.toISOString(),
    updatedAt: complaint.updatedAt.toISOString()
  };
}
