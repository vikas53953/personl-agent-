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
const CLOCK = /(?<![\d:.,/-])(\d{1,2})(?::(\d{2}))?(?:\s*(am|pm|a\.m\.|p\.m\.)(?![a-z])|\s*(baje|vaje|o'?clock)(?![a-z]))?(?!\d|:\d)/gi;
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

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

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
 *   (25 Dec, real chat: "bed, not one more episode" on the next line says nothing about the time);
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

/** What a reply has to tell of a reminder that was set. */
export interface TellWhat {
  text: string;
  at: Date;
  repeat: 'none' | 'daily' | 'weekdays' | 'weekly';
}

const DAILY = /\b(?:every ?day|daily|each day|roz(?:ana)?|har (?:din|roz)|every (?:morning|evening|night|afternoon))\b/i;
const WEEKDAYS = /\b(?:(?:every |each |on |all )?week ?days?|mon(?:day)?\s*(?:to|-|\u2013|through|till)\s*fri(?:day)?)\b/i;
const DAY_NAME = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?';
const WEEKLY = new RegExp(`\\b(?:every (?:single )?week|weekly|each week|har hafte|(?:every|each|har) ${DAY_NAME}|(?:mon|tues|wednes|thurs|fri|satur|sun)days)\\b`, 'i');
const repeatIn = (text: string): TellWhat['repeat'] => (WEEKDAYS.test(text) ? 'weekdays' : DAILY.test(text) ? 'daily' : WEEKLY.test(text) ? 'weekly' : 'none');

const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTH = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const DATED = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})[a-z]*\\b|\\b(${MONTH})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*(?::|am|pm))`, 'gi');
const NEXT_DAY = /\b(?:tomorrow|tmrw|tmr|next day|agle din|kal)\b/gi;
const NAMED_DAY = new RegExp(`\\b${DAY_NAME}s?\\b`, 'gi');
/** "first one on the 4th": a day of the month with no month beside it. Not "the 4th reminder" or "the 4th hike". */
const DAY_OF_MONTH = /\b(?:on|from|starting|the)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b(?=\s*(?:$|[,.;!)\n]|(?:at|from|for|and|then|onwards?)\b))/gi;

/** Does `text` name the day of `at`? 'none' when it names no day, 'wrong' when any day it names is another one or can't be read. */
function dayIn(text: string, at: Date, tz: string, now: Date): 'none' | 'right' | 'wrong' {
  const a = wall(at, tz);
  const weekday = WEEK[new Date(Date.UTC(a.y, a.mo - 1, a.d)).getUTCDay()]!;
  let named = false;
  let wrong = false;
  const is = (ok: boolean): string => {
    named = true;
    wrong ||= !ok;
    return ' ';
  };
  const rest = text
    .replace(DATED, (_all, d1?: string, m1?: string, m2?: string, d2?: string) => is(Number(d1 ?? d2) === a.d && MONTHS.indexOf((m1 ?? m2)!.toLowerCase()) + 1 === a.mo))
    // The next such day is meant: a reminder more than a month away is not plain from its number alone.
    .replace(DAY_OF_MONTH, (_all, d: string) => is(Number(d) === a.d && at.getTime() - now.getTime() < 31 * 24 * 3600_000))
    .replace(NEXT_DAY, () => is(dayKey(at, tz) === dayKey(new Date(now.getTime() + 24 * 3600_000), tz)))
    .replace(NAMED_DAY, (d: string) => is(d.toLowerCase().startsWith(weekday)));
  if (wrong || namesDay(rest)) return 'wrong';
  return named ? 'right' : 'none';
}

/** Words that may stand around a reminder's time without giving it to something else: small words, and what is said of setting one. */
const AROUND_TIME =
  /\b(?:done|set|setting|remind\w*|ping\w*|nudge\w*|yaad|alarm|buzz\w*|shout|fires?|comes?|goes|moved?|moving|shift(?:ed)?|push(?:ed)?|chang(?:e|ed)|switch(?:ed)?|bump(?:ed)?|updated?|rescheduled|locked|booked|noted|sure|sorted|ok|okay|cool|great|got|will|would|i|you|he|it|we|ll|s|m|re|ve|d|have|has|been|be|is|are|now|then|though|too|so|but|for|the|a|an|at|on|to|of|one|your|me|my|and|or|instead|today|tonight|from|here|out|this|that|into|in|with|its|just|all|only|at|first|next|starting|every|each|single|day|days|daily|week|weeks|weekly|weekdays?|morning|evening|night|noon|afternoon|time|exactly|sharp|aaj|kal|roz|har|din|raat|subah|shaam|sham|baje|kar|ke|ka|ko|ki|pe|par|diya|di|dunga|dungi|hai|hu|hoon|theek|bas)\b/giu;
/** What a bare correction or a denial opens with or holds. */
const DENY = /\b(?:not|no|never|nahi+n?|can(?:no|['\u2019])?t|couldn['\u2019]?t|didn['\u2019]?t|won['\u2019]?t|wasn['\u2019]?t|isn['\u2019]?t|failed)\b/giu;
const CORRECTING = /\b(?:did|do|does|go|goes|gone|went|through|work(?:ed|ing)?|able|yet|wait(?!\s+(?:for|till|until))|actually|sorry|oops|correction|scratch|make|meant|mean|galat|wrong|rather|hmm+|ah|oh|no|yes|yeah|haan)\b/giu;

/** The words of `line` that belong to something else than a reminder's time and day. */
function otherWords(line: string, also: readonly RegExp[] = []): string[] {
  let left = line.replace(DATED, ' ').replace(CLOCK, ' ').replace(NEXT_DAY, ' ').replace(NAMED_DAY, ' ');
  for (const words of [...also, AROUND_TIME]) left = left.replace(words, ' ');
  return left.split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');
}

/**
 * Did he settle himself, in `said`, which half of the day the clock time of `at` is in ("11:55 pm", "raat 9 baje", "21:00")? Not when he
 * wrote the same time for the other half as well.
 */
function saidHalf(said: string, at: Date, tz: string): boolean {
  const w = wall(at, tz);
  const same = clockTimes(said).filter((f) => f.h % 12 === w.h % 12 && f.mi === w.mi);
  const plain = same.filter((f) => f.half !== undefined || f.h > 12);
  if (plain.some((f) => (f.half === undefined ? f.h : (f.h % 12) + (f.half === 'pm' ? 12 : 0)) !== w.h)) return false;
  return plain.length > 0 || (same.length > 0 && PART_AT_TIME.test(said) && !UNSETTLED.test(said) && PARTS.every(([word, fits]) => !word.test(said) || fits(w.h)));
}
/** A time without am or pm: "11:55", and "at 9" when nothing after it makes the number a count of something. */
const BARE_TIME = /(?<![\d:.,/$\u20B9-])(?:([1-9]|1[0-2]):(\d{2})|(?<=\bat )([1-9]|1[0-2])(?=\s*(?:$|[,.;!?)\n]|(?:and|aur|for|on|to|today|tonight|tomorrow|every|starting|from|then|in the)\b)))(?![\d:]|[.,]\d|\s*(?:am|pm|a\.m|p\.m)\b)/gim;

/** "from 10 pm to 11:55 pm", "11:55 pm instead of 10": the time it was before is not a second time. */
const OLD_TIME = /\b(?:from|instead of)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?(?=\s|$|[,.)])/gi;

/**
 * Does the reply itself tell the reminder `r`? Then the app's own line with the time stays away. The checker's rule of 26 Dec, 6 pm: it
 * replaces a rule that asked whether the lines beside it look like news, and news has no end of wordings.
 *
 * 1. ONE sentence tells it when it alone has the right clock time, the right day if that is not today, the right repeat if it repeats,
 *    and names the thing, says it is set, or holds nothing else. With two reminders set (`others`) it must name the thing.
 *    What he wrote himself (`said`) need not be said back: after his "at 11:55 pm" a bare "11:55 it is" is plain, and after his "every
 *    monday at 8 am" so is "starts this monday at 8". The hour, and the day if it is not today, stay the reply's to tell.
 * 2. Then only another sentence about THIS reminder counts against it: one that names the thing with another time, day or repeat, or a
 *    bare correction or denial, with no word left beside time, day, small words and words of setting ("that's for friday", "actually
 *    11:55 pm", "couldn't set it"). Any other sentence belongs to something else, whatever times, days or figures it holds.
 */
export function tellsReminder(text: string, r: TellWhat, tz: string, now: Date, others: readonly TellWhat[] = [], said = ''): boolean {
  const wordsOf = (t: string): string[] => t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => [...w].length >= 3 && !/^(?:the|and|for|you|your|his|her|about|with|call|check|take|get|have|make|from|that|this)$/.test(w));
  const theirs = new Set(others.flatMap((o) => wordsOf(o.text)));
  const mine = wordsOf(r.text).filter((w) => !theirs.has(w));
  const same = (a: string, b: string): boolean => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));
  const about = (t: string): boolean => wordsOf(t).some((w) => mine.some((m) => same(w, m)));
  const today = dayKey(r.at, tz) === dayKey(now, tz);

  const w = wall(r.at, tz);
  const half = saidHalf(said, r.at, tz);
  const filled = (t: string): string =>
    half ? t.replace(BARE_TIME, (all, h?: string, mi?: string, alone?: string) => (Number(h ?? alone) % 12 === w.h % 12 && Number(mi ?? 0) === w.mi ? `${all} ${w.h < 12 ? 'am' : 'pm'}` : all)) : t;
  const series = (t: string): boolean => r.repeat !== 'none' && repeatIn(t) === 'none' && repeatIn(said) === r.repeat && /\b(?:starts?|starting|first)\b/i.test(t);

  const tells = (sentence: string): boolean => {
    // "no worries" denies nothing.
    const p = sentence.replace(/\bno (?:worries|problem|prob|stress|sweat|excuses|snooz\w*)\b/gi, ' ');
    if (/\?\s*$/.test(p) || !saysTime(p, r.at, tz, now) || (repeatIn(p) !== r.repeat && !series(p))) return false;
    const day = r.repeat === 'daily' || r.repeat === 'weekdays' ? 'right' : dayIn(p, r.at, tz, now);
    if (day === 'wrong' || (day === 'none' && (!today || r.repeat === 'weekly'))) return false;
    if (about(p)) return true;
    if (others.length > 0) return false;
    if (/\b(?:done|set|remind\w*|ping|nudge|yaad|moved|pushed|shifted)\b/i.test(p)) return true;
    return !/\b(?:as of|since|until|till|by|after|before)\b[^.]*\d/i.test(p) && otherWords(p).length <= 1 && (series(p) || !/\b(?:starts?|opens?|closes?|begins?|ends?|kick\w*)\b/i.test(p));
  };
  const saysOtherwise = (o: string): boolean => {
    const clock = clockTimes(o).length > 0 && !saysTime(o, r.at, tz, now);
    const repeats = repeatIn(o);
    const day = r.repeat === 'none' || r.repeat === 'weekly' ? dayIn(o, r.at, tz, now) === 'wrong' : false;
    const wrong = clock || day || (repeats !== 'none' && repeats !== r.repeat);
    if (about(o)) return wrong;
    if (otherWords(o, [DENY, CORRECTING]).length > 0) return false;
    return wrong || (new RegExp(DENY.source, 'iu').test(o) && /\b(?:set|remind\w*|ping|work\w*|done)\b/i.test(o));
  };

  const sentences = filled(text.replace(OLD_TIME, ' ')).split(/\n|(?<=[.!?])\s+/).filter((p) => p.trim() !== '');
  // "tea at 5:45 pm and dinner at 9 pm": a sentence with more than one time is read clause by clause.
  // A time without am or pm counts too: "tea at 10:11, dinner at 9 tonight" (a test chat, 29 Dec: "tonight" was held against the tea).
  const timesIn = (p: string): number => clockTimes(p).length + [...p.matchAll(BARE_TIME)].filter((m) => m[3] !== undefined).length;
  const parts = sentences.flatMap((p) => (timesIn(p) > 1 ? p.split(/[,;]\s+|\s+(?:and|aur|then|phir|&|\+)\s+/i).filter((c) => c.trim() !== '') : [p]));
  return parts.some((p, i) => tells(p) && !parts.some((o, j) => j !== i && saysOtherwise(o)));
}
