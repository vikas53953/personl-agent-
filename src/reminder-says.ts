import type { Repeat } from './store.js';
import type { ReminderRequest } from './reminders.js';
import { dayKey, formatWhen, saysTime, wall } from './time.js';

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

const joined = (parts: string[], lang: Lang): string => (parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} ${WORDS[lang].and} ${parts.at(-1)!}`);

/** A few wordings each, so that it does not read like a form. {x} is "task and time", {t} the task, {w} the time. */
const SET: Record<Lang, readonly string[]> = {
  en: ['{x}, done', 'done, {x}', 'got it, {x}'],
  hinglish: ['ho gaya, {x}', '{x}, set hai', 'done, {x}'],
  punjabi: ['ho gaya, {x}', '{x}, set aa', 'done, {x}'],
  hi: ['हो गया, {x}', '{x}, सेट है'],
  pa: ['ਹੋ ਗਿਆ, {x}', '{x}, ਸੈੱਟ ਆ'],
};
const MOVED: Record<Lang, readonly string[]> = {
  en: ['moved, {x} now', 'done, {x} now'],
  hinglish: ['badal diya, {t}, ab {w}', 'done, {t}, ab {w}'],
  punjabi: ['badal ditta, {t}, hun {w}', 'done, {t}, hun {w}'],
  hi: ['बदल दिया, {t}, अब {w}'],
  pa: ['ਬਦਲ ਦਿੱਤਾ, {t}, ਹੁਣ {w}'],
};
const GONE: Record<Lang, readonly string[]> = {
  en: ['cancelled, {x}', 'dropped, {x}'],
  hinglish: ['hata diya, {x}', 'cancel kar diya, {x}'],
  punjabi: ['hata ditta, {x}', 'cancel kar ditta, {x}'],
  hi: ['हटा दिया, {x}'],
  pa: ['ਹਟਾ ਦਿੱਤਾ, {x}'],
};
const A_REMINDER: Record<Lang, string> = { en: 'the reminder', hinglish: 'reminder', punjabi: 'reminder', hi: 'रिमाइंडर', pa: 'ਰਿਮਾਈਂਡਰ' };

const fill = (forms: readonly string[], pick: number, x: string, t = '', w = ''): string =>
  forms[Math.abs(pick) % forms.length]!.replace(/\{([xtw])\}/g, (_, k: string) => (k === 'x' ? x : k === 't' ? t : w));

/** Words that say nothing about which reminder is meant. */
const COMMON = new Set(['the', 'and', 'for', 'with', 'about', 'call', 'karna', 'karne', 'remind', 'reminder', 'लेना', 'करना']);
const wordsOf = (s = ''): Set<string> => new Set((s.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? []).filter((w) => !COMMON.has(w)));
const sameThing = (a: Told, b: Told): boolean => {
  if (!a.text || !b.text) return false;
  if (a.text.toLowerCase() === b.text.toLowerCase()) return true;
  // Every word of the shorter one, not one word: "dentist appointment" and "call the dentist about the report" are two things.
  const [few, many] = [wordsOf(a.text), wordsOf(b.text)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  return few.size > 0 && [...few].every((w) => many.has(w));
};
/** His own words ask for one to go. Then he is told that it went, whatever was set beside it. */
const asksToDrop = (his: string): boolean => /\b(?:cancel\w*|hata\w*|drop|delete|remove|scrap|radd)\b/i.test(his) || /हटा|कैंसल|कैंसिल|रद्द|ਹਟਾ|ਕੈਂਸਲ|ਰੱਦ/u.test(his);

/**
 * One line for everything that one message of his changed: what was set, moved and cancelled, each once. A cancelled one and a new
 * one about the same thing are a move, told with the new time alone, unless `his` words ask for one to go. `pick` chooses among the wordings.
 */
export function changeSays(set: readonly Told[], gone: readonly Told[], now: Date, tz: string, lang: Lang, pick = 0, his = ''): string {
  const left = [...gone];
  const moved: Told[] = [];
  const fresh: Told[] = [];
  const apart = asksToDrop(his);
  for (const r of set) {
    const at = apart ? -1 : left.findIndex((g) => sameThing(g, r));
    if (at >= 0) left.splice(at, 1);
    (at >= 0 ? moved : fresh).push(r);
  }
  const x = (r: Told): string => `${task(r) || A_REMINDER[lang]} ${whenSays(r, now, tz, lang, true)}`;
  const out: string[] = [];
  if (left.length > 0) out.push(fill(GONE[lang], pick, joined(left.map(x), lang)));
  if (moved.length === 1) out.push(fill(MOVED[lang], pick, x(moved[0]!), task(moved[0]!), whenSays(moved[0]!, now, tz, lang)));
  else if (moved.length > 1) fresh.unshift(...moved);
  if (fresh.length > 0) out.push(fill(SET[lang], pick, joined(fresh.map(x), lang)));
  return out.join('\n');
}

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

/** Words that say "it is done" or "I will tell you then", in the languages he writes in. "yes" and "no" are not here: they can be an answer. */
const DONE =
  /^(?:done|set|ok|okay|sure|got|sorted|noted|moved|changed|updated|cancelled|canceled|gone|dropped|locked|remind|reminder|reminders|reminding|ping|nudge|buzz|gaya|gayi|diya|diyi|ditta|ditti|dunga|dungi|dilaunga|yaad|badal|hata|theek|thik|हो|गया|गई|दिया|दी|ठीक|सेट|याद|रिमाइंडर|बदल|हटा|दिलाऊंगा|दिलाऊँगा|दूंगा|दूँगा|ਹੋ|ਗਿਆ|ਦਿੱਤਾ|ਠੀਕ|ਸੈੱਟ|ਯਾਦ|ਰਿਮਾਈਂਡਰ|ਬਦਲ|ਹਟਾ)$/iu;
/** Words that carry nothing by themselves beside those. Day names and numbers are not here: see `itsTime`. */
const SMALL =
  /^(?:i|ill|i'll|you|you'll|your|me|it|it's|its|that|then|the|a|an|at|for|to|on|by|will|is|are|was|have|from|now|and|all|it'll|am|pm|today|tonight|tomorrow|every|day|daily|ho|kar|hai|hain|aa|ko|ka|ki|ke|ab|hun|kal|aaj|ajj|raat|subah|shaam|savere|baje|vaje|roz|har|wala|wali|है|हैं|को|का|की|के|कर|अब|कल|आज|रात|सुबह|शाम|दोपहर|बजे|रोज़|हर|ਹੈ|ਨੂੰ|ਦਾ|ਦੀ|ਕਰ|ਹੁਣ|ਕੱਲ੍ਹ|ਅੱਜ|ਰਾਤ|ਸਵੇਰੇ|ਸ਼ਾਮ|ਵਜੇ|ਰੋਜ਼|ਹਰ|ਤੇ)$/iu;
/** "i'll give you a shout at 9 pm": its own promise at the reminder's time. */
const PROMISE = /^\W*(?:(?:and|so|ok|okay)\s+)?(?:i'll|i will|i'm going to|i'm gonna)\s/i;
/** Words that are part of such a promise. Any other word in it can be an answer ("i'll be honest, 9 pm is late for coffee"). */
const PROMISED = /^(?:so|i'm|going|gonna|give|shout|holler|text|message|msg|tell|let|know|poke|bug|wake|hit|up|yell)$/i;
const wordsIn = (s: string): string[] => s.toLowerCase().replace(/\u2019/g, "'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];

/** Every word and number that says when this reminder is due. */
function itsTime(r: Told, tz: string): string[] {
  const { y, mo, d, h, mi, dow } = wall(r.at, tz);
  const h12 = String(h % 12 || 12);
  const half = h < 12 ? 'am' : 'pm';
  const mm = String(mi).padStart(2, '0');
  const day = DAYS.en[dow]!;
  const names = r.repeat === 'weekdays' ? ['weekday', 'weekdays', 'monday', 'mon', 'friday', 'fri'] : [day, `${day}s`, day.slice(0, 3)];
  return [h12, h12 + half, h12.padStart(2, '0'), String(h).padStart(2, '0'), mm, mm + half, String(d), String(y), ...names, ...(Object.keys(DAYS) as Lang[]).flatMap((l) => [DAYS[l][dow]!, MONTHS[l][mo - 1]!])];
}

/**
 * Way "app": the brain's words without the parts that tell the reminder again. Only such parts go ("done", its time, "I'll ping you
 * at 9 pm"); any other word can be the answer to the rest of his message and stays, asked with a question mark or not.
 */
export function withoutRetelling(text: string, told: readonly Told[], now: Date, tz: string): string {
  const task = new Set(told.flatMap((r) => wordsIn(r.text ?? '')));
  const when = new Set(told.flatMap((r) => itsTime(r, tz)));
  const retells = (part: string): boolean => {
    const words = wordsIn(part);
    if (words.length === 0) return true;
    if (/[?？]/.test(part)) return false;
    // saysTime reads clocks in Latin letters only; the app's own way of writing it covers the other two.
    const time = told.some((r) => saysTime(part, r.at, tz, now) || part.includes(clockSays(r.at, tz, 'hi')) || part.includes(clockSays(r.at, tz, 'pa')));
    const promise = time && PROMISE.test(part.replace(/\u2019/g, "'"));
    // A day name or a number without the reminder's clock time beside it can be an answer ("which day is tomorrow").
    return (time || words.some((w) => DONE.test(w))) && words.every((w) => (promise && PROMISED.test(w)) || DONE.test(w) || SMALL.test(w) || task.has(w) || (time && when.has(w)));
  };
  // Whole sentences first, then what stands between commas, dashes and "and". A dot or comma inside a number or a name ends nothing.
  const sentences = text.match(/(?:[^.!?？।\n]|\.(?=\S))+[.!?？।\n\s]*|[.!?？।\n]\s*/gu) ?? [];
  const pieces = sentences.flatMap((s) => (retells(s) ? [''] : (s.match(/(?:[^,;\u2013\u2014]|,(?=\d))+[,;\u2013\u2014\s]*|[,;\u2013\u2014]\s*/gu) ?? []).flatMap((p) => p.split(/(?<=\s)(?=(?:and|aur|te)\s)/i)).map((p) => (retells(p) ? '' : p))));
  if (pieces.every(Boolean)) return text;
  const kept = pieces.join('').replace(/^[\s.,;!।\u2013\u2014]+(?:(?:and|aur|te)\s+)?|^(?:and|aur|te)\s+|[\s,;\u2013\u2014]+$/giu, '');
  return wordsIn(kept).length > 0 ? kept : '';
}

/** What one run of the brain changed in his reminders and has not told him yet (way "app"). */
export class ReminderNews {
  private set: (Told & { id: number; line: string })[] = [];
  private gone: (Told & { line: string })[] = [];
  private hint: unknown;
  /** What the lines he has been told were about. */
  readonly about: Told[] = [];
  /** What the brain said is left to answer beside the reminders. */
  rest: string[] = [];
  /** The lines he has been told. */
  readonly told: string[] = [];

  /** What the brain wrote beside its call: his language, and what else his message asks. */
  heard(lang: unknown, rest: unknown): void {
    if (typeof lang === 'string') this.hint = lang;
    const r = restOf(rest);
    if (r && !this.rest.includes(r)) this.rest.push(r);
  }
  /** `line`: the app's own full line for it, which the chat the model reads keeps. */
  wasSet(r: Told, id: number, line: string): void {
    this.set.push({ ...r, id, line });
  }
  /** One not told yet that goes on repeating as the one it stands for. */
  repeats(id: number, r: Told, line: string): void {
    this.set = this.set.map((x) => (x.id === id ? { ...x, at: r.at, repeat: r.repeat, line } : x));
  }
  wasCancelled(r: Told, line: string): void {
    this.gone.push({ ...r, line });
  }
  get waiting(): boolean {
    return this.set.length + this.gone.length > 0;
  }
  /** Everything not told yet, taken off the list. Give it back with `undo` when it could not be sent. */
  take(his: string, now: Date, tz: string): { says: string; lines: string[]; undo: () => void } {
    const { set, gone } = this;
    this.set = [];
    this.gone = [];
    const says = changeSays(set, gone, now, tz, langOf(his, this.hint), set[0]?.id ?? 0, his);
    this.told.push(says);
    this.about.push(...set, ...gone);
    return {
      says,
      lines: [...gone, ...set].map((x) => x.line),
      undo: () => {
        this.told.splice(this.told.indexOf(says), 1);
        this.set.unshift(...set);
        this.gone.unshift(...gone);
      },
    };
  }
}

/** What the brain wrote as `rest`: '' when it says that nothing else was asked. */
export function restOf(rest: unknown): string {
  const r = typeof rest === 'string' ? rest.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return /^(?:none|nothing|no|n\/a|-|\.)\.?$/i.test(r) ? '' : r;
}

/** What the tool's answer holds in way "brain": the stored day, time and words, in plain English for the model. */
export const storedSays = (r: ReminderRequest, tz: string): string =>
  `${JSON.stringify(r.text)} for ${formatWhen(r.at, tz)}${r.repeat === 'none' ? '' : `, ${r.repeat === 'weekdays' ? 'every weekday' : r.repeat === 'daily' ? 'every day' : 'every week'}`}${r.urgent ? ', urgent' : ''}`;
