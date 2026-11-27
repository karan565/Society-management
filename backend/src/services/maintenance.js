import { USER_ROLES, billInclude } from '../lib/constants.js';
import { currentMonth, monthOf, nextMonth, utcDate } from '../lib/dates.js';
import { AppError } from '../lib/http.js';
import { writeAudit } from '../lib/audit.js';
import { maintenanceAmountForMonth } from './billing.js';

const dueDateFor = (month) => utcDate(`${month}-10`);

/** Loads the society + resident and validates that `month` is inside the resident's billing period. */
export async function getResidentMonth(tx, societyId, userId, month) {
  const [society, resident] = await Promise.all([
    tx.society.findUnique({ where: { id: societyId }, include: { maintenanceOverrides: true } }),
    tx.user.findFirst({ where: { id: userId, societyId, role: USER_ROLES.RESIDENT } })
  ]);
  if (!society) throw new AppError(404, 'The society could not be found.', 'SOCIETY_NOT_FOUND');
  if (!resident) throw new AppError(404, 'The resident could not be found in this society.', 'RESIDENT_NOT_FOUND');

  const startMonth = [monthOf(society.createdAt), monthOf(resident.createdAt)].sort().pop();
  if (month < startMonth || month > currentMonth()) {
    throw new AppError(400, 'This maintenance month is outside the resident’s active billing period.', 'INVALID_BILLING_MONTH');
  }

  return { society, resident, amount: maintenanceAmountForMonth(society, month) };
}

/** Returns the month's unpaid bill (creating / refreshing it); rejects paid or already-requested months. */
export async function getOrCreateUnpaidBill(tx, societyId, resident, month, amount) {
  const bill = await tx.maintenanceBill.findUnique({
    where: { societyId_userId_month: { societyId, userId: resident.id, month } },
    include: { paymentRequest: true }
  });

  if (bill?.status === 'PAID') throw new AppError(409, 'This maintenance month is already paid.', 'BILL_ALREADY_PAID');
  if (bill?.paymentRequest?.status === 'PENDING')
    throw new AppError(409, 'A payment request for this month is already awaiting review.', 'REQUEST_PENDING');

  if (!bill) {
    return tx.maintenanceBill.create({
      data: { societyId, userId: resident.id, month, amount, dueDate: dueDateFor(month) },
      include: { paymentRequest: true }
    });
  }
  return tx.maintenanceBill.update({
    where: { id: bill.id },
    data: { amount, dueDate: dueDateFor(month) },
    include: { paymentRequest: true }
  });
}

/** Every 'YYYY-MM' from `fromMonth` through `toMonth`, inclusive. */
export function monthsBetween(fromMonth, toMonth) {
  const months = [];
  for (let cursor = fromMonth; cursor <= toMonth; cursor = nextMonth(cursor)) months.push(cursor);
  return months;
}

/** Applies a one-month or permanent maintenance rate inside a Serializable transaction. */
export async function applyMaintenanceSchedule(tx, { societyId, actorId, month, amount, applyPermanently }) {
  const residents = await tx.user.findMany({ where: { societyId, role: USER_ROLES.RESIDENT }, select: { id: true } });
  if (!residents.length) throw new AppError(409, 'Create resident accounts before setting maintenance.', 'NO_RESIDENTS');

  const months = monthsBetween(month, applyPermanently ? `${new Date().getFullYear()}-12` : month);
  const targetBills = await tx.maintenanceBill.findMany({
    where: { societyId, userId: { in: residents.map((resident) => resident.id) }, month: { in: months } },
    include: { paymentRequest: true }
  });
  const lockedBill = targetBills.find(
    (bill) => Number(bill.amount) !== amount && (bill.status === 'PAID' || bill.paymentRequest?.status === 'PENDING')
  );
  if (lockedBill) {
    const person = await tx.user.findUnique({ where: { id: lockedBill.userId }, select: { name: true, apartment: true } });
    throw new AppError(
      409,
      `Maintenance for ${person.apartment || person.name} in ${lockedBill.month} is already paid or has a payment request and cannot be changed.`,
      'BILL_LOCKED'
    );
  }

  await tx.society.update({
    where: { id: societyId },
    data: applyPermanently
      ? {
          maintenanceAmount: amount,
          maintenanceEffectiveFrom: month,
          maintenanceOverrides: { deleteMany: { month: { gte: month } } }
        }
      : {
          maintenanceOverrides: {
            upsert: {
              where: { societyId_month: { societyId, month } },
              create: { month, amount },
              update: { amount }
            }
          }
        }
  });

  await writeAudit(tx, {
    societyId,
    actorId,
    action: applyPermanently ? 'maintenance.permanent_rate_set' : 'maintenance.monthly_rate_set',
    entityType: 'Society',
    entityId: societyId,
    metadata: { month, amount, applyPermanently }
  });

  return tx.maintenanceBill.findMany({
    where: { societyId, month },
    include: billInclude,
    orderBy: [{ resident: { apartment: 'asc' } }]
  });
}
