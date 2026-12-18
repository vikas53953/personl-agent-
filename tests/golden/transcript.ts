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
export function lines(t: Transcript): string[] {
  let n = -1;
  return t.events
    .filter((e) => e.kind !== 'typing')
    .map((e) => {
      const at = `[${(e.t / 1000).toFixed(1)}s]`;
      if (e.who === 'owner') {
        n++;
        return `${at} owner: ${e.kind === 'text' ? e.text : `(${e.kind}) ${e.text}`}`;
      }
      if (e.kind === 'reaction') return `${at} friend put the reaction ${e.text} on owner message ${(e.on ?? n) + 1}${e.removed ? ' (later removed)' : ' (it stayed)'}`;
      if (e.kind === 'state') return `${at} (checked in the app's own records after the chat, not shown to him) ${e.text}`;
      if (e.kind === 'status') return `${at} friend status line: ${e.text}`;
      return `${at} friend: ${e.kind === 'text' ? e.text : `(${e.kind}) ${e.text}`}`;
    });
}

/** Product names and the bot's own name are blanked so a blind judge cannot tell which app wrote a chat. */
export function blind(line: string): string {
  return line.replace(/\b(jigri|grok(?:\s*bot)?|xai|instinct|meta(?:\s*muse)?|muse|claude(?:\s*duet)?|duet|anthropic|poke|telegram|imessage)\b/gi, '[name]');
}
