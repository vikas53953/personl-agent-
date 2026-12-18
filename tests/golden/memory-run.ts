import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryReport, scoreFix, scoreWeek, type MemoryScore } from './memory-judge.js';
import { FIX_CHAT, MATTERS_CHAT, WEEK_CHAT } from './memory-script.js';
import { loadDir } from './transcript.js';

// node dist/tests/golden/memory-run.js <folder of recorded transcripts>
// Scores the memory lines of the goal page (G11, G17) from transcripts of app "jigri": chat 19 is the week
// script, chat 119 the correction script (tests/golden/memory-script.ts). The last recording of each counts.
// The judge is a real model call through the owner's Claude sign-in. There is no offline mode.

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node dist/tests/golden/memory-run.js <folder of transcripts>');
  process.exit(2);
}
const mine = loadDir(dir).filter((t) => t.app === 'jigri');
const week = mine.filter((t) => t.chat === WEEK_CHAT).at(-1);
const fix = mine.filter((t) => t.chat === FIX_CHAT).at(-1);
const matters = mine.filter((t) => t.chat === MATTERS_CHAT).at(-1);
if (!week && !fix && !matters) {
  console.error(`no transcript of chat ${WEEK_CHAT}, ${MATTERS_CHAT} or ${FIX_CHAT} of app "jigri" in that folder`);
  process.exit(2);
}
const scores: MemoryScore[] = [];
const detail: Record<string, unknown> = {};
if (week) {
  const r = await scoreWeek(week);
  scores.push(r.score);
  detail.week = r.verdicts;
}
if (matters) {
  const r = await scoreWeek(matters);
  scores.push(r.score);
  detail.matters = r.verdicts;
}
if (fix) {
  const r = await scoreFix(fix);
  scores.push(r.score);
  detail.fix = r.verdicts;
  detail.view = r.view;
}
const when = new Date().toISOString();
writeFileSync(join(dir, 'memory-scorecard.md'), memoryReport(scores, when));
writeFileSync(join(dir, 'memory-verdicts.json'), JSON.stringify({ when, scores, detail }, null, 2));
console.log(memoryReport(scores, when));
process.exit(scores.every((s) => s.pass) ? 0 : 1);
