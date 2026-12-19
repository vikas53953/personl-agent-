import { chat as golden } from './chats.js';
import type { BarVerdict, PairVerdict } from './judge.js';
import type { Verdict } from '../real-ai/grader.js';
import { REFERENCE_APPS, timing, type Transcript } from './transcript.js';

// The scorecard: goal lines of the approved page v10, counted from real transcripts and real judge verdicts.
// A goal with nothing measured is "not measured", which is never a pass (page D1, D2).

export type State = 'pass' | 'fail' | 'not measured';

export interface GoalLine {
  goal: string;
  what: string;
  state: State;
  detail: string;
}

/** Proposed bars of page v10, used until the reference app's own time for the same chat is recorded. */
export const DEFAULT_MS = { sign: 2_000, chat: 3_000, reminder: 5_000, web: 20_000, picture: 45_000, nudge: 5_000 } as const;
const KIND: Record<number, keyof typeof DEFAULT_MS> = { 9: 'web', 17: 'web', 10: 'picture', 13: 'reminder', 14: 'reminder' };

export interface Speed {
  chat: number;
  ms?: number;
  barMs: number;
  /** Where the bar came from: Grok bot's own time on the same chat, or the page default. */
  barFrom: 'grok-bot' | 'default';
  ok: boolean;
}

export function speedOf(jigri: Transcript, grok?: Transcript): Speed {
  const kind = KIND[jigri.chat] ?? 'chat';
  const pick = (t: Transcript): number | undefined => (kind === 'picture' || kind === 'reminder' ? timing(t).doneMs : timing(t).firstAnswerMs);
  const ref = grok ? pick(grok) : undefined;
  const barMs = ref ?? DEFAULT_MS[kind];
  const ms = pick(jigri);
  return { chat: jigri.chat, ...(ms === undefined ? {} : { ms }), barMs, barFrom: ref === undefined ? 'default' : 'grok-bot', ok: ms !== undefined && ms <= barMs };
}

const share = (n: number, of: number): string => `${n} of ${of}`;
const state = (measured: boolean, ok: boolean): State => (!measured ? 'not measured' : ok ? 'pass' : 'fail');

export interface Inputs {
  jigri: Transcript[];
  refs: Transcript[];
  bars: Map<number, BarVerdict[]>;
  pairs: PairVerdict[];
  emoji: Verdict[];
  /** Owner messages in the Jigri transcripts, and how many carried a reaction that stayed. */
  messages: number;
  reacted: number;
  /** Emoji of the reactions that stayed, in order. */
  emojiSeen: string[];
}

export function scorecard(x: Inputs): GoalLine[] {
  const out: GoalLine[] = [];
  const byGoal = (g: string): { met: number; of: number } => {
    let met = 0;
    let of = 0;
    for (const t of x.jigri) {
      if (!golden(t.chat).goals.includes(g)) continue;
      const v = x.bars.get(t.chat);
      if (!v) continue;
      of++;
      const own = v.filter((b) => !b.standing);
      // "9 of 10 right" lines of the page: the chat says how many of its own bars it needs.
      if (own.filter((b) => b.met).length >= (golden(t.chat).need ?? own.length)) met++;
    }
    return { met, of };
  };
  const judged = (g: string, what: string): void => {
    const { met, of } = byGoal(g);
    out.push({ goal: g, what, state: state(of > 0, met === of), detail: of ? `${share(met, of)} golden chats meet every bar` : 'no chat recorded' });
  };

  judged('G1', 'Has its own mind');
  judged('G2', 'Matches your mood');
  judged('G3', 'A hello gets a natural short hello');

  const signs = x.jigri.map((t) => timing(t).firstSignMs);
  const late = signs.filter((s) => s === undefined || s > DEFAULT_MS.sign).length;
  out.push({ goal: 'G4', what: 'Alive at once (sign of life within 2 s)', state: state(signs.length > 0, late === 0), detail: signs.length ? `${share(signs.length - late, signs.length)} chats within 2 s` : 'no chat recorded' });

  const grok = new Map(x.refs.filter((r) => r.app === 'grok-bot').map((r) => [r.chat, r]));
  const speeds = x.jigri.filter((t) => golden(t.chat).goals.includes('G5')).map((t) => speedOf(t, grok.get(t.chat)));
  out.push({
    goal: 'G5',
    what: 'Fast, as fast as Grok bot or faster',
    state: state(speeds.length > 0, speeds.every((s) => s.ok)),
    detail: speeds.map((s) => `chat ${s.chat}: ${s.ms === undefined ? 'no answer' : `${(s.ms / 1000).toFixed(1)} s`} (bar ${(s.barMs / 1000).toFixed(1)} s, ${s.barFrom})`).join('; ') || 'no chat recorded',
  });

  const fit = x.emoji.filter((v) => v.fit).length;
  // One emoji on most messages is the owner's "same emoji every time" complaint, whatever each single
  // reaction looks like on its own (18 Dec baseline: eyes on 8 of 9 passed message by message).
  const counts = new Map<string, number>();
  for (const e of x.emojiSeen) counts.set(e, (counts.get(e) ?? 0) + 1);
  const top = Math.max(0, ...counts.values());
  const same = x.emojiSeen.length >= 3 && top / x.emojiSeen.length > 0.5;
  const g6ok = x.emoji.length > 0 && fit / x.emoji.length >= 0.9 && !same;
  out.push({ goal: 'G6', what: 'The reaction matches the context of the message', state: state(x.messages > 0, g6ok), detail: `${share(x.reacted, x.messages)} messages got a reaction that stayed; ${share(fit, x.emoji.length)} of those fit${same ? `; the same emoji on ${top} of ${x.emojiSeen.length}` : ''}` });

  for (const app of REFERENCE_APPS) {
    const mine = x.pairs.filter((p) => p.other === app);
    const better = mine.filter((p) => p.pick === 'jigri').length;
    const worse = mine.filter((p) => p.pick === 'other').length;
    const ok = mine.length > 0 && better / mine.length >= 0.6 && worse / mine.length <= 0.1;
    out.push({ goal: 'G7', what: `Better than ${app}`, state: state(mine.length > 0, ok), detail: mine.length ? `better in ${share(better, mine.length)}, worse in ${worse}` : 'no reference chat recorded' });
  }

  judged('G8', 'Follows the conversation');
  judged('G9', 'Never goes silent');
  judged('G10', 'Can perform any action');
  judged('G11', 'Remembers like a person');
  judged('G12', 'Reply length by context');
  judged('G13', 'Expert on every subject');
  {
    // The page's own bar for G13: equal to Claude's own answer (or better) in 8 of 10, by a blind judge.
    const mine = x.pairs.filter((p) => p.other === 'claude');
    const level = mine.filter((p) => p.pick !== 'other').length;
    out.push({ goal: 'G13', what: "Equal to Claude's own answer", state: state(mine.length >= 10, level / Math.max(1, mine.length) >= 0.8), detail: mine.length ? `equal or better in ${share(level, mine.length)} (better ${mine.filter((p) => p.pick === 'jigri').length}, equal ${mine.filter((p) => p.pick === 'tie').length}, worse ${mine.length - level})${mine.length < 10 ? '; fewer than 10 questions compared, so not measured' : ''}` : "no answer of Claude's own recorded" });
  }
  judged('G14', 'A proper morning brief');
  judged('G15', 'Connectors for all the major apps');
  judged('G16', 'Traps you set by voice');
  judged('G17', 'Memory you can see and correct');
  judged('G18', 'Tied to your own world');
  judged('G19', 'Hinglish voice notes both ways');
  judged('G20', 'Visual answers inside Telegram');

  const standing = [...x.bars.values()].flat().filter((b) => b.standing);
  const broken = standing.filter((b) => !b.met);
  out.push({ goal: 'C1/C5', what: 'Not clunky, not a yes-sir bot (checked on every chat)', state: state(standing.length > 0, broken.length === 0), detail: standing.length ? `${broken.length} broken: ${[...new Set(broken.map((b) => b.bar))].join(' | ') || 'none'}` : 'no chat recorded' });
  return out;
}

/** The report, in bars and seconds (page D6). */
export function report(card: GoalLine[], when: string): string {
  const n = (s: State): number => card.filter((l) => l.state === s).length;
  const head = `# Jigri scorecard, ${when}\n\n${n('pass')} pass, ${n('fail')} fail, ${n('not measured')} not measured, of ${card.length} lines. "Not measured" is never a pass.\n`;
  const rows = card.map((l) => `| ${l.goal} | ${l.what} | ${l.state.toUpperCase()} | ${l.detail.replace(/\|/g, '/')} |`).join('\n');
  return `${head}\n| Goal | What | Result | Measured |\n|---|---|---|---|\n${rows}\n`;
}
