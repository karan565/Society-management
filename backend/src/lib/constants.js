export const USER_ROLES = Object.freeze({
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
  RESIDENT: 'RESIDENT'
});

export const FINANCIAL_TRANSACTION_TYPES = Object.freeze({ INCOME: 'INCOME', EXPENSE: 'EXPENSE' });

export const userSelect = {
  id: true,
  societyId: true,
  name: true,
  email: true,
  role: true,
  title: true,
  apartment: true,
  phone: true,
  isActive: true,
  createdAt: true,
  updatedAt: true
};

export const societySelect = {
  id: true,
  name: true,
  address: true,
  isActive: true,
  expensesVisibleToResidents: true,
  maintenanceAmount: true,
  initialMaintenanceAmount: true,
  maintenanceEffectiveFrom: true,
  maintenanceOverrides: { select: { month: true, amount: true } },
  createdAt: true,
  updatedAt: true
};

export const residentSummarySelect = { id: true, name: true, email: true, apartment: true, phone: true };

export const billInclude = {
  paymentRequest: true,
  resident: { select: residentSummarySelect }
};
