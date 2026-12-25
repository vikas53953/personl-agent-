import { readFileSync } from 'node:fs';
import type { GoldenChat } from './chats.js';
import type { Transcript } from './transcript.js';

// The owner's real past chats as a test set (docs/golden/OLD-CHATS.md). The chats themselves are NOT in this repository,
// which is public: they are read from a file on his PC, named by GOLDEN_SET. Nothing here may print what is in them.

/** Old chats are numbered from here on, so they never meet a golden chat's number. */
export const OLD_FROM = 1000;

/** The only words about a chat that may leave his PC. */
export const CATEGORIES = ['hello and banter', 'complaint', 'reminder', 'quick fact', 'web search', 'picture or page', 'language', 'memory', 'opinion and advice', 'about itself'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface OldChat extends GoldenChat {
  category: Category;
  small: boolean;
}

/** What became of each line he sent: "played:<chat>", "golden:<chat>", "comment:<chat>" (it shaped a bar) or "out:<reason>". */
export type Cover = Record<string, string>;

export interface OldSet {
  chats: OldChat[];
  cover: Cover;
}

/** Everything that could reach the real world is off in a replay, whatever .env or the set says. */
export const SAFE_ENV: Record<string, string> = {
  AGENT_APPS: '0',
  AGENT_ERRANDS: '0',
  AGENT_ERRAND_MAIL: '0',
  AGENT_LOGINS: '0',
  GOOGLE_CLIENT_ID: '',
  GOOGLE_CLIENT_SECRET: '',
  WHATSAPP_ENABLED: '0',
  IMESSAGE_ENABLED: '0',
  AGENT_DEADMAN_URL: '',
};

/** Looks like a one-time code, a password, a key or a token. A sum such as 3300 or 1,900 is not one. */
export function secretIn(text: string): boolean {
  return (
    /(?<![\d,.])\d{6}(?![\d,.]*\d)/.test(text) ||
    /\b\d{8,}:[\w-]{30,}/.test(text) ||
    /\b(?:sk|pk|ghp|gho|xox[a-z])[-_][\w-]{12,}/i.test(text) ||
    /\b(?:password|passwd|passcode|otp|cvv|api[ _-]?key|secret|token)\b\s*(?:is|hai|:|=)\s*\S+/i.test(text)
  );
}

/** Reads the private set. An error names the chat's number and the fault, never its words. */
export function parseSet(raw: string): OldSet {
  let set: OldSet;
  try {
    set = JSON.parse(raw) as OldSet;
  } catch {
    throw new Error('the old-chats file is not readable JSON');
  }
  if (!Array.isArray(set.chats) || set.chats.length === 0) throw new Error('the old-chats file holds no chats');
  const seen = new Set<number>();
  const chats = set.chats.map((c, i) => {
    const bad = (why: string): never => {
      throw new Error(`old chat ${Number.isInteger(c?.n) ? c.n : `at place ${i + 1}`}: ${why}`);
    };
    if (!Number.isInteger(c.n) || c.n < OLD_FROM) bad(`its number must be ${OLD_FROM} or more`);
    if (seen.has(c.n)) bad('its number is used twice');
    seen.add(c.n);
    if (!CATEGORIES.includes(c.category)) bad('unknown category');
    if (typeof c.small !== 'boolean') bad('small must be true or false');
    if (!Array.isArray(c.send) || !c.send.some((l) => typeof l === 'string' && !l.startsWith('@'))) bad('no line of his');
    if (!Array.isArray(c.bars) || c.bars.length === 0) bad('no bars');
    if ([...c.send, ...c.bars].some((l) => typeof l !== 'string' || secretIn(l))) bad('a line looks like a code, a password or a key');
    if (c.send.some((l) => /^@tap:/i.test(l) && !/^@tap:(cancel|no|not now)$/i.test(l))) bad('only a tap that cancels is allowed');
    return { ...c, title: `old chat ${c.n}`, goals: [], from: 'his old chats', reference: false, env: { ...(c.env ?? {}), ...SAFE_ENV } };
  });
  return { chats, cover: set.cover ?? {} };
}

export const loadSet = (file: string): OldSet => parseSet(readFileSync(file, 'utf8'));

export type State = 'pass' | 'fail' | 'not run';

export interface Result {
  chat: number;
  state: State;
  /** 1-based places of the bars that were not met. */
  missed: number[];
  why?: 'no recording' | 'no verdict' | 'the PC or the bot froze' | 'usage limit or no sign-in';
}

/** A freeze this long in the bot's own log means the seconds, and maybe the answers, are not the build's. */
const FROZEN_MS = 10_000;

export function resultOf(chat: number, t: Transcript | undefined, log: string, bars: { met: boolean }[] | undefined): Result {
  const not = (why: NonNullable<Result['why']>): Result => ({ chat, state: 'not run', missed: [], why });
  if (!t) return not('no recording');
  const said = t.events.filter((e) => e.who === 'agent').map((e) => e.text).join('\n');
  if (/(?:hit|reached) your .{0,30}limit|usage limit|can't reach my brain/i.test(`${said}\n${log}`)) return not('usage limit or no sign-in');
  const last = t.events.map((e) => e.who).lastIndexOf('owner');
  const silent = !t.events.slice(last + 1).some((e) => e.who === 'agent' && e.kind !== 'state' && e.kind !== 'typing');
  // Silence is a failure of the bot, except when the log says the bot could not move at all.
  if (silent && [...log.matchAll(/could not move for (\d+) ms/g)].some((m) => Number(m[1]) >= FROZEN_MS)) return not('the PC or the bot froze');
  if (!bars || bars.length === 0) return not('no verdict');
  const missed = bars.flatMap((b, i) => (b.met ? [] : [i + 1]));
  return { chat, state: missed.length || silent ? 'fail' : 'pass', missed };
}

export type Change = 'ok' | 'BROKEN' | 'fixed' | 'still failing' | 'new, failing' | 'not run';

export function change(now: Result, before: Result | undefined): Change {
  if (now.state === 'not run') return 'not run';
  if (now.state === 'pass') return before?.state === 'fail' ? 'fixed' : 'ok';
  return before?.state === 'pass' ? 'BROKEN' : before?.state === 'fail' ? 'still failing' : 'new, failing';
}

/** The results the next run is compared with: this run's, and the earlier one of each chat that did not run now. */
export function keep(now: Result[], before: Result[]): Result[] {
  const all = new Map(before.map((r) => [r.chat, r]));
  for (const r of now) if (r.state !== 'not run') all.set(r.chat, r);
  return [...all.values()].sort((a, b) => a.chat - b.chat);
}

/** What may be shown anywhere: numbers, categories, counts, pass or fail. */
export function summary(set: OldSet, now: Result[], before: Result[]): string {
  const cat = new Map(set.chats.map((c) => [c.n, c.category]));
  const old = new Map(before.map((r) => [r.chat, r]));
  const rows = now.map((r) => ({ r, c: change(r, old.get(r.chat)) }));
  const n = (s: State): number => now.filter((r) => r.state === s).length;
  const broken = rows.filter((x) => x.c === 'BROKEN').length;
  return [
    `${now.length} old chats: ${n('pass')} pass, ${n('fail')} fail, ${n('not run')} not run. BROKEN since the kept run: ${broken}${before.length ? '' : ' (no kept run yet, so nothing can be called broken)'}.`,
    ...rows.map(({ r, c }) => `${r.chat}  ${cat.get(r.chat) ?? 'unknown'}: ${r.state}${r.why ? ` (${r.why})` : ''}${r.missed.length ? `, bars ${r.missed.join(', ')}` : ''}  [${c}]`),
  ].join('\n');
}

export function coverage(set: OldSet): string {
  const kinds = new Map<string, number>();
  const numbers = new Set(set.chats.map((c) => c.n));
  let open = 0;
  for (const v of Object.values(set.cover)) {
    const [kind = '', to = ''] = v.split(':');
    const known = kind === 'golden' || kind === 'out' ? to !== '' : (kind === 'played' || kind === 'comment') && numbers.has(Number(to));
    if (!known) open++;
    else kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const of = (k: string): number => kinds.get(k) ?? 0;
  return `${Object.keys(set.cover).length} lines of his: ${of('played')} played, ${of('golden')} the same as a golden chat, ${of('comment')} comments used for a bar, ${of('out')} left out, ${open} unaccounted. ${set.chats.length} chats, ${set.chats.filter((c) => c.small).length} in the small set.`;
}
