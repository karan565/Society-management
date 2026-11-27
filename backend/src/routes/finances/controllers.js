import { prisma } from '../../db.js';
import { writeAudit } from '../../lib/audit.js';
import { FINANCIAL_TRANSACTION_TYPES, USER_ROLES } from '../../lib/constants.js';
import { monthRange, utcDate } from '../../lib/dates.js';
import { AppError, parseId } from '../../lib/http.js';
import { serializeTransaction } from '../../lib/serializers.js';
import { amountOf, getFundBalance, parseMonthParam, summarizeYear } from '../../services/finance.js';

const TRANSACTION_NOT_FOUND = () =>
  new AppError(404, 'The financial transaction could not be found.', 'TRANSACTION_NOT_FOUND');

/** Residents may only see finance details when the committee has made them visible. */
async function assertVisible(req) {
  if (req.user.role !== USER_ROLES.RESIDENT) return;
  const society = await prisma.society.findUnique({
    where: { id: req.societyId },
    select: { expensesVisibleToResidents: true }
  });
  if (!society?.expensesVisibleToResidents)
    throw new AppError(403, 'The society committee has not made financial transaction details visible.', 'FINANCE_DETAILS_HIDDEN');
}

const writableFields = (body) => ({
  type: body.type.toUpperCase(),
  title: body.title,
  amount: body.amount,
  date: utcDate(body.date),
  notes: body.notes
});

const auditTransaction = (tx, req, action, id, transaction) =>
  writeAudit(tx, {
    societyId: req.societyId,
    actorId: req.user.id,
    action,
    entityType: 'FinancialTransaction',
    entityId: id,
    metadata: { type: transaction.type, amount: amountOf(transaction.amount) }
  });

export async function getBalance(req, res) {
  res.json({ availableFund: await getFundBalance(prisma, req.societyId), currency: 'INR' });
}

export async function getMonthlySummary(req, res) {
  await assertVisible(req);
  const year = req.query.year === undefined ? new Date().getFullYear() : Number(req.query.year);
  if (!Number.isInteger(year) || year < 2000 || year > 9999) throw new AppError(400, 'Choose a valid year.', 'INVALID_YEAR');
  const range = { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) };
  const [payments, transactions] = await Promise.all([
    prisma.maintenancePayment.findMany({
      where: { status: 'RECORDED', societyId: req.societyId, paidAt: range },
      select: { amount: true, paidAt: true }
    }),
    prisma.financialTransaction.findMany({
      where: { societyId: req.societyId, date: range },
      select: { type: true, amount: true, date: true }
    })
  ]);
  const { months, totals } = summarizeYear(year, payments, transactions);
  res.json({ year, totals, months });
}

export async function getStatement(req, res) {
  await assertVisible(req);
  const month = parseMonthParam(req.query.month);
  const { start, end } = monthRange(month);
  const [openingBalance, receipts, transactions] = await Promise.all([
    getFundBalance(prisma, req.societyId, { before: start }),
    prisma.maintenancePayment.aggregate({
      where: { status: 'RECORDED', societyId: req.societyId, paidAt: { gte: start, lt: end } },
      _sum: { amount: true },
      _count: true
    }),
    prisma.financialTransaction.findMany({
      where: { societyId: req.societyId, date: { gte: start, lt: end } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }]
    })
  ]);
  const maintenanceIncome = amountOf(receipts._sum.amount);
  let balance = openingBalance + maintenanceIncome;
  const rows = [
    {
      id: `maintenance-${month}`,
      date: month,
      title: `Maintenance received (${receipts._count} payments)`,
      type: 'maintenance',
      credit: maintenanceIncome,
      debit: 0,
      balance
    },
    ...transactions.map((transaction) => {
      const isIncome = transaction.type === FINANCIAL_TRANSACTION_TYPES.INCOME;
      const amount = amountOf(transaction.amount);
      balance += isIncome ? amount : -amount;
      return {
        ...serializeTransaction(transaction),
        type: transaction.type.toLowerCase(),
        credit: isIncome ? amount : 0,
        debit: isIncome ? 0 : amount,
        balance
      };
    })
  ];
  res.json({ month, openingBalance, closingBalance: balance, rows });
}

export async function listTransactions(req, res) {
  await assertVisible(req);
  const where = { societyId: req.societyId };
  if (req.query.month) {
    const { start, end } = monthRange(parseMonthParam(req.query.month));
    where.date = { gte: start, lt: end };
  }
  const transactions = await prisma.financialTransaction.findMany({
    where,
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }]
  });
  res.json({ transactions: transactions.map(serializeTransaction) });
}

export async function getTransaction(req, res) {
  await assertVisible(req);
  const transaction = await prisma.financialTransaction.findFirst({
    where: { id: parseId(req.params.transactionId, 'transaction id'), societyId: req.societyId }
  });
  if (!transaction) throw TRANSACTION_NOT_FOUND();
  res.json({ transaction: serializeTransaction(transaction) });
}

export async function createTransaction(req, res) {
  const transaction = await prisma.$transaction(async (tx) => {
    const created = await tx.financialTransaction.create({
      data: { societyId: req.societyId, ...writableFields(req.body), createdById: req.user.id, updatedById: req.user.id }
    });
    await auditTransaction(tx, req, 'finance.transaction_created', created.id, created);
    return created;
  });
  res.status(201).json({ transaction: serializeTransaction(transaction) });
}

export async function updateTransaction(req, res) {
  const transactionId = parseId(req.params.transactionId, 'transaction id');
  const transaction = await prisma.$transaction(async (tx) => {
    const existing = await tx.financialTransaction.findFirst({
      where: { id: transactionId, societyId: req.societyId },
      select: { id: true }
    });
    if (!existing) throw TRANSACTION_NOT_FOUND();
    const updated = await tx.financialTransaction.update({
      where: { id: transactionId },
      data: { ...writableFields(req.body), updatedById: req.user.id }
    });
    await auditTransaction(tx, req, 'finance.transaction_updated', transactionId, updated);
    return updated;
  });
  res.json({ transaction: serializeTransaction(transaction) });
}

export async function deleteTransaction(req, res) {
  const transactionId = parseId(req.params.transactionId, 'transaction id');
  await prisma.$transaction(async (tx) => {
    const existing = await tx.financialTransaction.findFirst({ where: { id: transactionId, societyId: req.societyId } });
    if (!existing) throw TRANSACTION_NOT_FOUND();
    await tx.financialTransaction.delete({ where: { id: transactionId } });
    await auditTransaction(tx, req, 'finance.transaction_deleted', transactionId, existing);
  });
  res.status(204).end();
}
