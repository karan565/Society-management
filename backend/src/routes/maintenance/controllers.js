import { prisma } from '../../db.js';
import { writeAudit } from '../../lib/audit.js';
import { USER_ROLES, billInclude } from '../../lib/constants.js';
import { isFutureDate, utcDate } from '../../lib/dates.js';
import { AppError, parseId } from '../../lib/http.js';
import { PAYMENT_METHOD_FROM_UI, PAYMENT_METHOD_TO_UI } from '../../lib/mappings.js';
import { serializeBill, serializeRevertedPayment } from '../../lib/serializers.js';
import { assertCurrentYear, recordBillPayment } from '../../services/billing.js';
import { queueAcceptedPaymentEmail } from '../../services/paymentEmail.js';
import { applyMaintenanceSchedule, getOrCreateUnpaidBill, getResidentMonth } from '../../services/maintenance.js';

const SERIALIZABLE = { isolationLevel: 'Serializable' };
const isResident = (req) => req.user.role === USER_ROLES.RESIDENT;
const residentFilter = (req) => (isResident(req) ? { userId: req.user.id } : {});

export async function listBills(req, res) {
  const [bills, revertedPayments] = await Promise.all([
    prisma.maintenanceBill.findMany({
      where: {
        societyId: req.societyId,
        OR: [{ status: 'PAID' }, { paymentRequest: { is: { status: 'PENDING' } } }],
        ...residentFilter(req)
      },
      include: billInclude,
      orderBy: [{ month: 'desc' }, { resident: { apartment: 'asc' } }]
    }),
    prisma.maintenancePayment.findMany({
      where: { societyId: req.societyId, status: 'REVERTED', ...residentFilter(req) },
      orderBy: [{ revertedAt: 'desc' }, { createdAt: 'desc' }]
    })
  ]);
  res.json({
    bills: bills.map(serializeBill),
    revertedPayments: revertedPayments.map(serializeRevertedPayment),
    currentYear: new Date().getFullYear()
  });
}

export async function getBill(req, res) {
  const bill = await prisma.maintenanceBill.findFirst({
    where: { id: parseId(req.params.billId, 'bill id'), societyId: req.societyId, ...residentFilter(req) },
    include: billInclude
  });
  if (!bill) throw new AppError(404, 'The maintenance bill could not be found.', 'BILL_NOT_FOUND');
  res.json({ bill: serializeBill(bill) });
}

export async function setMaintenanceSchedule(req, res) {
  const { month, amount, applyPermanently } = req.body;
  assertCurrentYear(month);

  const bills = await prisma.$transaction(
    (tx) => applyMaintenanceSchedule(tx, { societyId: req.societyId, actorId: req.user.id, month, amount, applyPermanently }),
    SERIALIZABLE
  );
  res.json({ month, amount, applyPermanently, bills: bills.map(serializeBill) });
}

export async function submitPaymentRequest(req, res) {
  const { month, method, paymentDate, reference, notes } = req.body;
  if (isFutureDate(paymentDate)) throw new AppError(400, 'Payment date cannot be in the future.', 'INVALID_PAYMENT_DATE');
  if (method !== 'Cash' && !reference)
    throw new AppError(400, `Enter the transaction or instrument details for ${method}.`, 'PAYMENT_REFERENCE_REQUIRED');

  const savedRequest = await prisma.$transaction(async (tx) => {
    const { resident, amount } = await getResidentMonth(tx, req.societyId, req.user.id, month);
    const bill = await getOrCreateUnpaidBill(tx, req.societyId, resident, month, amount);

    const data = {
      method: PAYMENT_METHOD_FROM_UI[method],
      paymentDate: utcDate(paymentDate),
      reference,
      notes,
      status: 'PENDING',
      submittedById: req.user.id,
      submittedAt: new Date(),
      reviewedById: null,
      reviewedAt: null
    };
    return tx.paymentRequest.upsert({ where: { billId: bill.id }, create: { billId: bill.id, ...data }, update: data });
  }, SERIALIZABLE);

  res.status(201).json({
    paymentRequest: {
      method,
      paymentDate,
      reference: savedRequest.reference,
      notes: savedRequest.notes,
      submittedAt: savedRequest.submittedAt.toISOString(),
      submittedBy: req.user.id
    }
  });
}

/** Records a manual payment for `bill` and returns the refreshed bill (shared by both mark-paid endpoints). */
async function recordManualPayment(tx, req, bill, details) {
  const paid = await recordBillPayment(tx, bill, details, req.user);
  await writeAudit(tx, {
    societyId: req.societyId,
    actorId: req.user.id,
    action: 'maintenance.payment_recorded',
    entityType: 'MaintenanceBill',
    entityId: bill.id,
    metadata: { amount: Number(bill.amount), method: details.method, receiptNo: paid.receiptNo }
  });
  return tx.maintenanceBill.findUnique({ where: { id: bill.id }, include: billInclude });
}

export async function markGeneratedBillPaid(req, res) {
  const { userId, month, ...details } = req.body;
  const result = await prisma.$transaction(async (tx) => {
    const { resident, amount } = await getResidentMonth(tx, req.societyId, userId, month);
    const bill = await getOrCreateUnpaidBill(tx, req.societyId, resident, month, amount);
    return recordManualPayment(tx, req, bill, details);
  }, SERIALIZABLE);
  void queueAcceptedPaymentEmail(result); // email + PDF receipt link; never blocks or fails the payment
  res.json({ bill: serializeBill(result) });
}

export async function markBillPaid(req, res) {
  const billId = parseId(req.params.billId, 'bill id');
  const result = await prisma.$transaction(async (tx) => {
    const bill = await tx.maintenanceBill.findFirst({
      where: { id: billId, societyId: req.societyId },
      include: { paymentRequest: true }
    });
    if (!bill) throw new AppError(404, 'The maintenance bill could not be found.', 'BILL_NOT_FOUND');
    return recordManualPayment(tx, req, bill, req.body);
  }, SERIALIZABLE);
  void queueAcceptedPaymentEmail(result); // email + PDF receipt link; never blocks or fails the payment
  res.json({ bill: serializeBill(result) });
}

export async function acceptPaymentRequest(req, res) {
  const billId = parseId(req.params.billId, 'bill id');
  const result = await prisma.$transaction(async (tx) => {
    const bill = await tx.maintenanceBill.findFirst({
      where: { id: billId, societyId: req.societyId },
      include: { paymentRequest: true }
    });
    if (!bill || bill.status !== 'PENDING' || bill.paymentRequest?.status !== 'PENDING')
      throw new AppError(409, 'There is no pending payment request for this bill.', 'REQUEST_NOT_PENDING');
    const request = bill.paymentRequest;
    const payment = await recordBillPayment(
      tx,
      bill,
      {
        method: PAYMENT_METHOD_TO_UI[request.method],
        paymentDate: request.paymentDate.toISOString().slice(0, 10),
        reference: request.reference,
        notes: request.notes
      },
      req.user,
      { fromRequest: true }
    );
    await writeAudit(tx, {
      societyId: req.societyId,
      actorId: req.user.id,
      action: 'maintenance.payment_request_accepted',
      entityType: 'MaintenanceBill',
      entityId: bill.id,
      metadata: { amount: Number(bill.amount), receiptNo: payment.receiptNo }
    });
    return tx.maintenanceBill.findUnique({ where: { id: bill.id }, include: billInclude });
  }, SERIALIZABLE);
  void queueAcceptedPaymentEmail(result); // email + PDF receipt link; never blocks or fails the payment
  res.json({ bill: serializeBill(result) });
}

export async function revertBillPayment(req, res) {
  const billId = parseId(req.params.billId, 'bill id');
  await prisma.$transaction(async (tx) => {
    const bill = await tx.maintenanceBill.findFirst({ where: { id: billId, societyId: req.societyId } });
    if (!bill || bill.status !== 'PAID') throw new AppError(409, 'Only accepted payments can be reverted.', 'PAYMENT_NOT_REVERTIBLE');
    const currentPayment = await tx.maintenancePayment.findFirst({
      where: { billId, status: 'RECORDED' },
      orderBy: { createdAt: 'desc' }
    });
    if (currentPayment) {
      await tx.maintenancePayment.update({
        where: { id: currentPayment.id },
        data: { status: 'REVERTED', revertedAt: new Date(), billId: null }
      });
    }
    await tx.maintenanceBill.delete({ where: { id: billId } });
    await writeAudit(tx, {
      societyId: req.societyId,
      actorId: req.user.id,
      action: 'maintenance.payment_reverted',
      entityType: 'MaintenanceBill',
      entityId: billId,
      metadata: {
        receiptNo: bill.receiptNo,
        amount: Number(bill.amount),
        month: bill.month,
        payment: currentPayment
          ? {
            method: currentPayment.method,
            reference: currentPayment.reference,
            notes: currentPayment.notes,
            paidAt: currentPayment.paidAt.toISOString()
          }
          : null
      }
    });
  }, SERIALIZABLE);
  res.json({ reverted: true });
}

export async function listBillPayments(req, res) {
  const billId = parseId(req.params.billId, 'bill id');
  const bill = await prisma.maintenanceBill.findFirst({
    where: { id: billId, societyId: req.societyId, ...residentFilter(req) },
    select: { id: true }
  });
  if (!bill) throw new AppError(404, 'The maintenance bill could not be found.', 'BILL_NOT_FOUND');
  const payments = await prisma.maintenancePayment.findMany({ where: { billId }, orderBy: { createdAt: 'desc' } });
  res.json({
    payments: payments.map((payment) => ({
      ...payment,
      amount: Number(payment.amount),
      method: PAYMENT_METHOD_TO_UI[payment.method],
      paidAt: payment.paidAt.toISOString(),
      revertedAt: payment.revertedAt?.toISOString()
    }))
  });
}
