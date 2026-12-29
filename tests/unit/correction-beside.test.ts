import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON } from '../../src/feel.js';
import { Friend } from '../../src/followups.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// 27 Dec 2026, real Telegram: a correction sent 4 s after the first line, while that line was still being worked on, was lost. Each
// line has its own run, so the first one kept the old value and the second one saw no note to correct.

const OWNER = '1001';
const NOW = new Date('2026-12-26T14:30:00Z');
const FIRST = 'the plumber quoted 4,500 for the geyser';
const FIX = 'wrong, it was 5,400';
const OLD = '[[REMEMBER {"fact":"Plumber quoted 4,500 for the geyser.","quiet":true}]]';
const NEW = '[[REMEMBER {"fact":"Plumber quoted 5,400 for the geyser.","quiet":true}]]';
const SETTLED = '[[FORGET {"n":1}]]\n[[REMEMBER {"fact":"Plumber quoted 5,400 for the geyser."}]]';

type Step = (call: ToolCall) => Promise<string>;
class Hands implements HandsRunner {
  steps: Step[] = [];
  async run(_h: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    return { text: await (this.steps.shift() ?? (async () => 'ok'))(opts.call), model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}
/** The own-words checks answer by the line they are about; the look at notes kept side by side answers with `settle`. */
class Checks extends FakeBrain {
  answers = new Map<string, string>();
  settle: (string | Error)[] = [];
  settled: { turns: ChatTurn[]; note: string }[] = [];
  override async reply(turns: ChatTurn[], opts?: BrainOptions): Promise<BrainReply> {
    const note = opts?.note ?? '';
    const done = (text: string): BrainReply => ({ text, model: 'fake', inputTokens: 1, outputTokens: 1 });
    if (/came close together/.test(note)) {
      this.settled.push({ turns, note });
      const a = this.settle.shift() ?? 'NONE';
      if (a instanceof Error) throw a;
      return done(a);
    }
    return done(this.answers.get(turns.filter((t) => t.role === 'user').at(-1)?.text ?? '') ?? 'nothing to keep');
  }
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function door(): { open: () => void; wait: Promise<void> } {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { open, wait };
}
async function paired() {
  const store = new Store(':memory:');
  const brain = new Checks();
  const hands = new Hands();
  const app = new App(store, brain, new FakeChannel(), () => NOW, { timeZone: 'Asia/Kolkata', feel: { ...FEEL_ON, burstMs: 0, bubbleMs: 0 }, hands, friend: new Friend(store, 'Asia/Kolkata', () => NOW), liveStatus: { holdMs: 0, gapMs: 30 } });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  return { store, brain, hands, app };
}
type Kit = Awaited<ReturnType<typeof paired>>;
const notes = (k: Kit): string[] => k.store.facts().map((f) => f.fact);
const keep: Step = async (call) => {
  await call('remember', { fact: 'x', quiet: true });
  return 'ok';
};
/** Two lines, the second while the first is still worked on. `last`: whose note is saved last. */
async function beside(k: Kit, a: string, b: string, last: 'first' | 'second', second: Step = keep): Promise<void> {
  const one = door();
  const two = door();
  k.hands.steps.push(async (call) => (await one.wait, keep(call)), async (call) => (await two.wait, second(call)));
  const p = k.app.enqueue(msg(OWNER, a));
  await sleep(10);
  const q = k.app.enqueue(msg(OWNER, b));
  await sleep(10);
  const [x, y] = last === 'first' ? [two, one] : [one, two];
  x.open();
  await sleep(10);
  y.open();
  await Promise.all([p, q]);
  await k.app.idle();
}

for (const last of ['first', 'second'] as const)
  test(`COR-1: a correction sent while the first line is still worked on replaces it (the ${last} line's note saved last)`, async () => {
    const k = await paired();
    k.brain.answers.set(FIRST, OLD).set(FIX, NEW);
    k.brain.settle.push(`[[FORGET {"n":1}]]\n${SETTLED.replace('"n":1', '"n":2')}`);
    await beside(k, FIRST, FIX, last);
    assert.deepEqual(notes(k), ['Plumber quoted 5,400 for the geyser.']);
    assert.equal(k.store.awayFacts().length, 0, 'the wrong value is kept nowhere');
    assert.equal(k.store.facts()[0]!.said, FIX);
  });

test('COR-2: nor does the old value stay when the run of the correction kept nothing', async () => {
  const k = await paired();
  k.brain.answers.set(FIRST, OLD);
  k.brain.settle.push(SETTLED);
  await beside(k, FIRST, FIX, 'second', async () => '5,400 is steep');
  assert.deepEqual(notes(k), ['Plumber quoted 5,400 for the geyser.']);
});

test('COR-3: two lines about different things both stay, and only his own lines are read', async () => {
  const k = await paired();
  k.brain.answers.set(FIRST, OLD).set('flat 301 is being renovated', '[[REMEMBER {"fact":"Flat 301 is being renovated.","quiet":true}]]');
  await beside(k, FIRST, 'flat 301 is being renovated', 'second');
  assert.equal(notes(k).length, 2);
  assert.equal(k.brain.settled.length, 1);
  assert.deepEqual(k.brain.settled[0]!.turns.filter((t) => t.role === 'user').map((t) => t.text), [FIRST, 'flat 301 is being renovated']);
});

test('COR-4: an older note is out of its reach, and so is a new note with nothing replaced', async () => {
  const k = await paired();
  k.store.addFact('Sister lives in Pune.', NOW);
  k.brain.answers.set(FIRST, OLD);
  k.brain.settle.push('[[FORGET {"n":1}]]\n[[REMEMBER {"fact":"Owes someone money."}]]');
  await beside(k, FIRST, FIX, 'second', async () => 'ok');
  assert.deepEqual(notes(k), ['Sister lives in Pune.', 'Plumber quoted 4,500 for the geyser.']);
});

test('COR-5: a look that fails is made again after his next message; then it is done', async () => {
  const k = await paired();
  k.brain.answers.set(FIRST, OLD);
  k.brain.settle.push(new Error('down'), new Error('down'), SETTLED);
  await beside(k, FIRST, FIX, 'second', async () => 'ok');
  assert.deepEqual(notes(k), ['Plumber quoted 4,500 for the geyser.']);
  await k.app.enqueue(msg(OWNER, 'haha'));
  await k.app.idle();
  assert.deepEqual(notes(k), ['Plumber quoted 5,400 for the geyser.']);
  await k.app.enqueue(msg(OWNER, 'ok'));
  await k.app.idle();
  assert.equal(k.brain.settled.length, 3);
});

test('COR-6: lines one after the other, or side by side with nothing kept, cost no extra call', async () => {
  const k = await paired();
  k.brain.answers.set(FIRST, OLD);
  k.hands.steps.push(keep);
  await k.app.enqueue(msg(OWNER, FIRST));
  await k.app.enqueue(msg(OWNER, 'haha'));
  await beside(k, 'hello', 'you there?', 'second', async () => 'ok');
  assert.equal(k.brain.settled.length, 0);
});

test('COR-7: a correction the check keeps no note of is answered with the new value, not with "say it once more" (chat 67)', async () => {
  const k = await paired();
  let told = '';
  k.hands.steps.push(async (call) => {
    told = await call('remember', { fact: 'Plumber quoted 5,400 for the geyser.' });
    return '5,400, got it';
  });
  await k.app.enqueue(msg(OWNER, 'that plumber price i told you is wrong btw, it is 5,400'));
  await k.app.idle();
  assert.deepEqual(notes(k), []);
  assert.match(told, /^Not put in your notes/);
  assert.match(told, /never say that it did not stick or ask him to say it again/);
  assert.match(told, /Only if his message asks you to remember/);
});
