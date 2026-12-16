import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, POKE_ON, type Feel } from '../../src/feel.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import { AGENT_PROMPT, agentPrompt } from '../../src/agent/agent-prompt.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { MAX_BUBBLES_POKE, bubbles } from '../../src/bubbles.js';
import { saysTime, shortWhen } from '../../src/time.js';
import { Friend } from '../../src/followups.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// M11: text like Poke. Rows P-1.. in docs/feel/M11-poke.md.
// A scripted stand-in for the model: a pre-check only. The proof is tests/real-ai/poke.test.ts.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-14T18:30:00Z'); // 15 Dec 2026, 00:00 IST
const LIVE: Feel = { ...POKE_ON, burstMs: 0, bubbleMs: 0 };

class Channel extends FakeChannel {
  reactions: { messageId: string; emoji: string }[] = [];
  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    this.reactions.push({ messageId, emoji });
  }
}

type Step = (call: ToolCall, history: ChatTurn[]) => Promise<string>;

class FakeHands implements HandsRunner {
  steps: Step[] = [];
  delays: number[] = [];
  async run(history: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    const step = this.steps.shift() ?? (async () => 'ok');
    const wait = this.delays.shift() ?? 1;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, wait);
      opts.signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('stopped'))));
    });
    return { text: await step(opts.call, history), model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}

async function paired(feel: Feel = LIVE) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const hands = new FakeHands();
  const channel = new Channel();
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, feel, hands, friend: new Friend(store, TZ, () => T0) });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const from = channel.sent.length;
  return { store, brain, hands, channel, app, out: () => channel.sent.slice(from), texts: () => channel.sent.slice(from).map((m) => m.text) };
}

let ids = 500;
const say = (text: string, more: Partial<InboundMessage> = {}): InboundMessage => ({ ...msg(OWNER, text), messageId: String(++ids), ...more });
const REMIND = (at: string, text: string, repeat = 'none') => `[[REMIND {"at":"${at}","repeat":"${repeat}","text":"${text}","urgent":false}]]`;
const chat = (store: Store) => store.recentMessages(20).map((r) => r.text);

test('P-1: a reminder for today whose reply carries the time goes out as one short bubble, with no receipt line and no Undo button', async () => {
  const { app, hands, brain, store, out } = await paired();
  brain.script.push(REMIND('2026-12-15T10:00', 'sign the contract'));
  let result = '';
  hands.steps.push(async (call) => {
    result = await call('set_reminder', { at: '2026-12-15T10:00', text: 'sign the contract' });
    return 'done, 10am';
  });
  await app.enqueue(say('remind me to sign it at 10am'));
  assert.match(result, /^Done: Reminder set: Tue 15 Dec, 10:00 am IST: sign the contract\./, 'the model is given the time the app stored');
  assert.equal(store.pendingJobs().length, 1);
  assert.deepEqual(out().map((m) => m.text), ['done, 10am']);
  assert.equal(out()[0]!.buttonRows, undefined, 'no Undo button');
  assert.equal(out()[0]!.replyTo, undefined, 'no quote box');
  assert.ok(chat(store).some((t) => t.includes('Reminder set: Tue 15 Dec, 10:00 am IST: sign the contract')), 'the chat the model reads keeps the full line');
});

test('P-2: when the reply leaves the time out, the app adds the stored time as its own small bubble', async () => {
  const { app, hands, brain, texts } = await paired();
  brain.script.push(REMIND('2026-12-15T00:05', 'drink water'));
  hands.steps.push(async (call) => (await call('set_reminder', { at: '2026-12-15T00:05', text: 'drink water' }), 'done'));
  await app.enqueue(say('remind me in 5 min to drink water'));
  assert.deepEqual(texts(), ['done', '12:05 am']);
});

test('P-3: a reminder for another day always shows the day and time the app stored, the short way', async () => {
  const { app, hands, brain, texts, out } = await paired();
  brain.script.push(REMIND('2026-12-16T09:00', 'call the plumber'));
  hands.steps.push(async (call) => (await call('set_reminder', { at: '2026-12-16T09:00', text: 'call the plumber' }), 'done, 9am'));
  await app.enqueue(say('remind me tomorrow 9 am to call the plumber'));
  assert.deepEqual(texts(), ['done, 9am', 'tomorrow 9:00 am: call the plumber']);
  assert.ok(out().every((m) => m.buttonRows === undefined));
});

test('P-3b: a repeating reminder and one a week away are shown with what the app stored', async () => {
  const { app, hands, brain, texts } = await paired();
  brain.script.push(REMIND('2026-12-22T07:30', 'gym', 'daily'));
  hands.steps.push(async (call) => (await call('set_reminder', { at: '2026-12-22T07:30', text: 'gym', repeat: 'daily' }), 'done, 7:30'));
  await app.enqueue(say('remind me every day from next tuesday 7:30 am gym'));
  assert.deepEqual(texts(), ['done, 7:30', 'tue 22 dec, 7:30 am, every day: gym']);
});

test('P-4: a time in the reply that is not the stored one does not hide the app\'s line', async () => {
  const { app, hands, brain, texts } = await paired();
  brain.script.push(REMIND('2026-12-15T10:00', 'sign the contract'));
  hands.steps.push(async (call) => (await call('set_reminder', { at: '2026-12-15T10:00', text: 'sign the contract' }), 'done, 11am'));
  await app.enqueue(say('remind me to sign it at 10am'));
  assert.deepEqual(texts(), ['done, 11am', '10:00 am']);
});

test('P-5: a fact he asked to keep still gets the app\'s own line', async () => {
  const { app, hands, brain, texts } = await paired();
  brain.script.push('[[REMEMBER {"fact":"Favourite number is 47."}]]');
  hands.steps.push(async (call) => (await call('remember', { fact: 'Favourite number is 47.' }), ''));
  await app.enqueue(say('remember my favourite number is 47'));
  assert.ok(texts().some((t) => /^Saved: /.test(t)));
});

test('P-6: an answer right under its own message is not quoted; one he has written past is', async () => {
  const { app, hands, out } = await paired();
  hands.delays.push(80, 1);
  hands.steps.push(async () => 'page is up');
  hands.steps.push(async () => 'all good');
  const first = say('make me a page on rag');
  const second = say('u there?');
  const a = app.enqueue(first);
  await new Promise((r) => setTimeout(r, 15));
  const b = app.enqueue(second);
  await Promise.all([a, b]);
  const quick = out().find((m) => m.text === 'all good')!;
  const late = out().find((m) => m.text === 'page is up')!;
  assert.equal(quick.replyTo, undefined, 'his newest message: the answer sits right under it');
  assert.equal(late.replyTo, first.messageId, 'he wrote again since: the late answer says which message it is for');
});

test('P-6b: with the look before M11 the same quick answer is quoted', async () => {
  const { app, hands, out } = await paired({ ...FEEL_ON, burstMs: 0, bubbleMs: 0 });
  hands.delays.push(80, 1);
  hands.steps.push(async () => 'page is up');
  hands.steps.push(async () => 'all good');
  const a = app.enqueue(say('make me a page on rag'));
  await new Promise((r) => setTimeout(r, 15));
  const second = say('u there?');
  const b = app.enqueue(second);
  await Promise.all([a, b]);
  assert.equal(out().find((m) => m.text === 'all good')!.replyTo, second.messageId);
});

test('P-7: never more than 3 bubbles', async () => {
  assert.equal(MAX_BUBBLES_POKE, 3);
  assert.equal(bubbles('a\nb\nc', [], 3).length, 3);
  assert.equal(bubbles('a\nb\nc\nd', [], 3).length, 1, 'four lines are an answer, not banter: one message');
  const { app, hands, texts } = await paired();
  hands.steps.push(async () => 'one\ntwo\nthree\nfour');
  await app.enqueue(say('hey'));
  assert.ok(texts().length <= 3);
});

test('P-8: saysTime reads a clock time in digits only, and only the stored one', () => {
  const at = (iso: string) => new Date(`${iso}:00+05:30`);
  const ten = at('2026-12-15T10:00');
  for (const ok of ['done, 10am', 'done, 10 am', '10:00 it is', 'set for 10.00', 'theek hai, 10 baje', 'Done, 10AM.']) assert.equal(saysTime(ok, ten, TZ), true, ok);
  for (const no of ['done', 'done, 11am', 'in 10 minutes', '10 things first', 'done, 110am', '2026-12-10', 'at 1:10 am']) assert.equal(saysTime(no, ten, TZ), false, no);
  const late = at('2026-12-15T22:04');
  for (const ok of ['done, 10:04', '22:04', '10.04 pm']) assert.equal(saysTime(ok, late, TZ), true, ok);
  for (const no of ['done, 10pm', '10:40', '110:04', '10:045']) assert.equal(saysTime(no, late, TZ), false, no);
  assert.equal(saysTime('done, 12:04', at('2026-12-15T00:04'), TZ), true);
  assert.equal(saysTime('done, 0:04', at('2026-12-15T00:04'), TZ), true);
});

test('P-9: shortWhen', () => {
  const at = (iso: string) => new Date(`${iso}:00+05:30`);
  assert.equal(shortWhen(at('2026-12-15T00:04'), T0, TZ), '12:04 am');
  assert.equal(shortWhen(at('2026-12-16T09:00'), T0, TZ), 'tomorrow 9:00 am');
  assert.equal(shortWhen(at('2026-12-23T18:30'), T0, TZ), 'wed 23 dec, 6:30 pm');
});

test('P-10: the Poke prompt keeps his Sharp Friend lines and changes only how replies are sent', () => {
  const p = agentPrompt(true);
  assert.equal(agentPrompt(false), AGENT_PROMPT);
  assert.equal(agentPrompt(), AGENT_PROMPT);
  for (const his of ['Tease freely', 'Attitude: 5 of 5', 'Never just agree.', 'Match his length.', 'Drop the act']) assert.ok(p.includes(his), his);
  assert.ok(p.includes('done, 10am'));
  assert.ok(!p.includes('Never send more than 4'));
  assert.ok(!p.includes('its own short line under your reply, and shows a card'));
  assert.ok(p.includes('a task that is done needs no comment, joke or question after it'));
  // Nothing of his persona is removed: the Poke prompt is the old one with three passages replaced.
  assert.ok(Math.abs(p.length - AGENT_PROMPT.length) < 900);
});

test('P-11: the reminder tool tells the model to say the time itself only when texting like Poke', () => {
  const tool = (poke: boolean) => handTools(['👍'], poke).find((t) => t.name === 'set_reminder')!.description;
  assert.match(tool(true), /done, 10am/);
  assert.match(tool(false), /"Reminder set" line under your reply/);
  assert.deepEqual(handTools(['👍'], true).map((t) => t.name), handTools(['👍']).map((t) => t.name));
});
