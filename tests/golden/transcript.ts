import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Golden chats (18 Dec 2026, approved goal page v10). A transcript is what really happened in one chat app
// when one golden chat was sent to it: every bubble, reaction and status line, with the time in
// milliseconds since the owner's first message. Transcripts are recorded from the REAL apps (the live
// Jigri bot on Telegram, and the reference apps). Nothing here builds or fakes a transcript.

export type Who = 'owner' | 'agent';
/** `state`: something checked in the app's own records after the chat (which reminders exist), never shown in the chat. */
export type Kind = 'text' | 'reaction' | 'picture' | 'file' | 'voice' | 'status' | 'typing' | 'state';

export interface Event {
  /** Milliseconds since the owner's first message of this chat. */
  t: number;
  who: Who;
  kind: Kind;
  /** The words, the emoji, or a plain description of the picture/file/voice note. */
  text: string;
  /** reaction only: 0-based index of the owner message it sits on. */
  on?: number;
  /** A "status" or placeholder that was later removed or replaced. */
  removed?: boolean;
  /** When it was removed or replaced, in the same milliseconds as `t` (the player records it; a hand recording may not). */
  goneAt?: number;
}

export interface Transcript {
  /** "jigri", or a reference app: "grok-bot", "instinct", "meta-muse", "claude-duet". */
  app: string;
  /** Golden chat number, see chats.ts. */
  chat: number;
  /** When it was recorded (ISO), and how: "telegram-web", "browser", "by-owner", or "trial" (the real bot and real AI against the recorder on his PC, see standin.ts; never counts as the live bot). */
  recordedAt: string;
  via: string;
  /** The local day the chat was played on (YYYY-MM-DD), when the player knows it: days in lines and bars are filled in from it. */
  day?: string;
  events: Event[];
}

export const REFERENCE_APPS = ['grok-bot', 'instinct', 'meta-muse', 'claude-duet'] as const;

export function readTranscript(raw: string, where = 'transcript'): Transcript {
  const t = JSON.parse(raw) as Transcript;
  const bad = (why: string): never => {
    throw new Error(`${where}: ${why}`);
  };
  if (typeof t.app !== 'string' || !t.app) bad('no app');
  if (!Number.isInteger(t.chat)) bad('no chat number');
  if (!Array.isArray(t.events) || t.events.length === 0) bad('no events');
  let last = -1;
  for (const [i, e] of t.events.entries()) {
    if (typeof e.t !== 'number' || e.t < 0) bad(`event ${i}: bad time`);
    if (e.t < last) bad(`event ${i}: goes back in time`);
    last = e.t;
    if (e.who !== 'owner' && e.who !== 'agent') bad(`event ${i}: who`);
    if (typeof e.text !== 'string') bad(`event ${i}: text`);
  }
  if (t.events[0]!.who !== 'owner' || t.events[0]!.t !== 0) bad('must start with the owner at time 0');
  return t;
}

export function loadDir(dir: string): Transcript[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => readTranscript(readFileSync(join(dir, f), 'utf8'), f));
}

export interface Timing {
  /** First thing of any kind from the agent after the owner's last message before it (typing, reaction, status, words). */
  firstSignMs?: number;
  /** First real content: words, a picture, a file or a voice note. */
  firstAnswerMs?: number;
  /** Last agent content of the chat. */
  doneMs?: number;
}

/** Times are counted from the owner message at index `from` among the owner's messages (default the first). */
export function timing(t: Transcript, from = 0): Timing {
  const owners = t.events.filter((e) => e.who === 'owner');
  const start = owners[from];
  if (!start) return {};
  const next = owners[from + 1]?.t ?? Infinity;
  const mine = t.events.filter((e) => e.who === 'agent' && e.kind !== 'state' && e.t >= start.t && e.t < next);
  const content = mine.filter((e) => e.kind === 'text' || e.kind === 'picture' || e.kind === 'file' || e.kind === 'voice');
  const out: Timing = {};
  if (mine[0]) out.firstSignMs = mine[0].t - start.t;
  if (content[0]) out.firstAnswerMs = content[0].t - start.t;
  if (content.length) out.doneMs = content[content.length - 1]!.t - start.t;
  return out;
}

/** The chat as plain lines for a judge. The agent is always called "friend", so its name never gives the app away. */
/** A sign that is the answer itself, shown while it is written: this mark, then the words he saw at that moment. */
export const PREVIEW = 'writing preview: ';
/** Anything in a preview that a chat app would make tappable. */
const PREVIEW_LINK = /[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+|\S+@\S+|\b[a-z0-9-]+\.(?:com|org|net|io|in|co|ch|dev|ai|gov|edu|me|ly|info|example)\b\S*/gi;

/** How long the chat app keeps a "typing" sign up after the agent last asked for it. */
const TYPING_SHOWN_MS = 5000;

export function lines(t: Transcript): string[] {
  let n = -1;
  const out: string[] = [];
  /** The "typing" signs since the last line that was not one: told as one line, from when to when it stayed up and the longest stretch without it. */
  let run: number[] = [];
  /** The answer as it grew in the chat, since the last line that was not a sign. */
  let grew: Event[] = [];
  const flush = (until: number): void => {
    if (run.length === 0) return;
    const first = run[0]!;
    const end = Math.min(run[run.length - 1]! + TYPING_SHOWN_MS, Math.max(until, run[run.length - 1]!));
    let gap = 0;
    for (let i = 1; i < run.length; i++) gap = Math.max(gap, run[i]! - run[i - 1]! - TYPING_SHOWN_MS);
    const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
    out.push(`[${s(first)}] the chat showed him "typing…" under the friend's name from ${s(first)} to ${s(end)}${gap > 0 ? `, with a pause of up to ${s(gap)} without it` : ', without a break'}`);
    run = [];
    if (grew.length > 0) {
      const words = grew.map((g) => g.text.slice(PREVIEW.length));
      const links = [...new Set(words.flatMap((w) => w.match(PREVIEW_LINK) ?? []))];
      out.push(
        `[${s(grew[0]!.t)}] the answer was shown while it was being written, ${grew.length} time(s) from ${s(grew[0]!.t)} to ${s(grew[grew.length - 1]!.t)}, ${words.map((w) => w.length).join(', ')} characters; ` +
          `links in it: ${links.join(' ') || 'none'}; its last state: ${JSON.stringify(words[words.length - 1])}`,
      );
      grew = [];
    }
  };
  for (const e of t.events) {
    if (e.kind === 'typing' && e.who === 'agent') {
      run.push(e.t);
      if (e.text.startsWith(PREVIEW)) grew.push(e);
      continue;
    }
    // Told before the next line of the chat, so the lines stay in the order he saw them.
    if (e.kind !== 'state') flush(e.kind === 'status' || e.kind === 'reaction' ? Infinity : e.t);
    const at = `[${(e.t / 1000).toFixed(1)}s]`;
    if (e.who === 'owner') {
      n++;
      out.push(`${at} owner: ${e.kind === 'text' ? e.text : `(${e.kind}) ${e.text}`}`);
    } else if (e.kind === 'reaction') out.push(`${at} friend put the reaction ${e.text} on owner message ${(e.on ?? n) + 1}${e.removed ? ' (later removed)' : ' (it stayed)'}`);
    else if (e.kind === 'state' && e.text.startsWith('@restart')) out.push(`${at} (not shown to him) the friend's program was stopped here and started again, as after a reboot of his computer`);
    else if (e.kind === 'state') out.push(`${at} (checked in the app's own records after the chat, not shown to him) ${e.text}`);
    else if (e.kind === 'status') out.push(`${at} friend status line${e.removed ? ` (taken away again${e.goneAt !== undefined ? ` at ${(e.goneAt / 1000).toFixed(1)}s` : ''}; only one such line is in the chat at a time)` : ''}: ${e.text}`);
    else out.push(`${at} friend: ${e.kind === 'text' ? e.text : `(${e.kind}) ${e.text}`}`);
  }
  flush(Infinity);
  return out;
}

/** Product names and the bot's own name are blanked so a blind judge cannot tell which app wrote a chat. */
export function blind(line: string): string {
  return line.replace(/\b(jigri|grok(?:\s*bot)?|xai|instinct|meta(?:\s*muse)?|muse|claude(?:\s*duet)?|duet|anthropic|poke|telegram|imessage)\b/gi, '[name]');
}
