const dateOf = day => new Date(day + "T00:00:00Z");

export const dateLabel = (date, options) => new Intl.DateTimeFormat(undefined, { timeZone: "UTC", ...options }).format(dateOf(date));

export function shiftMonth(month, delta) {
  const date = dateOf(month + "-01");
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}
