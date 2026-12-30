import type { Job, Repeat, Store } from './store.js';
import { formatTime, formatWhen, parseLocal, wall, wallToUtc } from './time.js';

const REPEATS: Repeat[] = ['none', 'daily', 'weekdays', 'weekly'];
const DIRECTIVE = /\[\[REMIND\s+(\{.*?\})\s*\]\]/gs;
const MAX_TEXT = 300;
const MAX_PER_REPLY = 5;

export interface ReminderRequest {
  at: Date;
  repeat: Repeat;
  text: string;
  urgent: boolean;
}

export interface Extracted {
  /** The reply with every directive removed. */
  text: string;
  requests: ReminderRequest[];
  /** How many directives were malformed or in the past. */
  rejected: number;
}

/**
 * The model asks for a reminder by writing [[REMIND {...}]] in its reply.
 * The app, not the model, validates it, stores it and writes the confirmation.
 * Call this only for replies to the owner's own words: a turn that read mail
 * or a web page must not be able to create reminders.
 * `asked` is when his message was taken up: "in 2 minutes" is counted from there, not from when the model got to it.
 * `carried`: the message is carried on after a restart, and `asked` is when he sent it. A span that is over is then not set.
 */
export function extractReminders(reply: string, tz: string, now: Date, asked: Date = now, carried = false): Extracted {
  const requests: ReminderRequest[] = [];
  let rejected = 0;
  for (const m of reply.matchAll(DIRECTIVE)) {
    const req = parseOne(m[1] ?? '', tz, now, asked, carried);
    if (req && requests.length < MAX_PER_REPLY) requests.push(req);
    else rejected++;
  }
  const text = reply.replace(DIRECTIVE, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text, requests, rejected };
}

/** The longest "in N minutes" taken as a count from now: a week. Anything longer is given as a clock time. */
const MAX_IN_MIN = 7 * 24 * 60;
/** How far a span and the clock time beside it may lie apart and still be the same ask. */
const SPAN_SLACK_MS = 150_000;

const SMALL_WORDS = /^(?:this|that|these|those|from|with|about|have|will|your|mine|than|then|when|also|wala|wali|photo|picture|thing|remind|reminder|yaad)$/;

/** Words that say nothing of what a reminder is about. */
const FILLERS = /^(?:a|an|the|to|for|of|at|on|in|and|or|my|me|i|it|his|her|him|them|go|do|get|ka|ki|ke|ko|hai|karna|karo|wala|wali|remind|reminder|yaad|please)$/;

/**
 * Is one reminder's text the other said shorter ("gym", "go to the gym")? Stricter than sameThing: "call the dentist" is not
 * "call the CA". On this a move drops the old one, so a doubt is a no.
 */
export function sameErrand(a: string, b: string): boolean {
  const words = (t: string): Set<string> => new Set((t.toLowerCase().match(/[\p{L}\p{M}\d]+/gu) ?? []).filter((w) => !FILLERS.test(w)));
  const [x, y] = [words(a), words(b)];
  const within = (p: Set<string>, q: Set<string>): boolean => p.size > 0 && [...p].every((w) => q.has(w));
  return a.trim().toLowerCase() === b.trim().toLowerCase() || within(x, y) || within(y, x);
}

/** Do two reminders' words speak of the same thing: the same text, or one word of four letters or more in both. */
export function sameThing(a: string, b: string): boolean {
  const words = (t: string): string[] => (t.toLowerCase().match(/[\p{L}\p{M}\d]{4,}/gu) ?? []).filter((w) => !SMALL_WORDS.test(w));
  const was = new Set(words(a));
  return a === b || words(b).some((w) => was.has(w));
}

/**
 * Two due times that are the same ask. Clock times are whole minutes and must be equal; a span counted from now is not,
 * and the same words worked out twice, seconds apart, land seconds apart.
 */
export function sameDue(a: Date, b: Date): boolean {
  const apart = Math.abs(a.getTime() - b.getTime());
  return apart === 0 || (apart <= 90_000 && (a.getTime() % 60_000 !== 0 || b.getTime() % 60_000 !== 0));
}

function parseOne(json: string, tz: string, now: Date, asked: Date, carried: boolean): ReminderRequest | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  const local = typeof o.at === 'string' ? parseLocal(o.at) : undefined;
  const repeat = (o.repeat ?? 'none') as Repeat;
  const text = typeof o.text === 'string' ? o.text.replace(/[\u0000-\u001f]/g, ' ').trim().replace(/\s+/g, ' ') : '';
  if (!REPEATS.includes(repeat) || !text || text.length > MAX_TEXT) return undefined;
  // "in 2 minutes": counted from the second he asked, not from the clock's whole minute, so it never comes up to a minute early.
  const within = typeof o.in_minutes === 'number' && Number.isFinite(o.in_minutes) && o.in_minutes > 0 && o.in_minutes <= MAX_IN_MIN ? o.in_minutes : undefined;
  if (within !== undefined && repeat === 'none') {
    const ms = Math.round(within * 60_000);
    const over = asked.getTime() + ms <= now.getTime();
    // A span already over when the model got to it is due now.
    const spanAt = new Date(Math.max(now.getTime(), asked.getTime() + ms));
    const clock = local ? wallToUtc(local, tz).getTime() : undefined;
    // The two must say the same moment. When they do not (2 written for "2 hours"), the clock time still to come wins.
    // On a message carried on after a restart the clock time may have been worked out from now: that is the same span too.
    const near = (t: number): boolean => clock !== undefined && Math.abs(clock - t) <= SPAN_SLACK_MS;
    if (clock === undefined || clock <= now.getTime() || (carried ? near(asked.getTime() + ms) || near(now.getTime() + ms) : near(spanAt.getTime()))) {
      return carried && over ? undefined : { at: spanAt, repeat, text, urgent: o.urgent === true };
    }
  }
  if (!local) return undefined;
  let at = wallToUtc(local, tz);
  if (at.getTime() <= now.getTime()) {
    if (repeat === 'none') return undefined;
    at = nextDue(at, repeat, tz, now);
  } else if (repeat === 'weekdays' && isWeekend(at, tz)) {
    at = nextDue(at, repeat, tz, now);
  }
  return { at, repeat, text, urgent: o.urgent === true };
}

export function isWeekend(date: Date, tz: string): boolean {
  const dow = wall(date, tz).dow;
  return dow === 0 || dow === 6;
}

/** The next time a repeating job is due, strictly after both `due` and `now`, at the same clock time. */
export function nextDue(due: Date, repeat: Repeat, tz: string, now: Date): Date {
  const w = wall(due, tz);
  const today = wall(now, tz);
  const step = repeat === 'weekly' ? 7 : 1;
  // Jump close to today first, so a very old job costs a few steps, not thousands.
  const daysApart = Math.floor((Date.UTC(today.y, today.mo - 1, today.d) - Date.UTC(w.y, w.mo - 1, w.d)) / 86_400_000);
  const start = Math.max(1, Math.floor(daysApart / step));
  for (let i = start; ; i++) {
    const day = new Date(Date.UTC(w.y, w.mo - 1, w.d + i * step));
    const next = wallToUtc(
      { y: day.getUTCFullYear(), mo: day.getUTCMonth() + 1, d: day.getUTCDate(), h: w.h, mi: w.mi },
      tz,
    );
    if (next.getTime() <= now.getTime() || next.getTime() <= due.getTime()) continue;
    if (repeat === 'weekdays' && isWeekend(next, tz)) continue;
    return next;
  }
}

const REPEAT_WORDS: Record<Repeat, string> = {
  none: '',
  daily: ', every day',
  weekdays: ', every weekday',
  weekly: ', every week',
};

/**
 * One line, always. A reminder he set goes out at its time, also at night (owner's decision,
 * 13 Dec 2026), so there is no quiet-hours note any more.
 */
export function confirmation(r: ReminderRequest, tz: string): string {
  let line = `Reminder set: ${formatWhen(r.at, tz)}${REPEAT_WORDS[r.repeat]}: ${r.text}`;
  if (r.urgent) line += ' (urgent)';
  return line;
}

/** One numbered line per reminder, as /reminders shows them. The brain is given the same lines (Sprint 4, S4-P1). */
export function reminderLines(jobs: Job[], tz: string): string[] {
  return jobs.map((j, i) => `${i + 1}. ${formatWhen(j.dueAt, tz)}${REPEAT_WORDS[j.repeat]}: ${j.text}${j.urgent ? ' (urgent)' : ''}`);
}

export function listText(jobs: Job[], tz: string): string {
  if (jobs.length === 0) return 'No reminders pending.';
  return `${reminderLines(jobs, tz).join('\n')}\nTo cancel one, send: /reminders cancel ${jobs.length}`;
}

/** The most reminders the brain is shown in one run: more would crowd out the chat. /reminders shows them all. */
export const NOTE_MAX = 30;
/** What the brain is shown in place of the words of a reminder that came from text he did not write. */
export const OUTSIDE_REMINDER = '(set from a card; its words came from text he did not write and are not shown here)';

/**
 * Sprint 4, S4-P1: his pending reminders and his morning brief setting, as the brain is given them each run,
 * beside what it remembers about him. The numbers are the ones /reminders shows and cancel_reminder takes.
 * `briefAt` and `eveningAt` are "HH:MM" or "off"; `city` is the brief's weather city, if any.
 */
export function settingsNote(jobs: Job[], tz: string, briefAt: string, city: string | undefined, eveningAt?: string): string {
  // Law 4: the words of a reminder set from a card for text he did not write are not his, so the brain is not shown them.
  jobs = jobs.map((j) => (j.outside ? { ...j, text: OUTSIDE_REMINDER } : j));
  const more = jobs.length - NOTE_MAX;
  const reminders =
    jobs.length === 0
      ? 'His pending reminders: none.'
      : ['His pending reminders:', ...reminderLines(jobs.slice(0, NOTE_MAX), tz), ...(more > 0 ? [`and ${more} more, which he sees with /reminders.`] : [])].join('\n');
  const brief = briefAt === 'off' ? 'His morning brief: off.' : `His morning brief: at ${briefAt}, ${city ? `with the weather for ${city}` : 'no city set, so no weather'}.`;
  // Left out where there is no evening brief (without the dashboard).
  const evening = eveningAt === undefined ? '' : `\nHis evening brief: ${eveningAt === 'off' ? 'off' : `at ${eveningAt}`}.`;
  return `${reminders}\n${brief}${evening}`;
}

const POLITE = '(?:\\s+(?:please|pls|plz|na|yaar|ji))?';
const MINE = '(?:(?:my|the|all|all my|all the|my pending|pending)\\s+)?';
const MERE = '(?:(?:mujhe|mainu|menu|zara|jara)\\s+)?(?:(?:mere|mera|meri|apne|saare|sare|saari|sari|sab|sabhi)\\s+){0,2}';
const DIKHAO =
  '(?:dikhao|dikha|dikhana|dikhado|dikha\\s+(?:do|de|dena|dijiye)|dikhaiye|batao|bata|batana|bata\\s+(?:do|de|dena)|btao|dasso|daso|dass|das|dass?\\s+(?:do|de|deo)|sunao|suna\\s+do)';
const LIST_WORDS = [
  // show my reminders, list reminders, show me all my reminders, can you show my reminders
  `(?:(?:can|could)\\s+you\\s+)?(?:please\\s+)?(?:show|list|see|view|display)(?:\\s+me)?\\s+${MINE}reminders?(?:\\s+list)?`,
  // my reminders, pending reminders, reminders, reminder list
  `${MINE}(?:reminders(?:\\s+list)?|reminder\\s+list)`,
  // what are my reminders, what reminders do i have
  `(?:what|which)\\s+(?:are|r)\\s+(?:my|the)\\s+(?:pending\\s+)?reminders`,
  `what(?:'s|s|\\s+is)\\s+(?:in\\s+|on\\s+)?my\\s+reminders?(?:\\s+list)?`,
  `(?:what|which)\\s+reminders\\s+(?:do\\s+i\\s+have|have\\s+i\\s+set|are\\s+(?:set|pending|there))`,
  `do\\s+i\\s+have\\s+any\\s+reminders?(?:\\s+(?:set|pending))?`,
  // mere reminders dikhao, reminders dikha do, reminders batao, mere reminders dasso
  `${MERE}reminders?(?:\\s+(?:ki|di)\\s+list)?\\s+${DIKHAO}`,
  `${DIKHAO}\\s+${MERE}reminders?`,
  `${MERE}reminders`,
  // mere reminders kya hain, mere reminders ki ne
  `${MERE}reminders?\\s+(?:kya\\s+(?:hai|hain|h)|kaun\\s+se\\s+(?:hai|hain)|ki\\s+(?:ne|han|hain)|kehde\\s+(?:ne|han))`,
];
const LIST_ASK = new RegExp(`^(?:${LIST_WORDS.join('|')})${POLITE}$`);
/** M12: the same bare ask in Devanagari and Gurmukhi. */
const LIST_ASK_SCRIPT =
  /^(?:(?:मुझे|ज़रा|जरा)\s+)?(?:(?:मेरे|मेरी|सारे|सभी|सब)\s+){0,2}(?:रिमाइंडर|रिमाइंडर्स|रिमाइन्डर)(?:\s+(?:दिखाओ|दिखा\s+दो|दिखाना|बताओ|बता\s+दो|क्या\s+(?:हैं|है)))$|^(?:(?:ਮੈਨੂੰ)\s+)?(?:(?:ਮੇਰੇ|ਸਾਰੇ)\s+){0,2}(?:ਰਿਮਾਈਂਡਰ|ਰਿਮਾਈਂਡਰਸ)(?:\s+(?:ਦਿਖਾਓ|ਦਿਖਾ\s+ਦੇ|ਦੱਸੋ|ਦੱਸ|ਕੀ\s+(?:ਨੇ|ਹਨ)))$/u;

/**
 * True when the WHOLE message asks to see the reminder list, in plain words: "show my reminders",
 * "mere reminders dikhao", "reminders dasso". The app then answers with the list itself, with no
 * model call. It is tight on purpose: a longer sentence that only mentions reminders ("remind me
 * to show my reminders list to Raj") is not a list request and goes to the model as before.
 */
export function asksForReminderList(message: string): boolean {
  const text = message
    .toLowerCase()
    .replace(/[\u2019`]/g, "'")
    .replace(/[\s.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // The bare word alone is too often an answer to a question ("notes or reminders?"), so it goes to the model.
  if (/^(?:the\s+)?reminders?(?:\s+list)?$/.test(text)) return false;
  return text.length <= 60 && LIST_ASK.test(text);
}

/** M12: the same ask in his own script. Apart, so that the path before M12 keeps its words. */
export const asksForListInScript = (message: string): boolean => LIST_ASK_SCRIPT.test(message.replace(/[\s.!?।]+$/u, '').replace(/\s+/g, ' ').trim().normalize('NFC'));

/** "Under 120 words" (spec F3-5), for every brief, plain or written by the model. */
export const BRIEF_WORDS = 119;
export const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Reminders due on the owner's today, in time order. These are his own words. */
export function dueToday(jobs: Job[], now: Date, tz: string): Job[] {
  const today = wall(now, tz);
  return jobs.filter((j) => {
    const w = wall(j.dueAt, tz);
    return w.y === today.y && w.mo === today.mo && w.d === today.d;
  });
}

/**
 * The morning brief. `extra` is the mail and calendar part, when there is one.
 * The whole thing stays under 120 words: if it runs long, later reminders are counted, not listed.
 * Empty when there is nothing to tell. His word, 18 Dec 2026: no "Good morning. No reminders today.", so the caller sends nothing.
 */
export function briefText(jobs: Job[], now: Date, tz: string, extra = ''): string {
  const due = dueToday(jobs, now, tz);
  const tail = extra ? ` ${extra}` : '';
  if (due.length === 0) return extra ? `Good morning.${tail}` : '';
  const items = due.map((j) => `${formatTime(j.dueAt, tz)} ${j.text}`);
  for (let shown = items.length; ; shown--) {
    const more = items.length - shown;
    const list = [...items.slice(0, shown), ...(more > 0 ? [`and ${more} more, see /reminders`] : [])].join('; ');
    const text = `Good morning. Reminders today: ${list}.${tail}`;
    if (words(text) <= BRIEF_WORDS || shown === 0) return text;
  }
}

/** Stores them and returns their job ids, in the same order. */
export function addAll(store: Store, requests: ReminderRequest[]): number[] {
  return requests.map((r) => store.addJob(r.at, r.repeat, r.text, r.urgent));
}
