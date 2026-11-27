/** Shared display formatters (previously copy-pasted in each view). */
export const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
export const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });

/** 'YYYY-MM' -> 'May 2026' */
export const monthLabel = (month) =>
  new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

/** 'YYYY-MM-DD' -> '10/05/2026' (local, en-IN) */
export const dateLabel = (date) => new Date(`${date}T00:00:00`).toLocaleDateString('en-IN');
