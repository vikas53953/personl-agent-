import type { Store } from './store.js';
import { dayKey, wall, wallToUtc } from './time.js';
import { inNudgeWindow } from './welcome.js';

/**
 * Sprint 5, milestone 1 (CR-8): what he left open. A question with answer buttons he never tapped or
 * answered, or a card (mail, event, reminder) that ran out with no tap, gets one short line the next day.
 *
 * One kv row, `open_threads`, holds them. A thread starts as `waiting` when the question or card goes
 * out, and becomes `open` when its buttons stop working with no tap and no answer. The Friend's tick
 * picks the newest open thread, closes the older ones and marks the pick `writing` before the brain is
 * asked. It is closed for good when the line goes, or the brain says SKIP or fails. A line held back
 * (he wrote, he is being answered, too late in the day, stopped) puts it back as `open`. One found
 * `writing` with no line being written (a restart) is dropped, so a line never goes twice.
 *
 * Law 4 (CR-8, choice 16): a question or card born with text he did not write in view is never noted,
 * so a forwarded message alone can never lead to a line sent on Jigri's own.
 */

export type ThreadKind = 'question' | 'mail' | 'event' | 'reminder';

export interface Thread {
  /** `q:{token}` for a question, the proposal id for a card. */
  id: string;
  kind: ThreadKind;
  /** When the question or card went out (ISO). Its age and its next day are counted from here. */
  at: string;
  /** When its buttons stop working (ISO): it is open from then on, when nothing answered it. */
  until: string;
  state: 'waiting' | 'open' | 'writing';
  /** What it was, in the app's own short words. */
  words?: string;
  /** Reminder cards: the highest reminder id when it went out. A higher one later means a reminder got set: closed. */
  job?: number;
}

export const THREADS_KEY = 'open_threads';
/** A thread older than this is dropped unsent. */
export const THREAD_STALE_MS = 48 * 3_600_000;
/** At most this many are kept; the oldest go first. */
const KEEP = 10;
const KINDS: readonly ThreadKind[] = ['question', 'mail', 'event', 'reminder'];

/** The threads kept, oldest first. A value that cannot be read counts as none. */
export function readThreads(store: Store): Thread[] {
  try {
    const v: unknown = JSON.parse(store.getKv(THREADS_KEY) ?? '[]');
    if (!Array.isArray(v)) return [];
    return v.filter(
      (t): t is Thread =>
        typeof t === 'object' &&
        t !== null &&
        typeof t.id === 'string' &&
        KINDS.includes(t.kind) &&
        typeof t.at === 'string' &&
        !Number.isNaN(Date.parse(t.at)) &&
        typeof t.until === 'string' &&
        !Number.isNaN(Date.parse(t.until)) &&
        (t.state === 'waiting' || t.state === 'open' || t.state === 'writing') &&
        // A row kept before CR-8 choice 16 that was born with outside text in view is not brought up.
        t.outside !== true,
    );
  } catch {
    return [];
  }
}

export function saveThreads(store: Store, threads: Thread[]): void {
  if (threads.length === 0) store.deleteKv(THREADS_KEY);
  else store.setKv(THREADS_KEY, JSON.stringify(threads.slice(-KEEP)));
}

/** 09:00 of the day after it went out, in his zone: the first moment a line about it may go. */
export function threadDue(at: Date, tz: string): Date {
  const w = wall(at, tz);
  // Noon of the next day, read back, so a month end or a clock change cannot shift the day.
  const next = wall(new Date(wallToUtc({ y: w.y, mo: w.mo, d: w.d, h: 12, mi: 0 }, tz).getTime() + 86_400_000), tz);
  return wallToUtc({ y: next.y, mo: next.mo, d: next.d, h: 9, mi: 0 }, tz);
}

/** Why an open thread is not brought up now: 'wait', 'drop' (with the reason, for the log), or 'go'. */
export function threadState(t: Thread, now: Date, tz: string): 'wait' | 'go' | { drop: string } {
  const at = Date.parse(t.at);
  if (now.getTime() - at >= THREAD_STALE_MS) return { drop: 'older than 48 hours' };
  if (t.state !== 'open' || now.getTime() < threadDue(new Date(at), tz).getTime()) return 'wait';
  // After 19:30 it waits for the next morning, and is dropped then if it is too old by that time.
  return inNudgeWindow(now, tz) ? 'go' : 'wait';
}

/** The kind, as the brain is told it before the words (or alone, when the card could not be read). */
const KIND_ONLY: Record<ThreadKind, string> = {
  question: 'a question you asked him with answer buttons',
  mail: 'a mail draft you prepared for him',
  event: 'a calendar event you prepared for him',
  reminder: 'a reminder you prepared for him',
};

/** What happened to it, in plain words, the same whatever was in it. */
const LEFT: Record<ThreadKind, string> = {
  // Not "and did not reply": a message of his from the next morning on may still answer it; the chat shows that.
  question: 'He never tapped an answer.',
  mail: 'The card ran out without his tap, so nothing was sent.',
  event: 'The card ran out without his tap, so nothing was added.',
  reminder: 'The card ran out without his tap, so it was not set.',
};

/** What was left open, in the app's own words, for the brain. */
export function describeThread(t: Thread): string {
  return t.words ? `${KIND_ONLY[t.kind]}: ${t.words}. ${LEFT[t.kind]}` : `${KIND_ONLY[t.kind]}. ${LEFT[t.kind]}`;
}

/** When it was left, in the app's own words for the brain: "yesterday", or "on Wednesday" when it is two days back. */
export function leftWhen(at: Date, now: Date, tz: string): string {
  if (dayKey(threadDue(at, tz), tz) === dayKey(now, tz)) return 'yesterday';
  return `on ${new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(at)}`;
}
