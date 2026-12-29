import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { ALIVE_ON, POKE_ON, askAgain, asksForWords, leadReaction, leadSettled, strayLead, tuckEmoji, type Feel } from '../../src/feel.js';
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
  assert.doesNotMatch(agentPrompt(true, true), /👀/, 'the app\'s own "seen" mark is not offered');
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

test('AL-S1: strayLead: a reaction line after other words, and none of the words is lost', () => {
  assert.deepEqual(strayLead('Conversation ender. React only.\n😁'), { emoji: '😁', rest: 'Conversation ender. React only.' });
  assert.deepEqual(strayLead('nothing to add\n.'), { emoji: '', rest: 'nothing to add' });
  for (const t of ['one\ntwo\n🤗\nthree', 'Hi Sam,\nsee you\n—\nArjun', '```\na\n.\n```',
    '😁', '😁\nhaha', '.\nok', 'ok', 'a\nb', 'plan\n🤗\nwords', 'nice 😁\nyes', '']) assert.equal(strayLead(t), undefined, t);
});

test('AL-S2: words and then the emoji line: the reply is asked for once more, and only the second one reaches him', async () => {
  const { app, hands, channel, texts } = await paired();
  const notes: string[] = [];
  let n = 0;
  hands.next = async (o) => {
    notes.push(o.note ?? '');
    return ++n === 1 ? 'Conversation ender. React only.\n😁' : '😁';
  };
  await app.enqueue(say('lol ok'));
  assert.equal(n, 2);
  assert.doesNotMatch(notes[0]!, /was not sent/);
  assert.match(notes[1]!, /first line is the reaction/);
  assert.deepEqual(texts(), []);
  assert.deepEqual(channel.log.filter((l) => l.startsWith('react')).map((l) => l.split(' ')[2]), ['😁']);
});

test('AL-S3: the same shape twice: asked for once more only; the words go out and the emoji is tapped, not sent', async () => {
  const { app, hands, channel, texts } = await paired();
  let n = 0;
  hands.next = async () => (n++, '391\n👍');
  await app.enqueue(say('what is 17 times 23'));
  assert.equal(n, 2);
  assert.deepEqual(texts(), ['391']);
  assert.equal(channel.log.filter((l) => l.endsWith('👍')).length, 1);
});

test('AL-S4: a second try that fails leaves him the first reply, never "brain down"', async () => {
  const { app, hands, texts } = await paired();
  let n = 0;
  hands.next = async () => {
    if (++n === 1) return 'ok\n👍';
    throw new Error('claude -p failed');
  };
  await app.enqueue(say('ok then'));
  assert.equal(n, 2);
  assert.deepEqual(texts(), ['ok']);
});

test('AL-S7: his message gets the emoji before the second try, which only settles the words, and gets no second one', async () => {
  const { app, hands, channel, texts } = await paired();
  const reacts = (): string[] => channel.log.filter((l) => l.startsWith('react')).map((l) => l.split(' ')[2]!);
  let n = 0;
  let before: string[] = [];
  hands.next = async () => {
    if (++n === 1) return 'Conversation ender. React only.\n😁';
    await new Promise((r) => setTimeout(r, 20));
    before = reacts();
    return '👍\nsee you';
  };
  await app.enqueue(say('haha fair'));
  assert.equal(n, 2);
  assert.deepEqual(before, ['😁']);
  assert.deepEqual(reacts(), ['😁']);
  assert.deepEqual(texts(), ['see you']);

  // He asked for an emoji itself: the last line may be the answer, so nothing is tapped ahead.
  n = 0;
  hands.next = async () => {
    if (++n === 1) return 'this one\n🔥';
    await new Promise((r) => setTimeout(r, 20));
    before = reacts();
    return '👍\nthis one 🔥';
  };
  await app.enqueue(say('give me one emoji for hot'));
  assert.deepEqual(before, ['😁']);
});

test('AL-S8: a second try with nothing in it leaves him the first reply', async () => {
  const { app, hands, texts } = await paired();
  let n = 0;
  hands.next = async () => (++n === 1 ? '391\n👍' : '');
  await app.enqueue(say('what is 17 times 23'));
  assert.equal(n, 2);
  assert.deepEqual(texts(), ['391']);
});

test('AL-S9: a second try with no words never costs him an answer he asked for, and the log says what was left out', async () => {
  const { app, hands, store, texts, channel } = await paired();
  const notes: string[] = [];
  let first = '391\n👍';
  let n = 0;
  hands.next = async (o) => {
    notes.push(o.note ?? '');
    return ++n === 1 ? first : '👍';
  };
  await app.enqueue(say('what is 17 times 23'));
  assert.deepEqual(texts(), ['391']);
  assert.match(notes[1]!, /as it stood: "391"/);
  assert.equal(channel.log.filter((l) => l.endsWith('👍')).length, 1);
  const lines = (): string[] => store.auditRows().map((r) => r.detail).filter((d) => d.startsWith('lead: the second try'));
  assert.deepEqual(lines(), ['lead: the second try has no words, the 3 chars of the first were sent']);

  n = 0;
  first = 'Conversation ender. React only.\n😁';
  await app.enqueue(say('lol ok'));
  assert.deepEqual(texts(), ['391']);
  assert.equal(lines()[1], 'lead: the second try has no words, the 31 chars of the first were not sent');
});

test('AL-S10: which messages ask for words', () => {
  for (const t of ['what is 17 times 23', '17*23', 'kal kya plan hai', 'tell me a joke', 'ok and when is it', 'you there?', 'mera schedule batao', 'yaar how do i fix this', 'draft a mail to sam', 'क्या हाल है']) assert.equal(asksForWords(t), true, t);
  for (const t of ['lol ok', 'haha fair', 'k', 'thanks yaar', 'hmm', 'good night', 'chal nikalta hu', 'kal dekhte hain', 'anyway monday it is', 'my friday deploy got pushed again']) assert.equal(asksForWords(t), false, t);
});

test('AL-S5: a run that did something is never started again for its reaction line', async () => {
  const { app, hands, store, texts } = await paired();
  let n = 0;
  hands.next = async (o) => {
    n++;
    await o.call('set_reminder', { text: 'call mom', at: '2026-12-18T20:00' });
    return 'done, 8pm\n👍';
  };
  await app.enqueue(say('remind me at 8pm to call mom'));
  assert.equal(n, 1);
  assert.ok(!texts().includes('👍'));
  assert.match(texts().join('|'), /done, 8pm/);
  assert.ok(store.pendingJobs().length <= 1);
});

test('AL-S6: an emoji Telegram does not take as a reaction is never a bubble of its own', async () => {
  assert.equal(askAgain('🤞'), true);
  assert.equal(askAgain('.\n🤞'), true);
  assert.equal(askAgain('all the best\n🤞'), true);
  for (const t of ['👍', '.', '🤞\nall the best', 'all the best 🤞', 'done, 7pm', '1\n2', '👍\nok', '']) assert.equal(askAgain(t), false, t);
  assert.equal(tuckEmoji('all the best\n🤞'), 'all the best 🤞');
  assert.equal(tuckEmoji('🤞\nall the best'), '🤞 all the best');
  assert.equal(tuckEmoji('🍕\n🍔\n🍟'), '🍕 🍔 🍟');
  assert.equal(tuckEmoji('all the best\n\n🤞'), 'all the best 🤞');
  assert.equal(tuckEmoji('here it is\nhttps://x.com/a\n🤞'), 'here it is 🤞\nhttps://x.com/a');
  assert.equal(tuckEmoji('two of them\n<block>\n🍕\n🍔\n</block>\n🤞'), 'two of them 🤞\n<block>\n🍕\n🍔\n</block>');
  assert.equal(tuckEmoji('🤞', true), '', 'his message has its reaction already');
  assert.equal(tuckEmoji('🤞'), '🤞');
  assert.equal(tuckEmoji('```\n🍕\n```'), '```\n🍕\n```');
  assert.equal(tuckEmoji('one\n\n2\n#'), 'one\n\n2\n#');

  const a = await paired();
  let n = 0;
  a.hands.next = async () => (++n === 1 ? '🤞' : '👍');
  await a.app.enqueue(say('interview tomorrow'));
  assert.equal(n, 2);
  assert.deepEqual(a.texts(), []);
  assert.equal(a.channel.log.filter((l) => l.endsWith('👍')).length, 1);

  const c = await paired();
  c.hands.next = async () => '.\n🍕';
  await c.app.enqueue(say('send me a pizza emoji'));
  assert.deepEqual(c.texts(), ['🍕']);

  const d = await paired();
  d.hands.next = async () => '👍\n🤞';
  await d.app.enqueue(say('interview tomorrow'));
  assert.deepEqual(d.texts(), []);

  const b = await paired();
  b.hands.next = async () => 'all the best\n🤞';
  await b.app.enqueue(say('interview tomorrow'));
  assert.deepEqual(b.texts(), ['all the best 🤞']);
});

test('AL-11 (26 Dec): only the first try has the short limit for the model to start; when it runs out he is answered by the second', async () => {
  const { app, hands, texts } = await paired();
  const limits: (boolean | undefined)[] = [];
  hands.next = async (o) => {
    limits.push((o as { stall?: boolean }).stall);
    if (limits.length === 1) throw new Error('the model had not started 26000 ms after the message went in');
    return '👍\n120';
  };
  await app.enqueue(say('15% of 800'));
  assert.deepEqual(limits, [true, undefined]);
  assert.deepEqual(texts(), ['120']);
});

test('LEAD-ZW: a character nobody sees beside the dot or the emoji leaves it the reaction line, never a bubble (29 Dec, golden chat 52)', () => {
  for (const c of ['\u200B', '\u2060', '\uFEFF']) {
    assert.deepEqual(leadReaction(`${c}.\nset, 24,100`, true), leadReaction('.\nset, 24,100', true));
    assert.deepEqual(leadReaction(`👍${c}\nset, 24,100`, true), leadReaction('👍\nset, 24,100', true));
  }
  assert.equal(leadReaction('\u200B.\nset, 24,100', true)?.rest.trim(), 'set, 24,100');
});
