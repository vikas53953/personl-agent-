import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ask } from '../real-ai/grader.js';
import { CHATS, chat as golden } from './chats.js';
import { CLAUDE_OWN } from './judge.js';
import type { Transcript } from './transcript.js';

// node dist/tests/golden/reference.js <folder of transcripts> [--chats 16,35,36]
//
// Page v10, G13: "A blind judge rates Jigri's answer equal to Claude's own on the same question in 8 of 10."
// This records Claude's own answer to each expert question: the same real model through the owner's Claude sign-in,
// asked plainly, with no persona, no memory and none of Jigri's tools. One file per chat, `claude-NN.json`, beside
// the Jigri transcripts, so `run.js` compares the two blind (judge.ts, judgeExpert).
//
// Limits, said plainly: Claude here answers without a web search, so only questions that do not hang on today's
// numbers are compared: the ten expert questions, chats 35 to 43 and 45. It is Claude through Claude Code, not the claude.ai app.
// Only chats marked `reference` are ever sent: nothing of the owner's private world leaves in a question.

const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith('--') ? args[0] : '';
if (!out) {
  console.error('usage: node dist/tests/golden/reference.js <folder of transcripts> [--chats 16,35,36]');
  process.exit(2);
}
const i = args.indexOf('--chats');
/** The expert questions that stand on knowledge, not on today's market numbers. */
const DEFAULT = CHATS.filter((c) => c.n >= 30 && c.n <= 49 && c.goals.includes('G13') && c.reference && c.send.length === 1).map((c) => c.n);
const wanted = i >= 0 && args[i + 1] ? args[i + 1]!.split(',').map(Number) : DEFAULT;

const SYSTEM = 'You are Claude, an AI assistant made by Anthropic. Answer the question the way you would for a capable professional who asked you directly.';

const dir = resolve(out);
mkdirSync(dir, { recursive: true });
for (const n of wanted) {
  const c = golden(n);
  if (!c.reference) throw new Error(`golden chat ${n} holds his private world and is never sent as a plain question`);
  if (c.send.length !== 1 || c.send[0]!.startsWith('@')) throw new Error(`golden chat ${n} is not one plain question`);
  const started = Date.now();
  const answer = (await ask(c.send[0]!, SYSTEM)).trim();
  if (!answer) throw new Error(`Claude gave no answer for chat ${n}`);
  const t: Transcript = {
    app: CLAUDE_OWN,
    chat: n,
    recordedAt: new Date().toISOString(),
    via: 'claude-code, plain question, no tools',
    events: [
      { t: 0, who: 'owner', kind: 'text', text: c.send[0]! },
      { t: Date.now() - started, who: 'agent', kind: 'text', text: answer },
    ],
  };
  writeFileSync(join(dir, `${CLAUDE_OWN}-${String(n).padStart(2, '0')}.json`), JSON.stringify(t, null, 2));
  console.log(`chat ${n} (${c.title}): Claude's own answer recorded, ${answer.length} characters, ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
