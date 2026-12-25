import type { Store } from './store.js';
import { dayKey } from './time.js';

/**
 * Sprint 5 (S5-F5, F6): his thumbs on the lines Jigri sends on its own.
 *
 * The app keeps which of its messages were such lines, and of what kind, in one small kv row. A
 * thumbs-down on one of them doubles the shortest gap between two lines of that kind (1 day, 2, 4,
 * up to 8), and the next line of that kind is written with a note that he did not like the last.
 * A thumbs-up or a heart halves it again. Anything else, on any other message, changes nothing:
 * a reaction is never a message, never starts a run, and never acts.
 */

export type SelfKind = 'checkin' | 'followup' | 'thread' | 'welcome';

interface SentLine {
  /** The chat app's id of the message, when it gave one. */
  id?: string;
  kind: SelfKind;
  /** When it went out (ISO). */
  at: string;
  /** His last thumb on it that counted, so the same one twice does not count twice. */
  vote?: 'down' | 'up';
}

interface Thumbs {
  /** The shortest gap in days between two lines of a kind. 1 when not set. */
  gaps: Partial<Record<SelfKind, number>>;
  /** The next line of this kind is written with a note that he thumbed the last one down. */
  down: Partial<Record<SelfKind, boolean>>;
}

const SENT_KEY = 'self_sent';
const THUMBS_KEY = 'nudge_thumbs';
/** Enough lines to cover the longest gap at a few lines a day. */
const KEEP = 60;
export const MAX_GAP_DAYS = 8;
const KINDS: readonly SelfKind[] = ['checkin', 'followup', 'thread', 'welcome'];

/** How each kind is named in /followups. The welcome nudge goes once only, so it is not listed. */
export const KIND_LABEL: Partial<Record<SelfKind, string>> = {
  checkin: 'Check-ins',
  followup: 'Follow-ups',
  thread: 'Nudges about what you left open',
};

/** Said to the brain that writes the next line of a kind he thumbed down. */
export const DOWN_NOTE: Record<SelfKind, string> = {
  checkin: 'He gave your last check-in a thumbs-down. Send this one only if it is clearly worth his time, about something else than the last one; otherwise reply SKIP.',
  followup: 'He gave your last follow-up a thumbs-down: plan fewer, only ones he would clearly want.',
  thread: 'He gave your last nudge about something he left open a thumbs-down. Send this one only if it is clearly worth his time; otherwise reply SKIP.',
  welcome: 'He gave your last line sent on your own a thumbs-down. Keep this one short and light, or reply SKIP.',
};

const DOWN = '\u{1F44E}';
const UP = new Set(['\u{1F44D}', '❤']);
/** "❤️" and "👍🏽" are read as "❤" and "👍". */
const bareEmoji = (e: string) => e.replace(/[︎️\u{1F3FB}-\u{1F3FF}]/gu, '');

function readSent(store: Store): SentLine[] {
  try {
    const v: unknown = JSON.parse(store.getKv(SENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((l): l is SentLine => typeof l === 'object' && l !== null && KINDS.includes(l.kind) && typeof l.at === 'string') : [];
  } catch {
    return [];
  }
}

function readThumbs(store: Store): Thumbs {
  try {
    const v = JSON.parse(store.getKv(THUMBS_KEY) ?? '{}') as Partial<Thumbs> | null;
    return { gaps: { ...(v?.gaps ?? {}) }, down: { ...(v?.down ?? {}) } };
  } catch {
    return { gaps: {}, down: {} };
  }
}

const saveThumbs = (store: Store, t: Thumbs) => store.setKv(THUMBS_KEY, JSON.stringify(t));

/** The shortest gap in days between two lines of this kind: 1, 2, 4 or 8. */
export function gapDays(store: Store, kind: SelfKind): number {
  const n = readThumbs(store).gaps[kind];
  return typeof n === 'number' && n >= 1 && n <= MAX_GAP_DAYS ? Math.round(n) : 1;
}

/** He thumbed the last line of this kind down, and no line of it went out since. */
export function thumbedDown(store: Store, kind: SelfKind): boolean {
  return readThumbs(store).down[kind] === true;
}

/** A line of this kind went out. `id`: the chat app's id of it, when there is one. */
export function noteSent(store: Store, kind: SelfKind, at: Date, id?: string): void {
  const lines = readSent(store);
  lines.push({ kind, at: at.toISOString(), ...(id !== undefined ? { id } : {}) });
  store.setKv(SENT_KEY, JSON.stringify(lines.slice(-KEEP)));
  const t = readThumbs(store);
  if (t.down[kind]) {
    // The line after his thumbs-down has gone, with the note. The one after that needs none.
    delete t.down[kind];
    saveThumbs(store, t);
  }
}

/** Calendar days in his zone from one instant to another: 0 on the same day, 1 the next. */
function daysBetween(from: Date, to: Date, tz: string): number {
  const day = (d: Date) => Date.parse(`${dayKey(d, tz)}T00:00:00Z`);
  return Math.round((day(to) - day(from)) / 86_400_000);
}

/** True while a line of this kind may not go: the last one went out fewer days ago than his gap. With the gap at 1 nothing is held. */
export function withinGap(store: Store, kind: SelfKind, now: Date, tz: string): boolean {
  const gap = gapDays(store, kind);
  if (gap <= 1) return false;
  const last = readSent(store)
    .filter((l) => l.kind === kind)
    .map((l) => Date.parse(l.at))
    .filter((t) => !Number.isNaN(t))
    .sort((a, b) => a - b)
    .at(-1);
  return last !== undefined && daysBetween(new Date(last), now, tz) < gap;
}

/**
 * His reaction on a message changed from `before` to `after`. Only a line sent on its own counts.
 * Returns what changed, for the log, or undefined when nothing did.
 */
export function react(store: Store, messageId: string, before: string[], after: string[]): { kind: SelfKind; gap: number } | undefined {
  const lines = readSent(store);
  const line = lines.findLast((l) => l.id === messageId);
  if (!line) return undefined;
  const had = new Set(before.map(bareEmoji));
  const added = after.map(bareEmoji).filter((e) => !had.has(e));
  const vote = added.includes(DOWN) ? 'down' : added.some((e) => UP.has(e)) ? 'up' : undefined;
  // The same thumb again on the same line counts once.
  if (!vote || line.vote === vote) return undefined;
  line.vote = vote;
  store.setKv(SENT_KEY, JSON.stringify(lines));
  const t = readThumbs(store);
  const gap = gapDays(store, line.kind);
  const next = vote === 'down' ? Math.min(gap * 2, MAX_GAP_DAYS) : Math.max(gap / 2, 1);
  t.gaps[line.kind] = next;
  if (vote === 'down') t.down[line.kind] = true;
  else delete t.down[line.kind];
  saveThumbs(store, t);
  return { kind: line.kind, gap: next };
}

/** /followups: one line per kind whose gap is longer than a day. */
export function gapLines(store: Store): string[] {
  return (Object.keys(KIND_LABEL) as SelfKind[]).flatMap((k) => {
    const n = gapDays(store, k);
    return n > 1 ? [`${KIND_LABEL[k]}: at most every ${n} days, after your thumbs-down.`] : [];
  });
}

/** /followups on: every gap back to one day, and no note. True when there was a longer gap. */
export function resetGaps(store: Store): boolean {
  const longer = KINDS.some((k) => gapDays(store, k) > 1);
  store.deleteKv(THUMBS_KEY);
  return longer;
}
