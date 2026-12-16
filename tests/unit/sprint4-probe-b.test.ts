import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, type Feel } from '../../src/feel.js';
import type { BrainOptions, BrainReply, Channel, ChatTurn, InboundMessage, OutboundMessage } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { Step } from '../../src/agent/steps.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Independent checker "b", Sprint 4 milestone 2 (reply quoting, S4-T1). Each probe here FAILS on the
// code as built and shows one defect. Scripted brain: a pre-check of the app's own rules only.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-15T18:30:00Z');
const LIVE: Feel = { ...FEEL_ON, burstMs: 0, bubbleMs: 0 };

interface Out {
  kind: 'text' | 'picture' | 'file';
  what: string;
  quotes: string | undefined;
  chat: Channel;
  silent: boolean;
  card: boolean;
}

class ThreadChannel extends FakeChannel {
  out: Out[] = [];
  override async send(m: OutboundMessage): Promise<string | undefined> {
    const id = await super.send(m);
    this.out.push({ kind: 'text', what: m.text, quotes: m.replyTo, chat: m.channel, silent: m.silent === true, card: (m.buttons?.length ?? 0) > 0 });
    return id;
  }
  async sendPhoto(_to: string, _image: Uint8Array, caption?: string, channel?: Channel, replyTo?: string): Promise<string | undefined> {
    this.out.push({ kind: 'picture', what: caption ?? '', quotes: replyTo, chat: channel ?? 'telegram', silent: false, card: false });
    return 'p';
  }
  async sendFile(_to: string, name: string, _bytes: Uint8Array, _caption?: string, channel?: Channel, replyTo?: string): Promise<string | undefined> {
    this.out.push({ kind: 'file', what: name, quotes: replyTo, chat: channel ?? 'telegram', silent: false, card: false });
    return 'f';
  }
  async remove(): Promise<void> {}
  async react(): Promise<void> {}
}

type Call = (name: string, args: Record<string, unknown>) => Promise<string>;
type RunOpts = BrainOptions & { call: Call; deep?: boolean; onStep?: (s: Step) => void };
type Script = (call: Call, history: ChatTurn[], opts: RunOpts) => Promise<string>;

class ThreadHands implements HandsRunner {
  steps: Script[] = [];
  runs: { history: ChatTurn[]; note: string }[] = [];
  async run(history: ChatTurn[], opts: RunOpts): Promise<BrainReply> {
    this.runs.push({ history, note: opts.note ?? '' });
    const step = this.steps.shift() ?? (async () => 'ok');
    const stopped = new Promise<never>((_, reject) => {
      if (opts.signal?.aborted) reject(new Error('stopped'));
      opts.signal?.addEventListener('abort', () => reject(new Error('stopped')));
    });
    const text = await Promise.race([step(opts.call, history, opts), stopped]);
    return { text, model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail(`never happened: ${what}`);
    await sleep(3);
  }
}
function door(): { open: () => void; wait: Promise<void> } {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { open, wait };
}

async function paired(opts: { earlyCheck?: boolean } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const hands = new ThreadHands();
  const channel = new ThreadChannel();
  const app = new App(store, brain, channel, () => T0, {
    timeZone: TZ,
    feel: LIVE,
    hands: hands as unknown as HandsRunner,
    picture: async () => new Uint8Array(400).fill(7),
    liveStatus: { holdMs: 0, gapMs: 5 },
    ...(opts.earlyCheck === false ? { earlyCheck: false } : {}),
  });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const from = channel.out.length;
  const shown = () => channel.out.slice(from).filter((o) => !o.silent);
  return { store, brain, hands, channel, app, shown };
}

let ids = 7000;
const say = (text: string, more: Partial<InboundMessage> = {}): InboundMessage => ({ ...msg(OWNER, text), messageId: String(++ids), ...more });
const byWords =
  (scripts: Record<string, Script>): Script =>
  (call, history, opts) =>
    scripts[history.at(-1)!.text]!(call, history, opts);

test('PROBE-B1 (S4-T1, "nothing between, nothing quoted"): a line sent while a job runs, answered before the job sends anything, quotes its message anyway', async () => {
  // The owner's own case: the infographic job runs, he asks "how long?", and the answer lands right under his question.
  const { app, hands, shown } = await paired();
  const dJob = door();
  const script = byWords({
    'make an infographic on skydive': async () => (await dJob.wait, 'here is the infographic'),
    'how long?': async () => 'a minute more',
  });
  hands.steps.push(script, script);
  const job = app.enqueue(say('make an infographic on skydive'));
  await until(() => hands.runs.length === 1, 'the job runs');
  const side = say('how long?');
  await app.enqueue(side);
  // Nothing at all reached the chat between "how long?" and its answer (no status line either: none was scripted).
  const answer = shown().find((o) => o.what === 'a minute more');
  assert.ok(answer, 'the side answer went out');
  try {
    assert.equal(answer.quotes, undefined, 'nothing stands between "how long?" and its answer, so nothing may be quoted (spec S4-T1)');
  } finally {
    dJob.open();
    await job;
    await app.idle();
  }
});

test('PROBE-B2 (S4-T1, "anything another run sent"): a card sent by another run stands between, yet the answer does not quote', async () => {
  // Both messages come in the same batch, as in the builder's own T1-c row, so only what the runs send can stand between.
  const { app, hands, brain, shown } = await paired({ earlyCheck: false });
  // The own-words check finds nothing to carry out, so the reminder becomes a card (law 4 fallback).
  brain.script.push('nothing here');
  const dAns = door();
  const script = byWords({
    'remind me about the dentist': async (call) => {
      const r = await call('set_reminder', { at: '2026-12-16T09:00', text: 'dentist' });
      assert.match(r, /card/);
      return '';
    },
    'what is a sprint?': async () => (await dAns.wait, 'a short block of work'),
  });
  hands.steps.push(script, script);
  const mA = say('remind me about the dentist');
  const mB = say('what is a sprint?');
  const a = app.enqueue(mA);
  const b = app.enqueue(mB);
  await until(() => hands.runs.length === 2, 'both runs go on side by side');
  await a;
  await until(() => shown().some((o) => o.card), 'the reminder card of the first run is in the chat');
  dAns.open();
  await b;
  await app.idle();
  const order = shown().map((o) => [o.card ? 'card' : o.kind, o.what.slice(0, 30), o.quotes]);
  const answer = shown().find((o) => o.what === 'a short block of work')!;
  assert.ok(shown().indexOf(answer) > shown().findIndex((o) => o.card), JSON.stringify(order));
  assert.equal(answer.quotes, mB.messageId, `the card of the other run stands between "what is a sprint?" and its answer: ${JSON.stringify(order)}`);
});

test('PROBE-B3 (S4-T1 / T1-e, "only the first thing a run sends carries the quote"): a run whose first send went out plain quotes on a later send', async () => {
  const { app, hands, shown } = await paired();
  const d2 = door();
  const script = byWords({
    'make a picture and a page on iam': async (call) => {
      await call('send_picture', { html: '<b>iam</b>', caption: 'the picture' });
      await d2.wait;
      await call('send_file', { name: 'iam.html', content: '<html>iam</html>', caption: 'the page' });
      return 'both are with you';
    },
    'nice': async () => 'glad you like it',
  });
  hands.steps.push(script, script);
  const job = say('make a picture and a page on iam');
  const a = app.enqueue(job);
  await until(() => shown().some((o) => o.kind === 'picture'), 'the picture is out');
  // The picture was the first thing this run sent, right under his message: it quoted nothing.
  assert.equal(shown().find((o) => o.kind === 'picture')!.quotes, undefined);
  // Now he writes, and the other run answers: both land below the picture.
  await app.enqueue(say('nice'));
  d2.open();
  await a;
  await app.idle();
  const mine = shown().filter((o) => ['the picture', 'iam.html', 'both are with you'].includes(o.what)).map((o) => [o.kind, o.what, o.quotes]);
  assert.deepEqual(mine, [
    ['picture', 'the picture', undefined],
    ['file', 'iam.html', undefined],
    ['text', 'both are with you', undefined],
  ], 'the first send of the run went out plain, so no later send of it may quote (spec: only the first thing a run sends carries the quote)');
});
