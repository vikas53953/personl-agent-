/** Wall-clock time in a named time zone. dow: 0 = Sunday. */
export interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  dow: number;
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function wall(date: Date, tz: string): Wall {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    y: Number(get('year')),
    mo: Number(get('month')),
    d: Number(get('day')),
    h: Number(get('hour')),
    mi: Number(get('minute')),
    dow: DOW.indexOf(get('weekday')),
  };
}

/** The instant at which the clock in `tz` shows the given wall time. */
export function wallToUtc(w: Pick<Wall, 'y' | 'mo' | 'd' | 'h' | 'mi'>, tz: string): Date {
  const target = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);
  let guess = target;
  for (let i = 0; i < 2; i++) {
    const shown = wall(new Date(guess), tz);
    guess -= Date.UTC(shown.y, shown.mo - 1, shown.d, shown.h, shown.mi) - target;
  }
  return new Date(guess);
}

/** "2026-12-11T09:00" to wall parts, or undefined when it is not a real date-time. */
export function parseLocal(s: string): Pick<Wall, 'y' | 'mo' | 'd' | 'h' | 'mi'> | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s);
  if (!m) return undefined;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(y, mo - 1, d, h, mi));
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) return undefined;
  return { y, mo, d, h, mi };
}

export function localIso(date: Date, tz: string): string {
  const w = wall(date, tz);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${w.y}-${p(w.mo)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`;
}

export function dayKey(date: Date, tz: string): string {
  return localIso(date, tz).slice(0, 10);
}

/** "6:00 pm" */
export function formatTime(date: Date, tz: string): string {
  const w = wall(date, tz);
  const h12 = w.h % 12 === 0 ? 12 : w.h % 12;
  return `${h12}:${String(w.mi).padStart(2, '0')} ${w.h < 12 ? 'am' : 'pm'}`;
}

/** "Thu 11 Dec, 9:00 am IST" */
export function formatWhen(date: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZoneName: 'short',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')}, ${formatTime(date, tz)} ${get('timeZoneName')}`;
}

export const QUIET_START_H = 22;
export const QUIET_END_H = 7;

/** Quiet hours are 22:00 to 07:00 in the owner's zone. */
export function inQuietHours(date: Date, tz: string): boolean {
  const h = wall(date, tz).h;
  return h >= QUIET_START_H || h < QUIET_END_H;
}

/**
 * M11: a reminder's time the short way a person texts it. "12:04 am" on the same day,
 * "tomorrow 9:00 am" for the next day, "wed 23 dec, 9:00 am" after that.
 */
export function shortWhen(at: Date, now: Date, tz: string): string {
  const time = formatTime(at, tz);
  if (dayKey(at, tz) === dayKey(now, tz)) return time;
  if (dayKey(at, tz) === dayKey(new Date(now.getTime() + 24 * 3600_000), tz)) return `tomorrow ${time}`;
  return formatWhen(at, tz).replace(/\s+\S+$/, '').toLowerCase();
}

/**
 * M11: true when `text` carries the clock time of `at` in digits: "12:04", "12.04", "0:04",
 * and for a full hour also "10am", "10 am", "10 baje", "22:00". Words alone ("in five minutes") do not count.
 */
export function saysTime(text: string, at: Date, tz: string): boolean {
  const w = wall(at, tz);
  const h12 = w.h % 12 === 0 ? 12 : w.h % 12;
  const hours = [...new Set([String(h12), String(w.h), String(w.h).padStart(2, '0')])].join('|');
  const mm = String(w.mi).padStart(2, '0');
  if (new RegExp(`(?<![\\d:.])(?:${hours})[:.]${mm}(?!\\d)`).test(text)) return true;
  if (w.mi !== 0) return false;
  return new RegExp(`(?<![\\d:.])(?:${hours})\\s*(?:am|pm|a\\.m\\.|p\\.m\\.|baje|vaje|o'?clock)(?![a-z])`, 'i').test(text);
}
