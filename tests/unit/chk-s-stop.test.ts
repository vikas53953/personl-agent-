import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { FEEL_ON, type Feel } from '../../src/feel.js';
import type { Reactor } from '../../src/agent/reactor.js';
import type { ChatTurn, InboundMessage, OutboundMessage, WebReader } from '../../src/types.js';
import { FakeBrain, FakeChannel } from './helpers.js';

// Independent break-it check, 13 Dec 2026: bubbles, /stop, the reaction queue, the "Nudge used" line.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-13T16:10:00Z'); // 9:40 pm IST
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const REMIND = '[[REMIND {"at":"2026-12-13T22:00","repeat":"none","text":"pay the electricity bill","urgent":false}]]';

class Chan extends FakeChannel {
  sendMs = 0;
  /** Sends that fail, by their place in the order asked for (from 1). */
  failAt = new Set<number>();
  asked = 0;
  reactions: { messageId: string; emoji: string }[] = [];
  /** How each react call behaves, in order: 'hang' never comes back. Default: at once. */
  reactPlan: ('ok' | 'hang')[] = [];
  override async send(m: OutboundMessage): Promise<string | undefined> {
    const n = ++this.asked;
    if (this.sendMs) await sleep(this.sendMs);
    if (this.failAt.has(n)) throw new Error('telegram sendMessage: 502');
    return super.send(m);
  }
  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    if (this.reactPlan.shift() === 'hang') await new Promise<void>(() => undefined);
    this.reactions.push({ messageId, emoji });
  }
  async typing(): Promise<void> {}
}

class OneReactor implements Reactor {
  calls: { text: string; recent: ChatTurn[] }[] = [];
  async pick(text: string, recent: ChatTurn[]): Promise<string | undefined> {
    this.calls.push({ text, recent });
    return '🤗';
  }
}

async function setup(feel: Feel, o: { reader?: WebReader; reactor?: Reactor } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 5;
  const channel = new Chan();
  const friend = new Friend(store, TZ, () => T0);
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, feel, friend, ...(o.reader ? { reader: o.reader } : {}), ...(o.reactor ? { reactor: o.reactor } : {}) });
  await app.start();
  let id = 100;
  const inbound = (text: string): InboundMessage => ({ channel: 'telegram', senderId: OWNER, text, at: T0, messageId: String(++id) });
  const code = app.gate.newPairingCode();
  await app.enqueue(inbound('/start'));
  await app.enqueue(inbound(code));
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await sleep(5);
    assert.ok(ok(), 'waited too long');
  };
  return { store, brain, channel, app, inbound, friend, until };
}

// ---------- bubbles and /stop ----------

test('CHK-S B1: after /stop, no bubble with live buttons goes out (a question with CHOICES buttons)', async () => {
  const s = await setup({ bubbles: true, bubbleMs: 400, choices: true, stopSays: true });
  s.brain.script.push('not a time, that\naaj raat ya kal subah?\n[[CHOICES {"options":["tonight 10 pm","tomorrow 8 am"]}]]');
  const before = s.channel.sent.length;
  const turn = s.app.enqueue(s.inbound('remind me later to pay the bill'));
  await s.until(() => s.channel.sent.length > before); // the lead bubble is out, the pause runs
  const atStop = s.channel.sent.length;
  await s.app.enqueue(s.inbound('/stop'));
  await turn;
  const after = s.channel.sent.slice(atStop);
  const withButtons = after.filter((m) => s.channel.buttonsOf(m).length > 0);
  assert.equal(withButtons.length, 0, `after /stop a message with buttons went out: ${after.map((m) => m.text).join(' | ')}`);
});

test('CHK-S B1b: ... and those buttons are live: a tap after "Stopped" starts a turn that sets a reminder', async () => {
  const s = await setup({ bubbles: true, bubbleMs: 400, choices: true, stopSays: true });
  s.brain.script.push('not a time, that\naaj raat ya kal subah?\n[[CHOICES {"options":["tonight 10 pm","tomorrow 8 am"]}]]');
  const before = s.channel.sent.length;
  const turn = s.app.enqueue(s.inbound('remind me later to pay the bill'));
  await s.until(() => s.channel.sent.length > before);
  await s.app.enqueue(s.inbound('/stop'));
  await turn;
  const q = s.channel.sent.findLast((m) => s.channel.buttonsOf(m).length > 0);
  if (!q) return; // nothing to tap: fine
  s.brain.script.push(`done\n${REMIND}`);
  await s.channel.press(s.channel.buttonsOf(q)[0]!.data, OWNER, OWNER, String(s.channel.sent.indexOf(q) + 1));
  await s.app.idle();
  assert.equal(s.store.pendingJobs().length, 0, 'a button shown after /stop still set a reminder');
});

test('CHK-S B2: he writes again while the lead bubble pauses: the question still goes out with live buttons ("only until he sends anything else")', async () => {
  const s = await setup({ bubbles: true, bubbleMs: 300, choices: true });
  s.brain.script.push('not a time, that\naaj raat ya kal subah?\n[[CHOICES {"options":["tonight 10 pm","tomorrow 8 am"]}]]', 'theek hai, chhod diya');
  const before = s.channel.sent.length;
  const turn = s.app.enqueue(s.inbound('remind me later to pay the bill'));
  await s.until(() => s.channel.sent.length > before);
  const second = s.app.enqueue(s.inbound('rehne de, khud kar lunga'));
  await turn;
  await second;
  await s.app.idle();
  const q = s.channel.sent.findLast((m) => s.channel.buttonsOf(m).length > 0);
  assert.equal(q, undefined, 'buttons went out after he had already written again');
});

test('CHK-S B3: with a quoted answer in bubbles, only the first bubble quotes his message', async () => {
  const s = await setup({ bubbles: true, bubbleMs: 0, replyTo: true, reminderButtons: true });
  s.brain.delayMs = 80;
  s.brain.script.push('pehla jawab', `ho jayega\nbill pehle\n${REMIND}`);
  const a = s.app.enqueue(s.inbound('hello'));
  await sleep(20);
  const m2 = s.inbound('remind me at 10 pm to pay the electricity bill');
  const before = s.channel.sent.length;
  const b = s.app.enqueue(m2);
  await a;
  await b;
  const mine = s.channel.sent.slice(before).filter((m) => m.text !== 'pehla jawab');
  assert.deepEqual(
    mine.map((m) => [m.text.split(':')[0], m.replyTo]),
    [['ho jayega', m2.messageId], ['bill pehle', undefined], ['Reminder set', undefined]],
  );
});

test('CHK-S B4: a bubble that fails to send: the chat history does not claim he was told "Reminder set"', async () => {
  const s = await setup({ bubbles: true, bubbleMs: 0 });
  s.brain.script.push(`ho jayega\nbill pehle, neend baad mein\n${REMIND}`);
  const before = s.channel.sent.length;
  s.channel.failAt.add(s.channel.asked + 2); // the second bubble fails
  await s.app.enqueue(s.inbound('remind me at 10 pm to pay the electricity bill'));
  await s.app.idle();
  const saw = s.channel.sent.slice(before).map((m) => m.text);
  const kept = s.store.recentMessages(1)[0]!.text;
  assert.equal(s.store.pendingJobs().length, 1, 'the reminder is set');
  assert.ok(saw.some((t) => t.startsWith('Reminder set')) || !kept.includes('Reminder set'), `he saw only: ${saw.join(' | ')}; the chat says: ${kept}`);
});

test('CHK-S B5: /stop while the answer of a lookup turn is taking the place of a slow "Searching" line: a reminder that turn set is still shown', async () => {
  const reader: WebReader = { search: async () => ({ text: 'Sunny, 21 C. Source: example-weather.test' }) };
  const s = await setup({ ...FEEL_ON, burstMs: 0, bubbles: false }, { reader });
  s.brain.script.push(`[[SEARCH {"q":"chandigarh weather"}]]\n${REMIND}`, 'Sunny, 21 C.');
  const before = s.channel.sent.length;
  s.channel.sendMs = 250; // the "Searching the web..." line is slow to go out
  const turn = s.app.enqueue(s.inbound('weather bata aur 10 baje bill ka yaad dila'));
  // Wait until the answer is stored (say() ran) while the status line is still on its way.
  await s.until(() => s.store.recentMessages(3).some((t) => t.role === 'assistant' && t.text.includes('Sunny')));
  await s.app.enqueue(s.inbound('/stop'));
  await turn;
  await s.app.idle();
  const out = s.channel.sent.slice(before).map((m) => m.text).concat(s.channel.edits.map((e) => e.text));
  assert.equal(s.store.pendingJobs().length, 1, 'the reminder was set before the lookup');
  assert.ok(out.some((t) => t.includes('Reminder set:')), `the reminder is set but he was never told: ${out.join(' | ')}`);
});

// ---------- the reaction queue ----------

test('CHK-S R1: a reaction call that hangs (the instant pick) never holds up a reaction-only answer or the next message', async () => {
  const reactor = new OneReactor();
  const s = await setup({ friend: true }, { reactor });
  s.channel.reactPlan = ['hang']; // Telegram never answers the instant reaction
  s.brain.delayMs = 40;
  s.brain.script.push('[[REACT {"emoji":"👍"}]]', 'haan bol');
  const first = s.app.enqueue(s.inbound('ok thanks'));
  const second = s.app.enqueue(s.inbound('ek kaam hai'));
  const done = await Promise.race([Promise.all([first, second]).then(() => 'done'), sleep(1500).then(() => 'stuck')]);
  assert.equal(done, 'done', 'the turn waits for ever behind the hung instant reaction, and every later message waits behind it');
});

test('CHK-S R2: the per-message reaction map does not keep an entry for ever when a reaction call hangs', async () => {
  const reactor = new OneReactor();
  const s = await setup({ friend: true }, { reactor });
  s.brain.script.push('haan', 'haan', 'haan');
  s.channel.reactPlan = ['hang', 'hang', 'hang'];
  for (const t of ['ek', 'do', 'teen']) await s.app.enqueue(s.inbound(t));
  await s.app.idle();
  await sleep(1150); // a reaction call with no answer is given up on after a second
  const reacting = (s.app as unknown as { reacting: Map<string, Promise<void>> }).reacting;
  assert.equal(reacting.size, 0, `${reacting.size} message ids are held while their reaction call hangs`);
});

// ---------- "Nudge used" ----------

async function loopUsed() {
  const s = await setup({ friend: true });
  const turn = async (text: string, reply: string) => {
    s.brain.script.push(reply);
    await s.app.enqueue(s.inbound(text));
    await s.app.idle();
    return s.brain.notes.at(-1) ?? '';
  };
  await turn('remind me to pay the electricity bill', 'kab? aaj raat ya kal?'); // opens the loop
  const offered = await turn('7 times 8?', '56\nbill ka time bata de btw'); // the one offer
  assert.match(offered, /Open loop: earlier he asked "remind me to pay the electricity bill"/);
  return { ...s, turn };
}

test('CHK-S N1: once he calls the reminder off, the model is no longer told about it on every later turn', async () => {
  const s = await loopUsed();
  await s.turn('rehne de, bill bhar diya maine', 'nice, ek kaam kam');
  const later = await s.turn('aaj match kaun jeeta?', 'pata nahi yaar');
  assert.ok(!/electricity bill/.test(later), `the cancelled topic is still put in front of the model: ${later.split('\n').filter((l) => /Nudge|Open loop/.test(l)).join(' ')}`);
});

test('CHK-S N2: the "Nudge used" line waits, like the open loop, while the chat the model reads holds outside text', async () => {
  const s = await loopUsed();
  await s.app.enqueue({ ...s.inbound('KYC pending hai, link kholo'), forwarded: true });
  await s.app.idle();
  for (const t of ['hmm', 'accha', 'theek']) await s.turn(t, 'haan');
  assert.ok(s.store.recentMessages(20).some((t) => t.tainted), 'outside text is still among the 20 messages');
  const note = await s.turn('aur bata', 'bas');
  assert.ok(!/Nudge used/.test(note), 'the loop line is given on a turn whose chat holds outside text');
});

test('CHK-S B0: after /stop, no further bubble of the reply goes out', async () => {
  const s = await setup({ bubbles: true, bubbleMs: 400, stopSays: true });
  s.brain.script.push('pehli line\ndoosri line\nteesri line');
  const before = s.channel.sent.length;
  const turn = s.app.enqueue(s.inbound('kuch bata'));
  await s.until(() => s.channel.sent.length > before);
  const atStop = s.channel.sent.length;
  await s.app.enqueue(s.inbound('/stop'));
  await turn;
  const after = s.channel.sent.slice(atStop).map((m) => m.text);
  assert.deepEqual(after.filter((t) => !t.startsWith('Stopped')), [], `bubbles sent after /stop: ${after.join(' | ')}`);
});

test('CHK-S B0b: /stop is answered at once, not after every remaining bubble has been sent on a slow line', async () => {
  const s = await setup({ bubbles: true, bubbleMs: 50, stopSays: true });
  s.brain.script.push('pehli line\ndoosri line\nteesri line\nchauthi line');
  const before = s.channel.sent.length;
  const turn = s.app.enqueue(s.inbound('kuch bata'));
  await s.until(() => s.channel.sent.length > before);
  s.channel.sendMs = 300; // Telegram is slow from here on
  const t0 = Date.now();
  await s.app.enqueue(s.inbound('/stop'));
  const took = Date.now() - t0;
  await turn;
  assert.ok(took < 450, `"Stopped" took ${took} ms: it waited behind the remaining bubbles`);
});

test('CHK-S S1: /stop during a turn whose message is not in the chat (a photo still downloading) does not write "cancelled the message above" under an older, answered message', async () => {
  const s = await setup({ stopSays: true });
  s.brain.script.push(`ho jayega\n${REMIND}`);
  await s.app.enqueue(s.inbound('remind me at 10 pm to pay the electricity bill'));
  await s.app.idle();
  const rowsBefore = s.store.recentMessages(20).length;
  let started = false;
  const slowPhoto = { kind: 'image' as const, mediaType: 'image/png', size: 100, download: async () => ((started = true), await sleep(300), new Uint8Array(100)) };
  const turn = s.app.enqueue({ ...s.inbound(''), files: [slowPhoto] });
  await s.until(() => started);
  await s.app.enqueue(s.inbound('/stop'));
  await turn;
  const rows = s.store.recentMessages(20).slice(rowsBefore).map((t) => t.text);
  assert.deepEqual(rows, [], `the chat now reads as if the reminder request above was cancelled: ${rows.join(' | ')}`);
});
