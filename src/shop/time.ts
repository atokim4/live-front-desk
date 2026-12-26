/**
 * Appointment times are stored as shop wall-clock strings ("YYYY-MM-DDTHH:mm") in the shop's
 * time zone. Wall-clock arithmetic is done on UTC dates so DST never shifts a slot.
 */

export interface LocalDateTime {
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
}

// Building a formatter costs far more than using one, and the free plan gives a request 10 ms.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formatters.set(timeZone, f);
  }
  return f;
}

export function localNow(timeZone: string, now: Date): LocalDateTime {
  const parts = formatter(timeZone).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

export function toStamp({ date, time }: LocalDateTime): string {
  return `${date}T${time}`;
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidDate(date: string): boolean {
  if (!DATE.test(date)) return false;
  const d = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(date);
}

export function isValidStamp(stamp: string): boolean {
  const m = STAMP.exec(stamp);
  if (!m) return false;
  const [, , , , hh, mm] = m;
  return isValidDate(stamp.slice(0, 10)) && Number(hh) < 24 && Number(mm) < 60;
}

function stampToUtc(stamp: string): Date {
  return new Date(`${stamp}:00Z`);
}

export function addMinutes(stamp: string, minutes: number): string {
  return new Date(stampToUtc(stamp).getTime() + minutes * 60_000).toISOString().slice(0, 16);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** ISO weekday: 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: string): 1 | 2 | 3 | 4 | 5 | 6 | 7 {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return (day === 0 ? 7 : day) as 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

export function weekdayName(date: string): string {
  return DAY_NAMES[isoWeekday(date) - 1]!;
}

const LOOSE_STAMP =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Models often send a full ISO timestamp ("2027-01-13T11:00:00", "…Z", "…+01:00") where a wall-clock
 * "YYYY-MM-DDTHH:mm" is expected. Accept those forms: seconds must be zero (slots start on whole minutes),
 * an explicit offset is an exact instant and is converted to shop local time. Anything else -> null.
 */
export function normalizeStamp(input: string, timeZone: string): string | null {
  const m = LOOSE_STAMP.exec(input.trim());
  if (!m) return null;
  const [, date, hh, mm, ss, frac, zone] = m;
  if (Number(ss ?? 0) !== 0 || Number(frac ?? 0) !== 0) return null;
  const stamp = `${date}T${hh}:${mm}`;
  if (!isValidStamp(stamp)) return null;
  if (!zone) return stamp;
  const offset = zone.toUpperCase() === "Z" ? "+00:00" : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
  if (Number(offset.slice(1, 3)) > 14 || Number(offset.slice(4)) > 59) return null;
  const instant = new Date(`${stamp}:00${offset}`);
  if (Number.isNaN(instant.getTime())) return null;
  return toStamp(localNow(timeZone, instant));
}

/** "YYYY-MM-DD", also when the model appends a time ("2027-01-13T00:00:00"). Invalid -> null. */
export function normalizeDate(input: string): string | null {
  const date = input.trim().slice(0, 10);
  const rest = input.trim().slice(10);
  if (rest && !/^[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.test(rest)) return null;
  return isValidDate(date) ? date : null;
}

export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Tuesday 29 December, 10:30" */
export const spoken = (stamp: string): string =>
  `${weekdayName(stamp.slice(0, 10))} ${Number(stamp.slice(8, 10))} ${MONTHS[Number(stamp.slice(5, 7)) - 1]}, ${stamp.slice(11, 16)}`;
