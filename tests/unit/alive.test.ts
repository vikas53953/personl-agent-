import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON, POKE_ON, leadReaction, leadSettled, type Feel } from '../../src/feel.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { agentPrompt } from '../../src/agent/agent-prompt.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { ChannelRouter } from '../../src/channels/router.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// 18 Dec 2026, the owner's approved page v10, lines G5 and G6: no "seen" eyes on every message, and the brain's own
// reaction, read from the context, tapped as it starts to write (the first line of its reply, one emoji alone).
// A scripted stand-in for the model: a pre-check only. What counts is the golden chats with the real AI.

const OWNER = '1001';
const T0 = new Date('2026-12-18T12:00:00Z');
const LIVE: Feel = { ...ALIVE_ON, burstMs: 0, bubbleMs: 0 };

class Chan extends FakeChannel {
  log: string[] = [];
  async react(_to: string, id: string, emoji: string): Promise<void> {
    this.log.push(`react ${id} ${emoji}`);
  }
  async unreact(_to: string, id: string): Promise<void> {
    this.log.push(`unreact ${id}`);
  }
}

type Run = (opts: BrainOptions & { call: ToolCall; onText?: (soFar: string) => void }) => Promise<string>;

class Hands implements HandsRunner {
  next: Run = async () => 'ok';
  async run(_history: ChatTurn[], opts: BrainOptions & { call: ToolCall; onText?: (soFar: string) => void }): Promise<BrainReply> {
    return { text: await this.next(opts), model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}

async function paired(feel: Feel = LIVE, viaRouter = true) {
  const store = new Store(':memory:');
  const hands = new Hands();
  const channel = new Chan();
  // Through the router, as on the live bot: the path every earlier feel test left out.
  const app = new App(store, new FakeBrain(), viaRouter ? new ChannelRouter(channel) : channel, () => T0, { timeZone: 'Asia/Kolkata', feel, hands });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const from = channel.sent.length;
  channel.log.length = 0;
  return { app, hands, channel, store, texts: () => channel.sent.slice(from).map((s) => s.text) };
}

let ids = 500;
const say = (text: string): InboundMessage => ({ ...msg(OWNER, text), messageId: String(++ids) });

test('AL-1: leadReaction: one allowed emoji alone on the first line, and only once that line has ended', () => {
  assert.deepEqual(leadReaction('🔥\nnice one', false), { emoji: '🔥', rest: 'nice one' });
  assert.equal(leadReaction('🔥', false), undefined, 'the line may still go on');
  assert.deepEqual(leadReaction('🔥', true), { emoji: '🔥', rest: '' });
  assert.deepEqual(leadReaction('\n ❤️ \nsorry man', true), { emoji: '❤', rest: 'sorry man' });
  assert.equal(leadReaction('🔥 nice one\nmore', true), undefined, 'an emoji in a line of words is words');
  assert.equal(leadReaction('ok\n🔥', true), undefined, 'only the first line');
  assert.equal(leadReaction('🍕\nlunch', true), undefined, 'not a reaction Telegram allows');
  assert.equal(leadReaction('', true), undefined);
});

test('AL-2: no eyes on arrival; the emoji the reply opens with is tapped while it is written and is not sent as words', async () => {
  const { app, hands, channel, texts } = await paired();
  const order: string[] = [];
  hands.next = async (o) => {
    order.push(`at start: ${channel.log.join(',') || 'nothing'}`);
    o.onText?.('😎');
    order.push(`emoji not ended: ${channel.log.join(',') || 'nothing'}`);
    o.onText?.('😎\nyo');
    await new Promise((r) => setTimeout(r, 5));
    order.push(`line ended: ${channel.log.join(',')}`);
    return '😎\nyo. what broke';
  };
  const m = say('hey');
  await app.enqueue(m);
  assert.deepEqual(order, ['at start: nothing', 'emoji not ended: nothing', `line ended: react ${m.messageId} 😎`]);
  assert.deepEqual(channel.log, [`react ${m.messageId} 😎`], 'one reaction, never taken off, no eyes');
  assert.deepEqual(texts(), ['yo. what broke']);
});

test('AL-3: a reply that is only the emoji line is a reaction and no words', async () => {
  const { app, hands, channel, store, texts } = await paired();
  hands.next = async () => '👍';
  const m = say('ok thanks');
  await app.enqueue(m);
  assert.deepEqual(channel.log, [`react ${m.messageId} 👍`]);
  assert.deepEqual(texts(), []);
  assert.equal(store.recentMessages(5).at(-1)?.text, 'Reacted: 👍');
});

test('AL-4: no emoji line means no reaction at all: nothing is put for the sake of it', async () => {
  const { app, hands, channel, texts } = await paired();
  hands.next = async () => '441';
  await app.enqueue(say("what's 18% of 2,450"));
  assert.deepEqual(channel.log, []);
  assert.deepEqual(texts(), ['441']);
});

test('AL-5: the emoji written before a tool call is tapped once; the closing words may open with it again without a second tap', async () => {
  const { app, hands, channel, texts } = await paired();
  hands.next = async (o) => {
    o.onText?.('🤔\n');
    o.onText?.(''); // a new block after the tool call
    o.onText?.('🤔\nhere is what i found');
    return '🤔\nhere is what i found';
  };
  const m = say('is this plan any good');
  await app.enqueue(m);
  assert.deepEqual(channel.log, [`react ${m.messageId} 🤔`]);
  assert.deepEqual(texts(), ['here is what i found']);
});

test('AL-6: with the M11 look the first line is left alone and the eyes still come off through the router', async () => {
  const { app, hands, channel, texts } = await paired({ ...POKE_ON, burstMs: 0, bubbleMs: 0 });
  hands.next = async () => 'yo';
  const m = say('hey');
  await app.enqueue(m);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(channel.log, [`react ${m.messageId} 👀`, `unreact ${m.messageId}`], 'the live router passes the removal on');
});

test('AL-7: the brain is told about the first line and has no react tool to spend a step on; the M11 prompt and tools are unchanged', () => {
  assert.match(agentPrompt(true, true), /make that one emoji the first line of your reply/);
  assert.doesNotMatch(agentPrompt(true, true), /use the react tool/);
  assert.match(agentPrompt(true, false), /use the react tool/);
  assert.equal(handTools(['👍'], true, true).some((t) => t.name === 'react'), false);
  assert.equal(handTools(['👍'], true).some((t) => t.name === 'react'), true);
  assert.equal(ALIVE_ON.eyes, false);
  assert.equal(ALIVE_ON.lead, true);
});

test('AL-8: a line written before the emoji line (the model planning on the page, seen on Opus 21 Dec) is not part of the answer', () => {
  const t = 'Drop the act; calm. Reaction 💔 or 🤗? Maybe 🤗. Lowercase.\n🤗\nthat is a crappy feeling\nwhat actually broke?';
  assert.deepEqual(leadReaction(t, true), { emoji: '🤗', rest: 'that is a crappy feeling\nwhat actually broke?', dropped: 'Drop the act; calm. Reaction 💔 or 🤗? Maybe 🤗. Lowercase.' });
  assert.equal(leadReaction('Drop the act; calm.\n🤗', false), undefined, 'the emoji line may still go on');
  assert.equal(leadReaction('line one\nline two\n🤗\nrest', true), undefined, 'only the second line, never deeper');
  assert.equal(leadSettled('first line\nsecond'), false);
  assert.equal(leadSettled('first line\nsecond\n'), true);
});

test('AL-9: nothing is previewed while the second line is an emoji line with no words after it yet', () => {
  assert.equal(leadSettled('plan line\n🤗\n'), false);
  assert.equal(leadSettled('plan line\n🤗\n\n'), false);
  assert.equal(leadSettled('first line\na second line that is long'), true, 'longer than an emoji line can be');
  assert.equal(leadSettled('first line\nshort'), false);
});
