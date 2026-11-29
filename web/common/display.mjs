export function todayIn(timeZone, now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric", month: "2-digit", day: "2-digit", timeZone
  }).formatToParts(now);
  const read = name => parts.find(part => part.type === name).value;
  return [read("year"), read("month").padStart(2, "0"), read("day").padStart(2, "0")].join("-");
}

export function addDays(date, days) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function safeLink(value) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return "";
  }
  return "";
}
