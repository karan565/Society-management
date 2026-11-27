/** UTC date helpers shared by billing, finance and serializers. */
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export const dateOnly = (value) => (value ? value.toISOString().slice(0, 10) : null);
export const monthOf = (date) => date.toISOString().slice(0, 7);
export const currentMonth = () => monthOf(new Date());
export const todayUtc = () => new Date().toISOString().slice(0, 10);
/** 'YYYY-MM-DD' -> Date at 00:00 UTC. */
export const utcDate = (date) => new Date(`${date}T00:00:00.000Z`);
export const isFutureDate = (date) => utcDate(date) > utcDate(todayUtc());

/** [start, end) UTC range covering one 'YYYY-MM' month. */
export function monthRange(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  return { start: new Date(Date.UTC(year, monthNumber - 1, 1)), end: new Date(Date.UTC(year, monthNumber, 1)) };
}

/** Next 'YYYY-MM' after the given one. */
export function nextMonth(month) {
  const next = new Date(`${month}-01T00:00:00.000Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return monthOf(next);
}
