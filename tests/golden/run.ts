import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chat as golden } from './chats.js';
import { CLAUDE_OWN, judgeBars, judgeEmoji, judgeExpert, judgePair, reactionItems, type BarVerdict, type PairVerdict } from './judge.js';
import { report, scorecard } from './score.js';
import { loadDir, type Transcript } from './transcript.js';
import type { Verdict } from '../real-ai/grader.js';
import { dropSessionAloud } from './session-env.js';

dropSessionAloud();

// node dist/tests/golden/run.js <folder of recorded transcripts>
// Reads real transcripts (app "jigri" and the reference apps), asks the real judge, writes scorecard.md and verdicts.json
// into the same folder. Run on the owner's PC: the judge uses his Claude sign-in. There is no offline mode.

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node dist/tests/golden/run.js <folder of transcripts>');
  process.exit(2);
}
const all = loadDir(dir);
const jigri = all.filter((t) => t.app === 'jigri');
const refs = all.filter((t) => t.app !== 'jigri');
if (jigri.length === 0) {
  console.error('no transcript of app "jigri" in that folder');
  process.exit(2);
}

const bars = new Map<number, BarVerdict[]>();
const pairs: PairVerdict[] = [];
const emoji: Verdict[] = [];
const emojiSeen: string[] = [];
let messages = 0;
let reacted = 0;

const latest = new Map<number, Transcript>();
for (const t of jigri) latest.set(t.chat, t); // files are read in name order: the last recording of a chat counts

for (const t of latest.values()) {
  console.error(`judging chat ${t.chat} (${golden(t.chat).title})`);
  bars.set(t.chat, await judgeBars(golden(t.chat), t));
  const items = reactionItems(t);
  messages += t.events.filter((e) => e.who === 'owner').length;
  reacted += new Set(t.events.filter((e) => e.who === 'agent' && e.kind === 'reaction' && !e.removed).map((e) => e.on ?? -1)).size;
  emojiSeen.push(...items.map((i) => i.emoji));
  emoji.push(...(await judgeEmoji(t)));
  // Claude's own answer is compared on expertise alone (G13); the reference chat apps on the whole chat (G7).
  for (const r of refs.filter((x) => x.chat === t.chat)) pairs.push(r.app === CLAUDE_OWN ? await judgeExpert(t, r) : await judgePair(t, r));
}

const card = scorecard({ jigri: [...latest.values()], refs, bars, pairs, emoji, messages, reacted, emojiSeen });
const when = new Date().toISOString();
writeFileSync(join(dir, 'scorecard.md'), report(card, when));
writeFileSync(join(dir, 'verdicts.json'), JSON.stringify({ when, bars: [...bars], pairs, emoji, card }, null, 2));
console.log(report(card, when));
