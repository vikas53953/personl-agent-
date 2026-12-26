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
/** Another line that takes the time back: it opens with a "no", or has one beside a number or a word of correction. */
const NOT_FIRST = /^\W*(?:not|no|never|nahi|nahin|nai|cannot|can't|couldn't|won't|didn't)\b/i;
const TAKES_BACK = /\d|\b(?:set|galat|wrong|sorry|instead|time)\b|(?:^|[,.!?;:]\s*|\b(?:no|oh|hey|ok|arre)\s+)wait\b/i;
/** The time it is now, said in passing: "it's 3am and you're still up". */
const IT_IS = /\b(?:it['’]?s|it is)(?: (?:already|almost|nearly|just|only|like|past))? (\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?!\s*(?:reminder|alarm|ping))/gi;
const SAME_NOW_MS = 40 * 60_000;

/** `text` without the clock times that only say what time it is now (within 40 minutes of it). The time of the reminder itself is never taken out. */
function withoutNow(text: string, at: Date, tz: string, now: Date): string {
  const a = wall(at, tz);
  const n = wall(now, tz);
  return text.replace(IT_IS, (all, hour: string, min: string | undefined, half: string) => {
    const h = (Number(hour) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0);
    const mi = Number(min ?? 0);
    if (h === a.h && mi === a.mi) return all;
    const off = Math.abs((h - n.h) * 60 + mi - n.mi);
    return Math.min(off, 1440 - off) * 60_000 <= SAME_NOW_MS ? '' : all;
  });
}
const CALLED_OFF = /\b(?:cancel\w*|gone|dropped|removed|off|hata\w*|hat)\b/i;

/** A time right after one of these, or right before "se", is the one a move comes from: "from 10:40 to 10:03", "10:40 se 10:03". */
const OLD_BEFORE = /\b(?:from|instead of|was|pehle)\s+(?:the\s+)?$/i;
const OLD_AFTER = /^\s*(?:se\b|ki jagah\b|->|→)/i;

/**
 * The reply to a move names the old time too ("moved it to 10:03. the 10:40 one's cancelled"): `text` without the clock times of
 * the reminders cancelled in the same reply, so that the new one is not said a second time. Only where the reply calls that time off
 * or names it as the one the move comes from. Anything else stays, so a reply with the two times swapped still gets the app's own
 * line with the stored time under it: a time said twice is a small blemish, a hidden wrong time is not.
 */
export function withoutOldTimes(text: string, at: Date, gone: readonly Date[], tz: string): string {
  const a = wall(at, tz);
  const old = gone.map((g) => wall(g, tz)).filter((g) => g.h % 12 !== a.h % 12 || g.mi !== a.mi);
  if (old.length === 0) return text;
  const parts = text.split(/([.,](?!\d)|[;!\n])/).map((part) => {
    const off = CALLED_OFF.test(part) && clockTimes(part).length === 1;
    return part.replace(CLOCK, (all: string, ...rest: unknown[]) => {
      const [c] = clockTimes(all);
      if (!c || !old.some((g) => c.h % 12 === g.h % 12 && c.mi === g.mi && (c.half === undefined || (c.half === 'pm') === g.h >= 12))) return all;
      const pos = rest.at(-2) as number;
      return off || OLD_BEFORE.test(part.slice(0, pos)) || OLD_AFTER.test(part.slice(pos + all.length)) ? '' : all;
    });
  });
  // The new time itself called off: nothing is taken out.
  return parts.some((part) => clockTimes(part).length > 0 && CALLED_OFF.test(part)) ? text : parts.join('');
}
/** The time a correction leaves behind, right after the new one: ", not 9", " (not 9 pm)". */
const NOT_THAT_ONE = /(?<=\d\s*(?:am|pm)?)(?:,\s*|\s+|\s*\()not\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?(?:\s*(?:am|pm)\b|(?![\d:%]|\s*(?:min|hour|day|week)))\)?/gi;
const NUMBER_NO = /\b(?:receipt|bill|invoice|order|ticket|booking|flight|train|seat|room|gate|token|account|ref|reference|phone|serial|slip|parking)\s+no\b\.?|\bno\.?\s*[#:]?\s*(?=\d{5,})/gi;
/** Words that move the time beside them: "saade 5 baje" is 5:30, "5 baje se pehle" is before 5. */
const SHIFTED =
  /\b(?:sa+d+h?e|sawa|sava|pau?ne|half past|quarter)\b|\b(?:before|after|past|till|until)\s+\d|(?:am|pm|baje|\d)\s+(?:se|ke|ki)?\s*(?:pehle|pahle|baad)\b|\b(?:min|mins|minutes?|hours?|ghante)\s+(?:before|after|past|pehle|pahle|baad)\b|\b(?:or|ya)\s+\d/i;
/** Words for a part of the day. Wide on purpose: a false yes only shows one more line. */
const DAY_PART =
  /\b(?:subah|subha|subeh|sube|suba|savere|sawere|savera|sawera|early|dawn|fajr|morning|dopahar|dupahar|dopaher|dupeher|noon|afternoon|sham|shaam|shyam|evening|rat|raat|night|tonight|midnight|am|pm)\b|\b[ap]\.\s?m\b/i;
const UNSETTLED = /\b(?:early|dawn|fajr|noon|midnight|am|pm)\b|\b[ap]\.\s?m\b/i;
/** Parts of the day that settle which half of the clock is meant, with the hours each one can be. */
const PARTS: readonly [RegExp, (h: number) => boolean][] = [
  [/\b(?:subah|subha|subeh|sube|suba|savere|sawere|savera|sawera|morning)\b/i, (h) => h >= 4 && h < 12],
  [/\b(?:dopahar|dupahar|dopaher|dupeher|afternoon)\b/i, (h) => h >= 12 && h < 17],
  [/\b(?:sham|shaam|shyam|evening)\b/i, (h) => h >= 16 && h < 22],
  [/\btonight\b/i, (h) => h >= 17],
  [/\b(?:rat|raat|night)\b/i, (h) => h >= 19 || h < 4],
];
const PART_WORD =
  '(?:subah|subha|subeh|sube|suba|savere|sawere|savera|sawera|morning|dopahar|dupahar|dopaher|dupeher|afternoon|sham|shaam|shyam|evening|tonight|rat|raat|night)';
const PART_AT_TIME = new RegExp(`\\d(?: ?(?:baje|vaje|o'?clock))? (?:(?:in the|at|this) )?${PART_WORD}\\b|\\b${PART_WORD} (?:(?:ko|ke|mein|me|at) )?\\d{1,2}(?:[: ]|$)`, 'i');
const OTHER_DAY =
  /\b(?:tomorrow|next day|agle din|tmrw|tmr|kal|parso|parson|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)\b|\b\d{1,2}\s*may\b|\bmay\s*\d{1,2}\b|\b\d{1,2}[/.-]\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b/i;

/** M11: true when `text` names a day other than "today" (a weekday, a date, "tomorrow", "kal"). Read widely on purpose: a false yes only shows one more line. */
export function namesDay(text: string): boolean {
  return OTHER_DAY.test(text);
}

const NEAR_DAY = /\b(\d{1,2})(?:st|nd|rd|th)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * `text` without the dates that are the day of a thing and not of the reminder: a date of the last 60 days, in a line that does
 * not say the time ("done, 7pm" / "that's the parking receipt from 22 dec"). A reminder is never set for a day gone by.
 */
export function withoutPastDates(text: string, at: Date, tz: string, now: Date): string {
  const w = wall(now, tz);
  const today = Date.UTC(w.y, w.mo - 1, w.d);
  // "6.00%" and "$61.25" are amounts, not the 6th or the 25th.
  return text
    .replace(/[$₹€£]\s?\d[\d,]*\.\d+|\d[\d,]*\.\d+\s?%/g, ' ')
    .split('\n')
    .map((l) =>
      saysTime(l, at, tz, now)
        ? l
        : l.replace(NEAR_DAY, (all, d: string, mon: string) => {
            const m = MONTHS.indexOf(mon.toLowerCase());
            const gone = [w.y, w.y - 1].some((y) => {
              const days = (today - Date.UTC(y, m, Number(d))) / 86_400_000;
              return days > 0 && days <= 60;
            });
            return gone ? '' : all;
          }),
    )
    .join('\n');
}

/** The clock times written in digits in `text`. A bare number is not a time: it needs minutes, am/pm or "baje". */
function clockTimes(text: string): { h: number; mi: number; half: 'am' | 'pm' | undefined; zero: boolean }[] {
  const found: { h: number; mi: number; half: 'am' | 'pm' | undefined; zero: boolean }[] = [];
  for (const m of text.matchAll(CLOCK)) {
    if (m[2] === undefined && m[3] === undefined && m[4] === undefined) continue;
    const half = m[3] ? (m[3].toLowerCase().startsWith('a') ? 'am' : 'pm') : undefined;
    found.push({ h: Number(m[1]), mi: m[2] === undefined ? 0 : Number(m[2]), half, zero: m[1]!.startsWith('0') });
  }
  return found;
}

/**
 * M11: true only when `text` carries the clock time of `at`, and nothing that could be read another way.
 * It is strict on purpose, because a yes hides the app's own line with the stored time:
 * - exactly one clock time is in the text ("12:04 am", "10am", "22:00", "10 baje"), written in digits;
 * - with am or pm it must be the right half of the day; without, the hour must be the 24 hour one
 *   ("10:00" is 10 in the morning, "22:00" is 10 at night; "10 baje" for a 10 pm reminder is not enough);
 * - the minutes match; no "not" or "no" stands in the line with the time, and no other line takes it back
 *   (25 Dec, real chat: "sleep, not one last scroll" on the next line says nothing about the time);
 * - no word beside it moves it ("saade 5 baje", "10 min before 5:00").
 * Words alone ("in five minutes") do not count.
 * With `now`, a time without am or pm also counts when `at` is the next time a clock shows it, less than 12 hours away:
 * "done, 5:25" at 5:23 pm is 5:25 pm. A word for a part of the day must fit
 * the stored hour ("11:50 tonight" is 11:50 pm; "subah 10 baje" is never 10 pm). A leading 0 ("05:25") keeps the strict reading.
 */
export function saysTime(said: string, at: Date, tz: string, now?: Date): boolean {
  const text = now === undefined ? said : withoutNow(said, at, tz, now);
  if (SHIFTED.test(text)) return false;
  // "I set it for 10 pm, not 9" says 10 pm: read without the time it corrects. Never when that is the time of the reminder itself.
  const fixed = text.replace(NOT_THAT_ONE, (all, hour: string, min: string | undefined) => {
    const a = wall(at, tz);
    return Number(hour) % 12 === a.h % 12 && Number(min ?? 0) === a.mi ? all : '';
  });
  if (fixed !== text) return saysTime(fixed, at, tz, now);
  // "receipt no. 88213" is a number, not a "no".
  if (text.replace(NUMBER_NO, ' ').split('\n').some((line) => NOT.test(line) && (clockTimes(line).length > 0 || NOT_FIRST.test(line) || TAKES_BACK.test(line)))) return false;
  const w = wall(at, tz);
  const found = clockTimes(text);
  if (found.length !== 1) return false;
  const f = found[0]!;
  if (f.mi !== w.mi) return false;
  const parts = PARTS.filter(([word]) => word.test(text));
  if (now !== undefined && parts.some(([, fits]) => !fits(w.h))) return false;
  if (f.half === undefined) {
    if (f.h === w.h) return true;
    if (now === undefined || f.zero || f.h < 1 || f.h > 12) return false;
    // "11:50 tonight": the word says which half, so the time is as plain as "11:50 pm". Words that do not settle it keep the strict reading.
    // Only a word right at the time does that: "9:00. sleep well tonight" says nothing about which 9:00.
    if (PART_AT_TIME.test(text)) return f.h % 12 === w.h % 12 && !UNSETTLED.test(text);
    if (DAY_PART.test(text)) return false;
    const away = at.getTime() - now.getTime();
    return f.h % 12 === w.h % 12 && away > 0 && away < 12 * 3600_000;
  }
  if (f.h < 1 || f.h > 12) return false;
  return (f.h % 12) + (f.half === 'pm' ? 12 : 0) === w.h;
}

/** Opens a line that corrects or takes back what stands above it. */
const CORRECTS = /^\W*(?:not|no|never|nahi+n?|wait|actually|sorry|oops|correction|scratch that|make (?:it|that)|couldn['’]t|can['’]t|cannot|didn['’]t|won['’]t|galat)\b/i;
/** Words that may stand around a reminder's time without giving it to something else. */
const AROUND_TIME =
  /\b(?:done|set|setting|remind\w*|reminder|ping\w*|nudge\w*|yaad|alarm|buzz\w*|shout|call|moved|moving|shifted|pushed|changed|switched|bumped|updated|rescheduled|locked|booked|noted|sure|sorted|okay|cool|great|got|will|i['\u2019]?ll|you['\u2019]?ll|it['\u2019]?s|that['\u2019]?s|have|been|now|then|for|the|one|your|you|and|instead|tonight|today|aaj|raat|subah|shaam|baje|kar|diya|dunga|dungi|hai|theek|from|here|out|this|that|into|with|its|just|all)\b/giu;
/** The line is the time and at most one word of its own: "11:55 pm it is", "moved to 11:55 pm", "done, 11:40 pm". "the match starts at 11:40 pm" is not. */
function bareTime(line: string): boolean {
  if (/\b(?:as of|since|until|till|by|after|before|starts?|opens?|closes?|begins?|ends?|kick\w*)\b[^.]*\d/i.test(line)) return false;
  const left = line.replace(CLOCK, ' ').replace(AROUND_TIME, ' ').split(/[^\p{L}]+/u).filter((w) => w.length >= 3);
  return left.length <= 1;
}
/** The line gives a price, a share or a rate: it is about the news beside the reminder. */
const aboutFigures = (line: string): boolean => /[$\u20b9\u20ac\u00a3]\s?\d|\d\s?(?:%|percent\b|bps\b|k\b|bn\b|crore\b|lakh\b)/i.test(line);

/** "wait, that's friday", "no, friday": a day and hardly a word more. "no rate change since 4 dec" is news and takes nothing back. */
function dayTakenBack(line: string): boolean {
  if (!namesDay(line) || /\b(?:since|as of|until|till)\b/i.test(line) || aboutFigures(line)) return false;
  const left = line.replace(AROUND_TIME, ' ').split(/[^\p{L}]+/u).filter((w) => w.length >= 3 && !namesDay(w) && !/^(?:not|never|nahi+n?|wait|actually|sorry|oops|correction|scratch|make|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)$/i.test(w));
  return left.length <= 1;
}
/** Opens a line that is still about the thing above it: "that's tomorrow", "it's for friday". */
const GOES_ON = /^\W*(?:(?:and|so|but)\s+)?(?:it|that|this|which|woh|wo|ye|yeh)\b/i;

/**
 * One line or sentence of the reply tells the reminder by itself: the right clock time (`saysTime`), no other day, and either the thing
 * it is for or nothing else that the time could belong to (`bareTime`). The other lines may be about anything, also with clock times and dates of their own ("btc is at $61.25k, up
 * since 9:15 am", "rbi meets 5 feb at 10 am"; real Telegram, 26 Dec: the time told twice beside a news answer). They count against it
 * only when they take it back: a correction, another time for the same thing, or another day for "it".
 */
export function tellsReminder(text: string, what: string, at: Date, tz: string, now: Date): boolean {
  const wordsOf = (t: string): string[] => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !/^(?:the|and|for|you|your|his|her|about|with|call|check|take|get)$/.test(w));
  const mine = wordsOf(what);
  const about = (t: string): boolean => wordsOf(t).some((w) => mine.includes(w));
  const parts = text.split(/\n|(?<=[.!?])\s+/).filter((p) => p.trim() !== '');
  const right = (p: string): boolean => saysTime(p, at, tz, now) && !namesDay(p);
  return parts.some((p, i) => {
    if (!right(p) || !(about(p) || /\b(?:done|set|remind\w*|ping|nudge|yaad|moved|pushed|shifted)\b/i.test(p) || bareTime(p))) return false;
    return parts.every((o, j) => {
      if (j === i) return true;
      const clock = clockTimes(o).length > 0;
      if (CORRECTS.test(o)) return !clock && !dayTakenBack(o) && !about(o) && !/\b(?:set|remind\w*|time|ping)\b/i.test(o);
      if (about(o)) return !namesDay(o) && (!clock || saysTime(o, at, tz, now));
      // "that's 75 bps of hikes since october" goes on about the news, "that's for friday" about the reminder.
      if (GOES_ON.test(o)) return !dayTakenBack(o) && (!clock || saysTime(o, at, tz, now) || aboutFigures(o));
      return true;
    });
  });
}

const DAILY = /\b(?:every ?day|daily|each day|day after day|roz(?:ana)?|har (?:din|roz)|every (?:morning|evening|night|afternoon))\b/i;

/** One sentence of the reply says the right clock time and that it comes every day; no other line corrects it or gives it another time. */
export function tellsDaily(text: string, at: Date, tz: string, now: Date): boolean {
  const parts = text.split(/\n|(?<=[.!?])\s+/).filter((p) => p.trim() !== '');
  return parts.some((p, i) => DAILY.test(p) && saysTime(p, at, tz, now) && parts.every((o, j) => j === i || (!CORRECTS.test(o) && (clockTimes(o).length === 0 || saysTime(o, at, tz, now) || aboutFigures(o)))));
}
