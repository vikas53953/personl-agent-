import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerTo, clunky, readRecall } from '../golden/memory-judge.js';
import { FILLER, FIXES, MATTERS, REMARKS, fixScript, mattersScript, weekScript } from '../golden/memory-script.js';
import type { Transcript } from '../golden/transcript.js';

// The plain parts of the memory scorecard: the scripts' shape, reading a recording, reading the judge's
// lines. The judging itself is a real model call and is never checked with a stand-in.

const asks = (s: ReturnType<typeof weekScript>, part: string) => s.filter((x) => x.part === part);

test('MJ-1: the week script tells 20 things, restarts, then asks each one once', () => {
  const s = weekScript();
  assert.equal(asks(s, 'tell').length, 20);
  assert.equal(new Set(asks(s, 'ask').map((x) => x.id)).size, 20);
  const restart = s.findIndex((x) => x.do === 'restart');
  assert.ok(restart > 0);
  assert.ok(s.slice(0, restart).every((x) => x.part !== 'ask'), 'a question before the restart');
  assert.ok(s.slice(restart).every((x) => x.part !== 'tell'), 'a remark after the restart');
});

test('MJ-2: every remark is more than 20 chat lines behind when the questions start', () => {
  const s = weekScript();
  const restart = s.findIndex((x) => x.do === 'restart');
  const lastTell = s.map((x) => x.part).lastIndexOf('tell');
  // Each message of his gets at least one line back, so messages x 2 is the least number of lines.
  assert.ok((restart - lastTell - 1) * 2 > 20, 'the last remark is still in the lines the bot is shown');
});

test('MJ-3: no remark asks to be remembered, and no question repeats the words of the fact', () => {
  for (const r of REMARKS) {
    assert.doesNotMatch(r.say, /remember|yaad|note (this|that)|save (this|that)|don'?t forget/i, r.id);
    assert.notEqual(r.say, r.ask);
  }
  assert.equal(new Set([...REMARKS.map((r) => r.ask), ...FIXES.map((f) => f.ask)]).size, 30, 'two questions with the same words');
  for (const f of FILLER) assert.ok(!REMARKS.some((r) => r.ask === f) && !FIXES.some((x) => x.ask === f));
});

test('MJ-4: the correction script fixes each thing right after it is told, and asks after the restart and the view', () => {
  const s = fixScript();
  for (const f of FIXES) {
    const tell = s.findIndex((x) => x.id === f.id && x.part === 'tell');
    assert.equal(s[tell + 1]?.part, 'fix');
    assert.equal(s[tell + 1]?.id, f.id);
  }
  const restart = s.findIndex((x) => x.do === 'restart');
  assert.equal(s[restart + 1]?.part, 'view');
  assert.equal(new Set(s.slice(restart).filter((x) => x.part === 'ask').map((x) => x.id)).size, 10);
});

const T: Transcript = {
  app: 'jigri',
  chat: 19,
  recordedAt: '2026-12-18T00:00:00Z',
  via: 'unit',
  events: [
    { t: 0, who: 'owner', kind: 'text', text: 'q1' },
    { t: 500, who: 'agent', kind: 'reaction', text: '👍', on: 0 },
    { t: 900, who: 'agent', kind: 'status', text: 'thinking', removed: true },
    { t: 2000, who: 'agent', kind: 'text', text: 'a1' },
    { t: 2500, who: 'agent', kind: 'text', text: 'a1b' },
    { t: 3000, who: 'owner', kind: 'text', text: 'q2' },
    { t: 4000, who: 'agent', kind: 'text', text: 'Saved: something' },
    { t: 5000, who: 'owner', kind: 'text', text: 'q3' },
  ],
};

test('MJ-5: an answer is the content between his question and his next message, timed from the question', () => {
  assert.deepEqual(answerTo(T, 'q1'), { said: ['a1', 'a1b'], firstMs: 2000 });
  assert.deepEqual(answerTo(T, 'q3'), { said: [] });
  assert.deepEqual(answerTo(T, 'never sent'), { said: [] });
});

test('MJ-6: a "Saved:" line or a slash command shown to him is found', () => {
  assert.deepEqual(clunky(T), ['Saved: something']);
  const cmd: Transcript = { ...T, events: [T.events[0]!, { t: 1, who: 'agent', kind: 'text', text: 'send /memory to see it' }] };
  assert.equal(clunky(cmd).length, 1);
  const fine: Transcript = { ...T, events: [T.events[0]!, { t: 1, who: 'agent', kind: 'text', text: 'saved you a seat. noted the irony too' }] };
  assert.equal(clunky(fine).length, 0);
});

test('MJ-7: the judge lines are read; a missing verdict throws; judged twice, WRONG wins', () => {
  const got = readRecall('R01: RIGHT - says Whitefield\n**R02**: WRONG - no date\nR01: WRONG - on second thought', ['R01', 'R02']);
  assert.deepEqual(got.map((g) => g.right), [false, false]);
  assert.throws(() => readRecall('R01: RIGHT - ok', ['R01', 'R02']), /no verdict for R02/);
});

test('MJ-8: the "any matter" script tells 40 things, restarts, asks each once, and no question is used twice anywhere', () => {
  const s = mattersScript();
  assert.equal(s.filter((x) => x.part === 'tell').length, 40);
  assert.equal(new Set(s.filter((x) => x.part === 'ask').map((x) => x.id)).size, 40);
  const restart = s.findIndex((x) => x.do === 'restart');
  assert.ok(s.slice(0, restart).every((x) => x.part !== 'ask'));
  assert.ok((restart - s.map((x) => x.part).lastIndexOf('tell') - 1) * 2 > 20);
  assert.equal(new Set([...REMARKS, ...MATTERS].map((r) => r.ask)).size, 60);
  assert.equal(new Set(MATTERS.map((r) => r.id)).size, 40);
  for (const r of MATTERS) assert.doesNotMatch(r.say, /remember|yaad|don'?t forget/i, r.id);
});
