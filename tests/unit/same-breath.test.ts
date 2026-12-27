import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON } from '../../src/feel.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// 27 Dec 2026, chat 12: "plan my weekend", "i like hiking", "budget 5k", each 2 s after the last, got two answers side by side.
// burstMs is 2 s too, so the wait was over just before the next line came. Here the wait is 40 ms and the lines come 70 ms apart.

const OWNER = '1001';
const BURST = 40;
const APART = 70;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Opts = BrainOptions & { call: ToolCall };
class Hands implements HandsRunner {
  /** What each run was shown as his last words, and whether it was ended. */
  asked: string[] = [];
  ended: boolean[] = [];
  shown: ChatTurn[][] = [];
  ms = 200;
  before: (opts: Opts, nth: number) => Promise<void> = async () => {};
  async run(history: ChatTurn[], opts: Opts): Promise<BrainReply> {
    const nth = this.asked.push(history.filter((t) => t.role === 'user').at(-1)?.text ?? '') - 1;
    this.shown.push(history);
    this.ended[nth] = false;
    await this.before(opts, nth);
    await new Promise<void>((done, fail) => {
      const t = setTimeout(done, this.ms);
      opts.signal?.addEventListener('abort', () => (clearTimeout(t), (this.ended[nth] = true), fail(new Error('aborted'))));
      if (opts.signal?.aborted) (this.ended[nth] = true), fail(new Error('aborted'));
    });
    return { text: `answer ${nth + 1}`, model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}

async function paired() {
  const store = new Store(':memory:');
  const hands = new Hands();
  const channel = new FakeChannel();
  const app = new App(store, new FakeBrain(), channel, () => new Date('2026-12-27T14:30:00Z'), { timeZone: 'Asia/Kolkata', feel: { ...FEEL_ON, burstMs: BURST, bubbleMs: 0 }, hands, liveStatus: { holdMs: 0, gapMs: 30 } });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const from = channel.sent.length;
  const answers = (): string[] => channel.sent.slice(from).map((s) => s.text).filter((x) => x.startsWith('answer'));
  let id = 100;
  const says = (text: string, more: Partial<InboundMessage> = {}): Promise<void> => app.enqueue({ ...msg(OWNER, text), messageId: String(++id), ...more });
  const userRows = (): string[] => store.recentMessages(20).filter((t) => t.role === 'user').map((t) => t.text);
  return { store, hands, channel, app, answers, says, userRows };
}

test('SB1 three lines, each just after the wait for it was over, get one answer', async () => {
  const k = await paired();
  const all = [k.says('plan my weekend')];
  await sleep(APART);
  all.push(k.says('i like hiking'));
  await sleep(APART);
  all.push(k.says('budget 5k'));
  await Promise.all(all);
  await k.app.idle();
  assert.equal(k.answers().length, 1);
  assert.deepEqual(k.hands.ended, [true, true, false]);
  assert.equal(k.hands.asked.at(-1), 'plan my weekend\ni like hiking\nbudget 5k');
  assert.deepEqual(k.userRows(), ['plan my weekend\ni like hiking\nbudget 5k'], 'his lines are in the chat once');
});

test('SB2 a single line starts as soon as before, and is answered once', async () => {
  const k = await paired();
  const p = k.says('hello there');
  await sleep(BURST + 25);
  assert.equal(k.hands.asked.length, 1, 'its run began right after the usual wait');
  await p;
  assert.deepEqual(k.answers(), ['answer 1']);
});

test('SB3 a run that has called a tool is left alone: the new line gets its own answer', async () => {
  const k = await paired();
  k.hands.before = async (o, nth) => void (nth === 0 && (await o.call('recall', { query: 'x' }).catch(() => undefined)));
  const a = k.says('make me a plan');
  await sleep(APART);
  const b = k.says('what is NAT?');
  await Promise.all([a, b]);
  await k.app.idle();
  assert.equal(k.answers().length, 2);
  assert.deepEqual(k.hands.ended, [false, false]);
});

test('SB4 a stop, a forwarded line and a command never join the line before', async () => {
  for (const [text, more] of [['stop that', {}], ['win a prize', { forwarded: true }], ['/status', {}]] as [string, Partial<InboundMessage>][]) {
    const k = await paired();
    const a = k.says('plan my weekend');
    await sleep(APART);
    const b = k.says(text, more);
    await Promise.all([a, b]);
    await k.app.idle();
    assert.equal(k.hands.ended[0], false, text);
    assert.equal(k.hands.asked[0], 'plan my weekend');
    assert.ok(k.userRows().includes('plan my weekend'), text);
  }
});

test('SB5 another run still going is not touched when two quick lines come', async () => {
  const k = await paired();
  k.hands.ms = 400;
  k.hands.before = async (o, nth) => void (nth === 0 && (await o.call('recall', { query: 'x' }).catch(() => undefined)));
  const a = k.says('a long job');
  await sleep(APART);
  const b = k.says('what is NAT');
  await sleep(APART);
  const c = k.says('and PAT?');
  await Promise.all([a, b, c]);
  await k.app.idle();
  assert.deepEqual(k.hands.ended, [false, true, false]);
  assert.equal(k.hands.asked[2], 'what is NAT\nand PAT?');
  assert.equal(k.answers().length, 2);
});

test('SB6 /stop while the joined lines wait drops them all', async () => {
  const k = await paired();
  const a = k.says('plan my weekend');
  await sleep(APART);
  const b = k.says('budget 5k');
  await k.says('/stop');
  await Promise.all([a, b]);
  await k.app.idle();
  assert.equal(k.answers().length, 0);
  assert.equal(k.hands.asked.length, 1);
});
