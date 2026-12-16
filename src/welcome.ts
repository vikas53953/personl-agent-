import type { Store } from './store.js';
import { clean } from './agent/directives.js';
import { wall, wallToUtc } from './time.js';

/**
 * Sprint 4, milestone 3 (CR-6): the first thing he hears after pairing, and one nudge the next day.
 *
 * Both are written by the brain with its tools off, so all either can do is say words: what comes
 * back is cleaned of directive lines and command lines, and nothing in it is acted on. When the
 * brain is not there, fails or writes nothing usable, a fixed line goes out instead.
 *
 * The nudge is one kv row, `welcome_nudge`, set at pairing. Any message from the owner deletes it.
 * The scheduler tick sends it once it is due, and the row is gone before the line goes out, so it is
 * sent at most once, a restart included.
 */

/** The fixed lines, for when the brain cannot write them. */
export const WELCOME_TEXT = {
  welcome:
    "Hey, I'm Jigri. From now on I answer only you.\nI can chat, look things up, set reminders and remember what you tell me.\nStart small: tell me one thing to remind you about today.",
  nudge: "Still quiet over there? Give me one thing to remind you about today and I'll take it from here.",
} as const;

/** What the moment is, for the brain. The words are its own. */
export const WELCOME_NOTE =
  'He has just paired with you: this is the first thing he hears from you. Say who you are and what you can do for him, in plain words, and end by offering one small real thing to do right now. At most 3 short lines, each one a chat bubble. No links, no slash commands.';
/** The last line of the chat the welcome call sees, in the owner's place. He wrote nothing yet. */
export const WELCOME_ASK = '(He has just paired. He has written nothing yet. Write your welcome now.)';

export const NUDGE_NOTE =
  'He paired with you yesterday and got your welcome (in the chat above), and has not written since. Write ONE short message to him, under 160 characters: light, no guilt, nothing about him being quiet for long, and offer one small real thing you could do for him today. No links, no slash commands.';
export const NUDGE_ASK = '(No message from him since he paired. Write the one nudge now.)';

export const NUDGE_KEY = 'welcome_nudge';
/** The nudge goes out between these wall times of his zone. */
const FROM_MIN = 9 * 60;
const TO_MIN = 19 * 60 + 30;
/** A nudge this late (the bot was off for days) is dropped, not sent. */
const STALE_MS = 48 * 3_600_000;
const MAX_REPLY = 4000;
const NUDGE_MAX = 200;
/** A line that is a slash command, also after a bullet or a quote mark. */
const COMMAND_LINE = /^[^\p{L}\p{N}]*\/[a-z]/iu;

export interface NudgeRow {
  /** When it may go (ISO). */
  due: string;
  /** When he paired (ISO): a message of his after this means it is not needed. */
  paired: string;
  /** Set while the line is being written. Found set after a restart: dropped, so it can never go twice. */
  writing?: boolean;
}

function minuteOfDay(at: Date, tz: string): number {
  const w = wall(at, tz);
  return w.h * 60 + w.mi;
}

/** Inside 09:00 to 19:30 in his zone. */
export function inNudgeWindow(at: Date, tz: string): boolean {
  const m = minuteOfDay(at, tz);
  return m >= FROM_MIN && m <= TO_MIN;
}

/**
 * Pairing time + 24 h, moved into 09:00 to 19:30 of that day (the day after pairing): to 09:00 when it
 * falls before, to 19:30 when it falls after. So it always lands on the next day, as the spec says.
 */
export function nudgeDue(pairedAt: Date, tz: string): Date {
  const at = new Date(pairedAt.getTime() + 86_400_000);
  const m = minuteOfDay(at, tz);
  if (m >= FROM_MIN && m <= TO_MIN) return at;
  const w = wall(at, tz);
  return m < FROM_MIN ? wallToUtc({ y: w.y, mo: w.mo, d: w.d, h: 9, mi: 0 }, tz) : wallToUtc({ y: w.y, mo: w.mo, d: w.d, h: 19, mi: 30 }, tz);
}

export function armNudge(store: Store, pairedAt: Date, tz: string): void {
  const row: NudgeRow = { due: nudgeDue(pairedAt, tz).toISOString(), paired: pairedAt.toISOString() };
  store.setKv(NUDGE_KEY, JSON.stringify(row));
}

/** He wrote: the nudge is not needed any more. Never throws. */
export function dropNudge(store: Store): void {
  try {
    if (store.getKv(NUDGE_KEY) !== undefined) store.deleteKv(NUDGE_KEY);
  } catch {
    // a nudge is a nicety; at send time it also checks that he has not written
  }
}

/** The row, or undefined. One that cannot be read is deleted. */
export function readNudge(store: Store): NudgeRow | undefined {
  const raw = store.getKv(NUDGE_KEY);
  if (raw === undefined) return undefined;
  try {
    const o = JSON.parse(raw) as Partial<NudgeRow> | null;
    if (o && typeof o.due === 'string' && typeof o.paired === 'string' && !Number.isNaN(Date.parse(o.due)) && !Number.isNaN(Date.parse(o.paired))) {
      return { due: o.due, paired: o.paired, ...(o.writing === true ? { writing: true } : {}) };
    }
  } catch {
    // deleted below
  }
  store.deleteKv(NUDGE_KEY);
  return undefined;
}

/** Why a nudge row is not sent now: 'wait', 'drop' (with the reason for the log), or 'go'. */
export function nudgeState(row: NudgeRow, now: Date, tz: string, lastOwnerMessage: Date | undefined): 'wait' | 'go' | { drop: string } {
  if (row.writing) return { drop: 'cut off while it was being written' };
  if (lastOwnerMessage && lastOwnerMessage.getTime() >= Date.parse(row.paired)) return { drop: 'the owner wrote' };
  const late = now.getTime() - Date.parse(row.due);
  if (late < 0) return 'wait';
  if (late > STALE_MS) return { drop: 'more than two days late' };
  // Due, but the bot was off through the window: it waits for the next one.
  return inNudgeWindow(now, tz) ? 'go' : 'wait';
}

/** The brain's lines with every directive and every slash-command line taken out. Nothing in them is ever acted on. */
function ownLines(raw: string): string[] {
  return clean(raw.slice(0, MAX_REPLY))
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !COMMAND_LINE.test(l));
}

/** The welcome as it may go out: '' when nothing usable is left. */
export function welcomeText(raw: string): string {
  return ownLines(raw).join('\n');
}

/** The nudge as it may go out, one message: '' when nothing usable is left. */
export function nudgeText(raw: string): string {
  return ownLines(raw).join(' ').replace(/\s+/g, ' ').slice(0, NUDGE_MAX).trim();
}

/** At most `max` bubbles: the ones past the last are joined into it, so nothing is lost. */
export function capBubbles(parts: string[], max = 3): string[] {
  return parts.length <= max ? parts : [...parts.slice(0, max - 1), parts.slice(max - 1).join('\n')];
}
