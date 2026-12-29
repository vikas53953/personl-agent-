import type { Repeat } from './store.js';
import type { ReminderRequest } from './reminders.js';
import { dayKey, formatWhen, wall } from './time.js';

/**
 * M12 (26 Dec 2026): what the app itself says about a reminder, in the language he writes in. Every line is made from what is
 * stored, never from a sentence of the model's. docs/feel/M12-one-speaker.md holds the bars.
 */

/** English, Hinglish in Latin letters, Hindi in Devanagari, Punjabi in Latin letters, Punjabi in Gurmukhi. */
export type Lang = 'en' | 'hinglish' | 'hi' | 'punjabi' | 'pa';

/** What a line needs to know of a reminder. */
export interface Told {
  at: Date;
  repeat: Repeat;
  /** Left out for one whose words he did not write. */
  text?: string;
  urgent?: boolean;
}

const PUNJABI = /\b(?:mainu|menu|tenu|dasso|dass|daso|kiven|kidda|karvayi|karvayin|karvade|karin|hunda|haiga|savere|saver|bhalke|vaje|jaan da|karan da|di list|ki (?:ne|han|hain)|kehde)\b/i;
const HINGLISH =
  /\b(?:mujhe|mera|mere|meri|kal|aaj|subah|shaam|sham|raat|baje|karna|karne|karo|kar|do|dena|dikhao|dikha|batao|bata|yaad|dila|dilana|nahi|nahin|haan|yaar|bhai|kya|hai|hain|ko|ka|ki|ke|wala|wali|hata|ghante|roz|har)\b/gi;

/** The language of his line. The script settles it when it is not Latin; in Latin letters `hint` (what the brain says) goes first. */
export function langOf(his: string, hint?: unknown): Lang {
  if (/\p{Script=Gurmukhi}/u.test(his)) return 'pa';
  if (/\p{Script=Devanagari}/u.test(his)) return 'hi';
  if (hint === 'english') return 'en';
  if (hint === 'hinglish') return 'hinglish';
  if (hint === 'punjabi') return 'punjabi';
  if (PUNJABI.test(his)) return 'punjabi';
  // "do" and "har" are English or a name too: one such word alone does not make a line Hinglish.
  return new Set((his.match(HINGLISH) ?? []).map((w) => w.toLowerCase())).size >= 2 || /\b(?:mujhe|mere|meri|mera|dikhao|batao|baje)\b/i.test(his) ? 'hinglish' : 'en';
}

const DAYS: Record<Lang, readonly string[]> = {
  en: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'],
  hinglish: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'],
  punjabi: ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'],
  hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
  pa: ['ਐਤਵਾਰ', 'ਸੋਮਵਾਰ', 'ਮੰਗਲਵਾਰ', 'ਬੁੱਧਵਾਰ', 'ਵੀਰਵਾਰ', 'ਸ਼ੁੱਕਰਵਾਰ', 'ਸ਼ਨੀਵਾਰ'],
};
const LATIN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTHS: Record<Lang, readonly string[]> = {
  en: LATIN_MONTHS,
  hinglish: LATIN_MONTHS,
  punjabi: LATIN_MONTHS,
  hi: ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'],
  pa: ['ਜਨਵਰੀ', 'ਫ਼ਰਵਰੀ', 'ਮਾਰਚ', 'ਅਪ੍ਰੈਲ', 'ਮਈ', 'ਜੂਨ', 'ਜੁਲਾਈ', 'ਅਗਸਤ', 'ਸਤੰਬਰ', 'ਅਕਤੂਬਰ', 'ਨਵੰਬਰ', 'ਦਸੰਬਰ'],
};
/** Morning, afternoon, evening, night. */
const PARTS = { hi: ['सुबह', 'दोपहर', 'शाम', 'रात'], pa: ['ਸਵੇਰੇ', 'ਦੁਪਹਿਰੇ', 'ਸ਼ਾਮ', 'ਰਾਤ'] } as const;

const WORDS: Record<Lang, { tomorrow: string; tonight: string; daily: string; weekdays: string; every: string; from: string; and: string; urgent: string }> = {
  en: { tomorrow: 'tomorrow', tonight: 'tonight', daily: 'every day', weekdays: 'every weekday', every: 'every', from: 'from', and: 'and', urgent: 'urgent' },
  hinglish: { tomorrow: 'kal', tonight: 'aaj raat', daily: 'roz', weekdays: 'mon se fri', every: 'har', from: 'from', and: 'aur', urgent: 'urgent' },
  punjabi: { tomorrow: 'kal', tonight: 'ajj raat', daily: 'roz', weekdays: 'mon to fri', every: 'har', from: 'from', and: 'te', urgent: 'urgent' },
  hi: { tomorrow: 'कल', tonight: 'आज', daily: 'रोज़', weekdays: 'सोमवार से शुक्रवार', every: 'हर', from: 'शुरू', and: 'और', urgent: 'ज़रूरी' },
  pa: { tomorrow: 'ਕੱਲ੍ਹ', tonight: 'ਅੱਜ', daily: 'ਰੋਜ਼', weekdays: 'ਸੋਮਵਾਰ ਤੋਂ ਸ਼ੁੱਕਰਵਾਰ', every: 'ਹਰ', from: 'ਸ਼ੁਰੂ', and: 'ਤੇ', urgent: 'ਜ਼ਰੂਰੀ' },
};

const DAY_MS = 86_400_000;

/** "9 am", "11:40 pm", "सुबह 9 बजे". */
export function clockSays(at: Date, tz: string, lang: Lang): string {
  const { h, mi } = wall(at, tz);
  const clock = `${h % 12 === 0 ? 12 : h % 12}${mi === 0 ? '' : `:${String(mi).padStart(2, '0')}`}`;
  if (lang !== 'hi' && lang !== 'pa') return `${clock} ${h < 12 ? 'am' : 'pm'}`;
  const part = h >= 4 && h < 12 ? 0 : h >= 12 && h < 16 ? 1 : h >= 16 && h < 20 ? 2 : 3;
  return `${PARTS[lang][part]} ${clock} ${lang === 'hi' ? 'बजे' : 'ਵਜੇ'}`;
}

function dateSays(at: Date, now: Date, tz: string, lang: Lang): string {
  const w = wall(at, tz);
  const day = DAYS[lang][w.dow]!;
  const far = w.y !== wall(now, tz).y && at.getTime() - now.getTime() > 180 * DAY_MS;
  return `${MONTHS[lang] === LATIN_MONTHS ? day.slice(0, 3) : day} ${w.d} ${MONTHS[lang][w.mo - 1]}${far ? ` ${w.y}` : ''}`;
}

/** When it is due, as he would write it: "11:40 pm", "tomorrow 9 am", "mon 28 dec 9 am", "every monday 8 am". `glue`: English "at" before the clock. */
export function whenSays(r: Told, now: Date, tz: string, lang: Lang, glue = false): string {
  const w = WORDS[lang];
  const clock = `${glue && lang === 'en' ? 'at ' : ''}${clockSays(r.at, tz, lang)}`;
  const urgent = r.urgent ? `, ${w.urgent}` : '';
  const ahead = r.at.getTime() - now.getTime();
  if (r.repeat !== 'none') {
    const how = r.repeat === 'daily' ? w.daily : r.repeat === 'weekdays' ? w.weekdays : `${w.every} ${DAYS[lang][wall(r.at, tz).dow]}`;
    // Said only when the first one is later than he would expect from the words alone.
    const late = ahead > (r.repeat === 'daily' ? 1 : r.repeat === 'weekdays' ? 3 : 7) * DAY_MS + 60_000;
    const date = late ? dateSays(r.at, now, tz, lang) : '';
    return `${how} ${clock}${late ? (lang === 'hi' || lang === 'pa' ? `, ${date} ${lang === 'hi' ? 'से' : 'ਤੋਂ'}` : `, ${w.from} ${date}`) : ''}${urgent}`;
  }
  if (dayKey(r.at, tz) === dayKey(now, tz)) return `${clock}${urgent}`;
  if (dayKey(r.at, tz) === dayKey(new Date(now.getTime() + DAY_MS), tz)) {
    // 12:30 am asked for in the evening is this night to everyone, and "tomorrow" would read as a day later.
    const night = wall(r.at, tz).h < 4 && wall(now, tz).h >= 18;
    return `${night ? w.tonight : w.tomorrow} ${clock}${urgent}`;
  }
  return `${dateSays(r.at, now, tz, lang)} ${clock}${urgent}`;
}

const LONGEST = 70;
/** The reminder's own words, short enough for one line. */
function task(r: Told): string {
  const t = (r.text ?? '').replace(/[\s.]+$/, '');
  if ([...t].length <= LONGEST) return t;
  return `${[...t].slice(0, LONGEST).join('').replace(/\s+\S*$/, '')}...`;
}

/** {x} is the task and its time. */
const SET: Record<Lang, string> = { en: '{x}, done', hinglish: 'ho gaya, {x}', punjabi: 'ho gaya, {x}', hi: 'हो गया, {x}', pa: 'ਹੋ ਗਿਆ, {x}' };
const A_REMINDER: Record<Lang, string> = { en: 'the reminder', hinglish: 'reminder', punjabi: 'reminder', hi: 'रिमाइंडर', pa: 'ਰਿਮਾਈਂਡਰ' };

/** One reminder that was set, as one line: only for when the brain sent no words at all. */
export const setSays = (r: Told, now: Date, tz: string, lang: Lang): string => SET[lang].replace('{x}', () => `${task(r) || A_REMINDER[lang]} ${whenSays(r, now, tz, lang, true)}`);

const NONE: Record<Lang, string> = {
  en: 'nothing set right now',
  hinglish: 'abhi koi reminder nahi hai',
  punjabi: 'hun koi reminder nahi haiga',
  hi: 'अभी कोई रिमाइंडर नहीं है',
  pa: 'ਹੁਣ ਕੋਈ ਰਿਮਾਈਂਡਰ ਨਹੀਂ ਹੈ',
};
const HEAD: Record<Lang, readonly [string, string]> = {
  en: ['just this one:', 'here you go:'],
  hinglish: ['bas ye ek hai:', 'ye rahe:'],
  punjabi: ['bas ik hai:', 'aah ne:'],
  hi: ['बस यह एक है:', 'ये रहे:'],
  pa: ['ਬੱਸ ਇੱਕ ਹੈ:', 'ਆਹ ਨੇ:'],
};

/** His list, for a bare "show my reminders". The numbers are the ones the brain sees and cancels by. */
export function listSays(jobs: readonly { dueAt: Date; repeat: Repeat; text: string; urgent: boolean }[], now: Date, tz: string, lang: Lang): string {
  if (jobs.length === 0) return NONE[lang];
  return [HEAD[lang][jobs.length === 1 ? 0 : 1], ...jobs.map((j, i) => `${i + 1}. ${j.text}, ${whenSays({ at: j.dueAt, repeat: j.repeat, urgent: j.urgent }, now, tz, lang)}`)].join('\n');
}

/** What the brain wrote as `rest`: '' when it says that nothing else was asked. */
export function restOf(rest: unknown): string {
  const r = typeof rest === 'string' ? rest.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return /^(?:none|nothing|no|n\/a|-|\.)\.?$/i.test(r) ? '' : r;
}

/**
 * For the log only: how many of these reminders were told without their hour, as 9 or 21 in any of the scripts he reads. A sign to look at,
 * never a verdict: "in ten minutes" and "noon" count too. Nothing in the chat hangs on it.
 */
export function withoutTheirHour(sent: string, set: readonly { at: Date }[], tz: string): number {
  const plain = sent.replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x966)).replace(/[\u0A66-\u0A6F]/g, (d) => String(d.charCodeAt(0) - 0xa66));
  const numbers = new Set((plain.match(/\d+/g) ?? []).map(Number));
  return set.filter((r) => {
    const { h } = wall(r.at, tz);
    return !numbers.has(h) && !numbers.has(h % 12 || 12);
  }).length;
}

/** What the tool's answer holds in way "brain": the stored day, time and words, in plain English for the model. */
export const storedSays = (r: ReminderRequest, tz: string): string =>
  `${JSON.stringify(r.text)} for ${formatWhen(r.at, tz)}${r.repeat === 'none' ? '' : `, ${r.repeat === 'weekdays' ? 'every weekday' : r.repeat === 'daily' ? 'every day' : 'every week'}`}${r.urgent ? ', urgent' : ''}`;
