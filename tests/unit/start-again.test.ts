// 30 Dec 2026, found while the turn's "do" part was pinned: a run that is started again for more thinking time, or after a failure, must not
// do a thing twice that was still on its way. Scripted stand-ins: a pre-check, never the proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON } from '../../src/feel.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import type { Step } from '../../src/agent/steps.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

const OWNER = '1001';
const NOW = new Date('2026-12-29T05:00:00Z');
type Given = BrainOptions & { call: ToolCall; signal: AbortSignal; deep?: boolean; onStep: (s: Step) => void };
type Try = (call: (name: string, a?: Record<string, unknown>) => Promise<string>, o: Given) => Promise<string>;

async function play(text: string, checks: string[], ...tries: Try[]) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.script.push(...checks, ...Array<string>(10).fill('NO'));
  const channel = new FakeChannel();
  let buttons = 0;
  const reactions: string[] = [];
  const send = channel.send.bind(channel);
  // The chat app takes a moment for each message.
  Object.assign(channel, {
    react: async (_to: string, _id: string, emoji: string) => void reactions.push(emoji),
    unreact: async () => undefined,
    send: async (x: Parameters<typeof send>[0]) => {
      if (x.text.startsWith('Connect ')) buttons++;
      await new Promise((r) => setTimeout(r, 20));
      return send(x);
    },
  });
  let starts = 0;
  const given: Given[] = [];
  const hands = {
    joined: ['reminder'],
    async run(_h: ChatTurn[], o: Given): Promise<BrainReply> {
      given.push(o);
      const now = tries[starts++]!;
      const ended = new Promise<never>((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted')), { once: true }));
      ended.catch(() => undefined);
      const call = (name: string, a: Record<string, unknown> = {}): Promise<string> => o.call(name, a).then(String, (e: Error) => `REFUSED ${e.message}`);
      return { text: await Promise.race([now(call, o), ended]), model: 'x', inputTokens: 1, outputTokens: 1 };
    },
  };
  const app = new App(store, brain, channel, () => NOW, { timeZone: 'Asia/Kolkata', feel: { ...ALIVE_ON, burstMs: 0, bubbleMs: 0, lead: true }, hands, earlyCheck: false, carryOn: true, apps: { known: () => [] } } as unknown as ConstructorParameters<typeof App>[4]);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  await app.enqueue({ ...msg(OWNER, text), at: NOW, messageId: '101' });
  await app.idle();
  return { store, reactions, given, starts: () => starts, buttons: () => buttons };
}
const never = (): Promise<string> => new Promise(() => undefined);
const slack = { app: 'Slack' };

test('AGAIN-1: a connect button still on its way when more thinking time is asked for: no second start, one button', async () => {
  let deeper = '';
  const s = await play('connect my slack', [], async (call) => {
    const sent = call('connect_app', slack);
    deeper = await call('think_deeper');
    await sent;
    return 'tap it';
  }, async (call) => (await call('connect_app', slack), 'tap it'));
  assert.match(deeper, /^Too late for this message/);
  assert.equal(s.starts(), 1);
  assert.equal(s.buttons(), 1);
});

test('AGAIN-2: the run fails while that button is on its way: it is not started again, one button', async () => {
  const s = await play('connect my slack', [], async (call) => {
    void call('connect_app', slack);
    throw new Error('lost the line');
  }, async (call) => (await call('connect_app', slack), 'tap it'));
  assert.equal(s.starts(), 1);
  assert.equal(s.buttons(), 1);
});

test('AGAIN-3: a call made beside the ask for more thinking time is left to the second start, which does it once', async () => {
  let first = '';
  const s = await play('connect my slack', [], async (call) => {
    void call('think_deeper');
    first = await call('connect_app', slack);
    return never();
  }, async (call) => (await call('connect_app', slack), 'tap it'));
  assert.equal(first, 'REFUSED Starting again with more thinking time.');
  assert.equal(s.starts(), 2);
  assert.equal(s.buttons(), 1);

  const set = { action: 'set', at: '2026-12-29T18:00', text: 'call the bank' };
  const line = '[[REMIND {"at":"2026-12-29T18:00","text":"call the bank"}]]';
  const r = await play('remind me at 6 pm to call the bank', [line, line], async (call) => {
    void call('think_hard');
    first = await call('reminder', set);
    return never();
  }, async (call) => (await call('reminder', set), 'done, 6 pm'));
  assert.equal(first, 'REFUSED Starting again with more thinking time.');
  assert.equal(r.starts(), 2);
  assert.deepEqual(r.store.pendingJobs().map((j) => j.text), ['call the bank']);
});

test('AGAIN-4: a note of open work counts as done: no second start writes it again in other words', async () => {
  let deeper = '';
  const s = await play('compare two routers for me', [], async (call) => {
    await call('work_note', { title: 'compare two routers', next: 'read the prices' });
    deeper = await call('think_deeper');
    return 'on it';
  }, async (call) => (await call('work_note', { title: 'router comparison', next: 'read the prices' }), 'on it'));
  assert.match(deeper, /^Too late for this message/);
  assert.equal(s.starts(), 1);
  assert.equal(s.store.openTasks().length, 1);
});

test('AGAIN-5: a reaction beside the ask for more thinking time still lands, once, and the second start is told of it', async () => {
  let said = '';
  const s = await play('which router should i take, and why?', [], async (call) => {
    void call('think_deeper');
    said = await call('react', { emoji: '🤔' });
    return never();
  }, async () => 'the second one');
  assert.doesNotMatch(said, /^REFUSED/);
  assert.equal(s.starts(), 2);
  assert.deepEqual(s.reactions.filter((e) => e === '🤔'), ['🤔']);
  assert.match(s.given[1]!.note ?? '', /Your reaction is already on his message\./);
});

test('AGAIN-6: an ask that comes as the reply is already there: when that reply is asked for once more, the second try has its tools', async () => {
  let second = '';
  // The reaction line stands after other words, so the reply is asked for once more.
  const s = await play('which router should i take?', [], async (_call, o) => {
    queueMicrotask(() => o.onStep({ kind: 'tool', name: 'think_deeper' }));
    return 'let me see. React only.\n🤔';
  }, async (call) => ((second = await call('connect_app', slack)), 'the second one'));
  assert.equal(s.starts(), 2);
  assert.equal(s.given[1]!.deep, undefined);
  assert.doesNotMatch(second, /^REFUSED/);
});
