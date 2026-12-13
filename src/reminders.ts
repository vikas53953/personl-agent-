import type { Job, Repeat, Store } from './store.js';
import { formatTime, formatWhen, inQuietHours, parseLocal, wall, wallToUtc } from './time.js';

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
 */
export function extractReminders(reply: string, tz: string, now: Date): Extracted {
  const requests: ReminderRequest[] = [];
  let rejected = 0;
  for (const m of reply.matchAll(DIRECTIVE)) {
    const req = parseOne(m[1] ?? '', tz, now);
    if (req && requests.length < MAX_PER_REPLY) requests.push(req);
    else rejected++;
  }
  const text = reply.replace(DIRECTIVE, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text, requests, rejected };
}

function parseOne(json: string, tz: string, now: Date): ReminderRequest | undefined {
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
  if (!local || !REPEATS.includes(repeat) || !text || text.length > MAX_TEXT) return undefined;
  let at = wallToUtc(local, tz);
  if (at.getTime() <= now.getTime()) {
    if (repeat === 'none') return undefined;
    at = nextDue(at, repeat, tz, now);
  } else if (repeat === 'weekdays' && isWeekend(at, tz)) {
    at = nextDue(at, repeat, tz, now);
  }
  return { at, repeat, text, urgent: o.urgent === true };
}

function isWeekend(date: Date, tz: string): boolean {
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

export function confirmation(r: ReminderRequest, tz: string): string {
  let line = `Reminder set: ${formatWhen(r.at, tz)}${REPEAT_WORDS[r.repeat]}: ${r.text}`;
  if (r.urgent) line += ' (urgent)';
  else if (r.repeat !== 'none' && inQuietHours(r.at, tz)) {
    line += '\nThat is inside quiet hours (10 pm to 7 am), so each time it will reach you at 7:00 am. Say "urgent" if you want it on time.';
  }
  return line;
}

export function listText(jobs: Job[], tz: string): string {
  if (jobs.length === 0) return 'No reminders pending.';
  const lines = jobs.map(
    (j, i) => `${i + 1}. ${formatWhen(j.dueAt, tz)}${REPEAT_WORDS[j.repeat]}: ${j.text}${j.urgent ? ' (urgent)' : ''}`,
  );
  return `${lines.join('\n')}\nTo cancel one, send: /reminders cancel ${jobs.length}`;
}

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
 */
export function briefText(jobs: Job[], now: Date, tz: string, extra = ''): string {
  const due = dueToday(jobs, now, tz);
  const tail = extra ? ` ${extra}` : '';
  if (due.length === 0) return `Good morning. No reminders today.${tail}`;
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
