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

/** M11: clock times written in digits: "12:04", "10am", "10 am", "10 baje", "22:00". */
const CLOCK = /(?<![\d:.,/-])(\d{1,2})(?::(\d{2}))?(?:\s*(am|pm|a\.m\.|p\.m\.)(?![a-z])|\s*(baje|vaje|o'?clock)(?![a-z]))?(?![\d:])/gi;
const NOT = /\b(?:not|no|never|nahi|nahin|nai|cannot|can't|couldn't|won't|didn't)\b/i;
const OTHER_DAY =
  /\b(?:tomorrow|tmrw|tmr|kal|parso|parson|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)\b|\b\d{1,2}\s*may\b|\bmay\s*\d{1,2}\b|\b\d{1,2}[/.-]\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b/i;

/** M11: true when `text` names a day other than "today" (a weekday, a date, "tomorrow", "kal"). Read widely on purpose: a false yes only shows one more line. */
export function namesDay(text: string): boolean {
  return OTHER_DAY.test(text);
}

/**
 * M11: true only when `text` carries the clock time of `at`, and nothing that could be read another way.
 * It is strict on purpose, because a yes hides the app's own line with the stored time:
 * - exactly one clock time is in the text ("12:04 am", "10am", "22:00", "10 baje"), written in digits;
 * - with am or pm it must be the right half of the day; without, the hour must be the 24 hour one
 *   ("10:00" is 10 in the morning, "22:00" is 10 at night; "10 baje" for a 10 pm reminder is not enough);
 * - the minutes match; no "not" or "no" stands in the text.
 * Words alone ("in five minutes") do not count.
 */
export function saysTime(text: string, at: Date, tz: string): boolean {
  if (NOT.test(text)) return false;
  const w = wall(at, tz);
  const found: { h: number; mi: number; half: 'am' | 'pm' | undefined }[] = [];
  for (const m of text.matchAll(CLOCK)) {
    // A bare number is not a time: it needs minutes, am/pm or "baje".
    if (m[2] === undefined && m[3] === undefined && m[4] === undefined) continue;
    const half = m[3] ? (m[3].toLowerCase().startsWith('a') ? 'am' : 'pm') : undefined;
    found.push({ h: Number(m[1]), mi: m[2] === undefined ? 0 : Number(m[2]), half });
  }
  if (found.length !== 1) return false;
  const f = found[0]!;
  if (f.mi !== w.mi) return false;
  if (f.half === undefined) return f.h === w.h;
  if (f.h < 1 || f.h > 12) return false;
  return (f.h % 12) + (f.half === 'pm' ? 12 : 0) === w.h;
}
