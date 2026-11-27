import { FINANCIAL_TRANSACTION_TYPES } from '../lib/constants.js';
import { AppError } from '../lib/http.js';
import { MONTH_PATTERN } from '../lib/dates.js';

const { INCOME } = FINANCIAL_TRANSACTION_TYPES;

export const amountOf = (amount) => Number(amount ?? 0);

/** Validates a `month` query value. */
export function parseMonthParam(value) {
  if (typeof value !== 'string' || !MONTH_PATTERN.test(value))
    throw new AppError(400, 'Choose a month in YYYY-MM format.', 'INVALID_MONTH');
  return value;
}

/**
 * Net balance of recorded maintenance payments plus other income minus expenses.
 * Aggregated in the database (previously every transaction row was loaded into memory).
 * `before` limits the balance to entries dated strictly before that instant.
 */
export async function getFundBalance(db, societyId, { before } = {}) {
  const [payments, byType] = await Promise.all([
    db.maintenancePayment.aggregate({
      where: { status: 'RECORDED', societyId, ...(before ? { paidAt: { lt: before } } : {}) },
      _sum: { amount: true }
    }),
    db.financialTransaction.groupBy({
      by: ['type'],
      where: { societyId, ...(before ? { date: { lt: before } } : {}) },
      _sum: { amount: true }
    })
  ]);
  return byType.reduce(
    (total, row) => total + (row.type === INCOME ? amountOf(row._sum.amount) : -amountOf(row._sum.amount)),
    amountOf(payments._sum.amount)
  );
}

/** Month buckets (single pass) for the yearly summary. */
export function summarizeYear(year, payments, transactions) {
  const months = Array.from({ length: 12 }, (_, index) => ({
    month: `${year}-${String(index + 1).padStart(2, '0')}`,
    maintenanceIncome: 0,
    otherIncome: 0,
    expenses: 0
  }));
  const bucket = (date) => months[date.getUTCMonth()];
  for (const payment of payments) bucket(payment.paidAt).maintenanceIncome += amountOf(payment.amount);
  for (const transaction of transactions) {
    const target = bucket(transaction.date);
    if (transaction.type === INCOME) target.otherIncome += amountOf(transaction.amount);
    else target.expenses += amountOf(transaction.amount);
  }
  const totals = months.reduce(
    (sum, month) => ({
      maintenanceIncome: sum.maintenanceIncome + month.maintenanceIncome,
      otherIncome: sum.otherIncome + month.otherIncome,
      expenses: sum.expenses + month.expenses
    }),
    { maintenanceIncome: 0, otherIncome: 0, expenses: 0 }
  );
  return { months, totals };
}
