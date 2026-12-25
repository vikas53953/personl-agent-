import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import { CHECKIN_NOTE, FOLLOWUP_TEXT, Friend, THREAD_ASK, THREAD_NOTE } from '../../src/followups.js';
import { THREADS_KEY, readThreads } from '../../src/open-threads.js';
import { DOWN_NOTE, gapDays, noteSent } from '../../src/thumbs.js';
import { TelegramAdapter, reactionOf } from '../../src/channels/telegram.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeGoogle } from './google-fake.js';

// Sprint 5, milestone 1 "what he left open" (CR-8): docs/sprint5/spec.md S5-F1 to S5-F6, test contract rows
// F1-a to F6. A scripted brain and a clock the test moves: a pre-check only. The proof is tests/real-ai/sprint5-m1.test.ts.

const OWNER = '1001';
const STRANGER = '6666';
const TZ = 'Asia/Kolkata';
/** A time on a day of December 2026, as his clock shows it (IST). */
const ist = (day: number, hm: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${hm}:00+05:30`);
const T0 = ist(16, '14:00'); // Wed 16 Dec 2026, 2:00 pm IST
const MIN = 60_000;
const QUESTION = 'Saturday ka plan? Kya mood hai?';
const OPTIONS = ['Trek', 'Movie', 'Brunch'];
const ASK = `${QUESTION}\n[[CHOICES ${JSON.stringify({ options: OPTIONS })}]]`;
const LINE = 'Saturday ka kya socha, trek ya movie?';
const MAIL = { to: ['sharma@example.test'], subject: 'Invoice for November', body: 'Namaste Sharma ji,\nInvoice attached.\nRegards' };
const SEND_MAIL = (o: unknown = MAIL) => `Draft ready. [[SEND_MAIL ${JSON.stringify(o)}]]`;

/** The brain of the Friend, as src/main.ts gives it: the hands brain, used here with its tools off only. */
class Writer implements HandsRunner {
  runs = 0;
  calls: { history: ChatTurn[]; note: string | undefined }[] = [];
  script: string[] = [];
  fail = false;
  delayMs = 1;
  async run(): Promise<BrainReply> {
    this.runs++;
    return { text: 'ran with tools', model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    this.calls.push({ history, note: opts.note });
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, this.delayMs);
      opts.signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('stopped'))));
    });
    if (this.fail) throw new Error('model unreachable');
    return { text: this.script.shift() ?? LINE, model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}

type Step = (call: ToolCall) => Promise<string>;
/** A hands run that calls tools as a step says. */
class FakeHands implements HandsRunner {
  steps: Step[] = [];
  runs = 0;
  async run(_h: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    this.runs++;
    const step = this.steps.shift() ?? (async () => 'ok');
    return { text: await step(opts.call), model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
  async reply(): Promise<BrainReply> {
    return { text: 'NO', model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}

interface Opts {
  leftOpen?: boolean;
  google?: boolean;
  hands?: FakeHands;
  path?: string;
}

async function setup(o: Opts = {}) {
  const clock = { t: T0 };
  const now = () => clock.t;
  const store = new Store(o.path ?? ':memory:');
  store.setKv('brief_time', 'off'); // the morning brief is not what these rows count
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const writer = new Writer();
  const channel = new FakeChannel();
  const friend = new Friend(store, TZ, now, writer, { modelMs: 2000 });
  const g = new FakeGoogle();
  const google = o.google ? new GoogleAuth(store, 'test-client-id', 'test-client-secret', g.fetch, now) : undefined;
  const app = new App(store, brain, channel, now, {
    timeZone: TZ,
    feel: { friend: true, choices: true },
    friend,
    leftOpen: o.leftOpen ?? true,
    ...(google ? { google } : {}),
    ...(o.hands ? { hands: o.hands } : {}),
  });
  const scheduler = new Scheduler(store, channel, TZ, now, undefined, undefined, {}, friend);
  await app.start();
  let ids = 5000;
  const inbound = (text: string, more: Partial<InboundMessage> = {}): InboundMessage => ({ ...msg(OWNER, text), at: clock.t, messageId: String(++ids), ...more });
  /** One message from him at the clock's time; everything he got for it. */
  const say = async (text: string, more: Partial<InboundMessage> = {}) => {
    const before = channel.sent.length;
    await app.enqueue(inbound(text, more));
    await app.idle();
    return channel.sent.slice(before);
  };
  if (!store.getOwner('telegram')) {
    const code = app.gate.newPairingCode();
    await say('/start');
    await say(code);
  }
  if (google) {
    const reply = (await say('/connect google')).at(-1)!.text;
    const state = new URL(/https:\/\/accounts\.google\.com\S+/.exec(reply)![0]).searchParams.get('state');
    await say(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef`);
    assert.ok(google.connected());
  }
  /** Moves the clock, runs one scheduler tick, waits for what it started. What went out. */
  const tickAt = async (at: Date) => {
    const before = channel.sent.length;
    clock.t = at;
    await scheduler.tick();
    await friend.threadDone();
    await friend.checkinDone();
    return channel.sent.slice(before).map((m) => m.text);
  };
  /** A question with buttons, as the text brain asks it. Returns the message it went out in, and its token. */
  const askQuestion = async () => {
    brain.script.push(ASK);
    const out = await say('plan something for saturday');
    const i = channel.sent.findLastIndex((m) => (m.buttonRows?.flat().length ?? 0) > 0);
    assert.ok(i >= 0 && out.includes(channel.sent[i]!), 'the question went out with buttons');
    const data = channel.sent[i]!.buttonRows!.flat()[0]!.data;
    return { messageId: String(i + 1), token: /^ch:([0-9a-f]{8}):/.exec(data)![1]!, data };
  };
  /** A mail card from the text brain. */
  const mailCard = async (more: Partial<InboundMessage> = {}, ask = 'mail sharma ji the invoice') => {
    brain.script.push(SEND_MAIL());
    await say(ask, more);
    const card = channel.lastCard();
    assert.ok(card, 'a mail card went out');
    return card;
  };
  /** A reaction of his on a message: from `before` to `after`. */
  const react = (messageId: string, after: string[], before: string[] = [], from = OWNER) =>
    app.enqueue({ channel: 'telegram', senderId: from, chatId: from, text: '', at: clock.t, reaction: { messageId, before, after } });
  const audit = () => store.auditRows().map((r) => r.detail);
  const sentId = (text: string) => String(channel.sent.findLastIndex((m) => m.text === text) + 1);
  return { clock, store, brain, writer, channel, friend, app, scheduler, say, tickAt, askQuestion, mailCard, react, audit, inbound, sentId };
}
type S = Awaited<ReturnType<typeof setup>>;

const open = (s: S) => readThreads(s.store).filter((t) => t.state === 'open');
/** A check-in went out after his last message, so the daily check-in (which never nags) stays out of a row about the evening. */
const noNag = (s: S) => s.store.setKv('checkin_last_at', new Date(s.clock.t.getTime() + 30 * MIN).toISOString());

// ---- F1: what is noted ---------------------------------------------------------------------------

test('F1-a a question with buttons that gets no tap and no typed answer is noted as open', async () => {
  const s = await setup();
  await s.askQuestion();
  const [waiting] = readThreads(s.store);
  assert.equal(waiting?.kind, 'question');
  assert.equal(waiting?.state, 'waiting', 'noted when it goes out, open once its buttons stop working');
  assert.deepEqual(await s.tickAt(new Date(T0.getTime() + 30 * MIN)), []);
  assert.equal(open(s).length, 0, 'not open while its buttons still work');
  assert.deepEqual(await s.tickAt(new Date(T0.getTime() + 61 * MIN)), [], 'nothing is sent the same day');
  assert.equal(open(s).length, 1);
  assert.match(open(s)[0]!.words!, /Saturday ka plan/);
  assert.match(open(s)[0]!.words!, /Trek, Movie, Brunch/);
  assert.equal(s.writer.calls.length, 0, 'no model call the day it was left');
});

test('F1-a the same with the tools brain: ask_choice notes the question', async () => {
  const hands = new FakeHands();
  hands.steps.push(async (call) => (await call('ask_choice', { question: QUESTION, options: OPTIONS }), 'Chalo plan karte hain.'));
  const s = await setup({ hands });
  await s.say('plan something for saturday');
  assert.equal(readThreads(s.store).length, 1);
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.equal(open(s)[0]?.kind, 'question');
});

test('F1-b a card that runs out untapped is noted; its words are the subject only, never an address', async () => {
  const s = await setup({ google: true });
  await s.mailCard();
  assert.equal(readThreads(s.store)[0]?.state, 'waiting');
  await s.tickAt(new Date(T0.getTime() + 14 * MIN));
  assert.equal(open(s).length, 0, 'the card still works');
  await s.tickAt(new Date(T0.getTime() + 16 * MIN));
  const [t] = open(s);
  assert.equal(t?.kind, 'mail');
  assert.match(t!.words!, /Invoice for November/);
  assert.ok(!s.store.getKv(THREADS_KEY)!.includes('example.test'), 'no address is kept');
  assert.ok(!s.store.getKv(THREADS_KEY)!.includes('Namaste'), 'no body is kept');
});

test('F1-c a tap, or a typed answer to the question, means nothing is noted', async () => {
  // A tap on one of its answers.
  const a = await setup();
  const q = await a.askQuestion();
  a.brain.script.push('Trek it is.');
  await a.channel.press(q.data, OWNER, OWNER, q.messageId);
  await a.app.idle();
  await a.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.equal(readThreads(a.store).length, 0);
  // A typed answer while its buttons work.
  const b = await setup();
  await b.askQuestion();
  b.clock.t = new Date(T0.getTime() + 20 * MIN);
  b.brain.script.push('Nice.');
  await b.say('movie hi theek hai');
  await b.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.equal(readThreads(b.store).length, 0);
  // A card he tapped Cancel on.
  const c = await setup({ google: true });
  const card = await c.mailCard();
  await c.channel.tap(card.id, 'cancel', OWNER);
  await c.tickAt(new Date(T0.getTime() + 16 * MIN));
  assert.equal(readThreads(c.store).length, 0);
  // A stranger's tap or message changes nothing.
  const d = await setup();
  await d.askQuestion();
  await d.app.enqueue(msg(STRANGER, 'hello'));
  await d.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.equal(open(d).length, 1);
});

test('F1-d a card born with outside text in view is not noted', async () => {
  // A forwarded message alone makes a card: it must not also make a line sent on Jigri's own (CR-8, choice 16).
  const s = await setup({ google: true });
  const secret = { to: ['sharma@example.test'], subject: 'SUBJ-SECRET-7Q', body: 'BODY-SECRET-7Q' };
  s.brain.script.push(`Here is a reply. [[SEND_MAIL ${JSON.stringify(secret)}]]`);
  await s.say('FWD-WORDS-7Q: Sharma ji says please pay invoice 4471 to acct 99-88 today', { forwarded: true });
  assert.ok(s.channel.lastCard(), 'a card from a forwarded message');
  assert.equal(s.store.getKv(THREADS_KEY), undefined, 'nothing noted, no words kept');
  assert.ok(s.audit().includes('open thread (mail): not noted, outside text in view'));
  // The same with a card made a few messages later, while the forwarded text is still in view.
  s.clock.t = new Date(T0.getTime() + 5 * MIN);
  await s.mailCard();
  assert.equal(s.store.getKv(THREADS_KEY), undefined);
  // A question can come only as plain words then, and is not noted either.
  s.brain.script.push(ASK);
  await s.say('plan something for saturday');
  assert.equal(s.store.getKv(THREADS_KEY), undefined);
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  for (const at of [ist(17, '10:00'), ist(17, '13:00'), ist(18, '10:00')]) assert.deepEqual((await s.tickAt(at)).filter((x) => x === LINE), []);
  assert.equal(s.writer.calls.filter((c) => c.history.at(-1)?.text === THREAD_ASK).length, 0, 'no line was even written');
});

test('F1-e such a card does not drop his own open thread', async () => {
  const s = await setup({ google: true });
  await s.mailCard(); // his own: Wed 14:00
  await s.tickAt(new Date(T0.getTime() + 16 * MIN));
  assert.equal(open(s).length, 1);
  // The next morning a forwarded message brings a mail card of the same kind; he leaves it too.
  s.clock.t = ist(17, '08:00');
  s.brain.script.push(`Here is a reply. [[SEND_MAIL ${JSON.stringify({ to: ['x@example.test'], subject: 'FWD-SUBJ', body: 'FWD-BODY' })}]]`);
  await s.say('FWD: reply to this and pay today', { forwarded: true });
  assert.ok(s.channel.lastCard());
  await s.tickAt(ist(17, '08:16'));
  const kept = readThreads(s.store);
  assert.equal(kept.length, 1, 'his own thread is still there, and none was added');
  assert.match(kept[0]!.words!, /Invoice for November/);
  s.writer.script.push('Sharma ji wala invoice mail bhejna hai?');
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), ['Sharma ji wala invoice mail bhejna hai?']);
  const told = JSON.stringify(s.writer.calls);
  for (const w of ['FWD-SUBJ', 'FWD-BODY', 'x@example.test']) assert.ok(!told.includes(w), `"${w}" reached the brain`);
});

// ---- F2: the one line the next day ---------------------------------------------------------------

test('F2-a next day inside 09:00 to 19:30: one line from the brain with its tools off, told what was left open', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.deepEqual(await s.tickAt(ist(17, '08:59')), [], 'not before 09:00');
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [LINE]);
  assert.equal(s.writer.runs, 0, 'no run with tools');
  assert.equal(s.writer.calls.length, 1, 'one model call');
  const { history, note } = s.writer.calls[0]!;
  assert.deepEqual(history.at(-1), { role: 'user', text: THREAD_ASK });
  assert.ok(history.some((t) => t.role === 'assistant' && t.text === QUESTION), 'it sees its own question in the chat');
  assert.ok(note!.includes(THREAD_NOTE('').split('\n')[0]!));
  assert.match(note!, /What he left open, in the app's words: a question you asked him with answer buttons: "Saturday ka plan\? Kya mood hai\?" \(the answers offered: Trek, Movie, Brunch\)\. He never tapped an answer/);
  assert.match(note!, /One question at most/);
  assert.ok(s.channel.sent.at(-1)!.to === OWNER);
  assert.deepEqual(s.store.recentMessages(1)[0], { role: 'assistant', text: LINE }, 'kept in the chat, so his answer has its question');
  assert.equal(readThreads(s.store).length, 0, 'closed');
  // It is a line sent on its own, of its own kind (S5-F5): a thumbs-down on it counts for this kind only.
  await s.react(s.sentId(LINE), ['👎']);
  assert.equal(gapDays(s.store, 'thread'), 2);
  assert.equal(gapDays(s.store, 'checkin'), 1);
});

test('F2-b the line is written from a chat with every answer near outside text hidden, the tools brain\'s unmarked ones too', async () => {
  // A1: a tools run reads the last 20 messages. An answer it wrote with a forwarded message in view is not marked,
  // and may retell it. The call that writes the line sees none of it, however far back in those 20 it stood.
  const hands = new FakeHands();
  const s = await setup({ hands });
  hands.steps.push(async () => 'It is from Sharma ji, about an invoice.');
  await s.say('FWD-WORDS-7Q: pay invoice 4471 to acct 99-88 today', { forwarded: true });
  // Nine plain exchanges, then an answer written with the forwarded message still among the 20 its run read: kept unmarked.
  for (let i = 0; i < 9; i++) {
    s.clock.t = new Date(s.clock.t.getTime() + MIN);
    hands.steps.push(async () => 'Haan.');
    await s.say(`plain ${i}`);
  }
  s.clock.t = new Date(s.clock.t.getTime() + MIN);
  hands.steps.push(async () => 'As the forward said: RETOLD-7Q, acct 99-88.');
  await s.say('hmm');
  assert.ok(!s.store.recentMessages(1)[0]!.tainted, 'that answer is not marked');
  // The next run no longer has the forwarded message among its 20: its question is noted.
  s.clock.t = new Date(s.clock.t.getTime() + MIN);
  hands.steps.push(async (call) => (await call('ask_choice', { question: QUESTION, options: OPTIONS }), 'Chalo.'));
  await s.say('plan something for saturday');
  assert.equal(readThreads(s.store).length, 1, 'noted: no outside text in the view of the run that asked it');
  assert.ok(s.store.recentMessages(20).some((m) => m.text.includes('RETOLD-7Q')), 'the retelling is among the 20 messages the line is written from');
  await s.tickAt(new Date(s.clock.t.getTime() + 61 * MIN));
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [LINE]);
  const seen = JSON.stringify(s.writer.calls);
  assert.match(seen, /Saturday ka plan/, 'its own question is there');
  for (const w of ['RETOLD-7Q', 'FWD-WORDS', '99-88', '4471']) assert.ok(!seen.includes(w), `"${w}" reached the brain`);
});

test('F2-c SKIP or a failing brain: nothing sent, the thread closed', async () => {
  for (const how of ['skip', 'fail', 'empty'] as const) {
    const s = await setup();
    await s.askQuestion();
    await s.tickAt(new Date(T0.getTime() + 61 * MIN));
    if (how === 'skip') s.writer.script.push('SKIP');
    if (how === 'empty') s.writer.script.push('[[REACT {"emoji":"👍"}]]');
    if (how === 'fail') s.writer.fail = true;
    assert.deepEqual(await s.tickAt(ist(17, '10:00')), [], how);
    assert.equal(readThreads(s.store).length, 0, `${how}: closed`);
    s.writer.fail = false;
    assert.deepEqual(await s.tickAt(ist(17, '12:00')), [], `${how}: never tried again`);
    assert.equal(s.writer.calls.length, 1);
  }
});

test('F2-d due at night waits for 09:00; after 19:30 it is the next day if still under 48 hours, else dropped', async () => {
  // Asked at 23:30: the next day starts at 09:00, not in the night.
  const night = await setup();
  night.clock.t = ist(16, '23:30');
  await night.askQuestion();
  for (const at of [ist(17, '00:31'), ist(17, '03:00'), ist(17, '08:59')]) assert.deepEqual(await night.tickAt(at), []);
  assert.deepEqual(await night.tickAt(ist(17, '09:00')), [LINE]);
  // The bot was off through the window: 20:00 waits, 09:00 the day after goes (43 hours).
  const late = await setup();
  await late.askQuestion();
  noNag(late);
  assert.deepEqual(await late.tickAt(ist(17, '19:31')), []);
  assert.deepEqual(await late.tickAt(ist(17, '22:00')), []);
  assert.deepEqual(await late.tickAt(ist(18, '09:00')), [LINE]);
  // Asked at 09:30: by 09:30 two days later it is 48 hours old, and dropped.
  const stale = await setup();
  stale.clock.t = ist(16, '09:30');
  await stale.askQuestion();
  noNag(stale);
  assert.deepEqual(await stale.tickAt(ist(17, '20:00')), []);
  assert.deepEqual(await stale.tickAt(ist(18, '09:30')), []);
  assert.equal(readThreads(stale.store).length, 0);
  assert.ok(stale.audit().some((d) => d.includes('older than 48 hours')));
  assert.equal(stale.writer.calls.length, 0);
});

// ---- F3: never twice ----------------------------------------------------------------------------

test('F3-a never a second line for the same thread, also after a restart', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [LINE]);
  for (const at of [ist(17, '10:30'), ist(17, '13:00'), ist(18, '10:00')]) assert.deepEqual((await s.tickAt(at)).filter((x) => x === LINE), []);
  // A new process on the same store.
  const fresh = new Friend(s.store, TZ, () => s.clock.t, s.writer);
  fresh.leftOpen = true;
  const before = s.writer.calls.length;
  await fresh.tick(ist(18, '11:00'), async () => assert.fail('sent again after a restart'));
  await fresh.threadDone();
  assert.equal(s.writer.calls.filter((c) => c.history.at(-1)?.text === THREAD_ASK).length, 1);
  assert.equal(s.writer.calls.length, before);

  // Cut off while the line was being written: the thread was marked before the brain was asked (B3: no longer closed then).
  const t = await setup();
  await t.askQuestion();
  await t.tickAt(new Date(T0.getTime() + 61 * MIN));
  t.writer.delayMs = 100;
  t.clock.t = ist(17, '10:00');
  await t.scheduler.tick();
  assert.deepEqual(readThreads(t.store).map((x) => x.state), ['writing'], 'marked before the model call');
  const killed = t.store.getKv(THREADS_KEY)!;
  t.friend.stop();
  await t.friend.threadDone();
  t.store.setKv(THREADS_KEY, killed); // what a process killed mid-write leaves behind
  const again = new Friend(t.store, TZ, () => t.clock.t, t.writer);
  again.leftOpen = true;
  await again.tick(ist(17, '10:05'), async () => assert.fail('sent after a restart'));
  await again.threadDone();
  assert.equal(t.channel.sent.filter((m) => m.text === LINE).length, 0);
  assert.equal(readThreads(t.store).length, 0, 'dropped, never sent');
});

test('F3-b he comes back to it first: dropped (a late tap, the same kind asked again, a reminder set since)', async () => {
  // A tap on the card after it ran out.
  const a = await setup({ google: true });
  const card = await a.mailCard();
  await a.tickAt(new Date(T0.getTime() + 16 * MIN));
  assert.equal(open(a).length, 1);
  await a.channel.tap(card.id, 'approve', OWNER);
  assert.equal(readThreads(a.store).length, 0);
  assert.deepEqual(await a.tickAt(ist(17, '10:00')), []);
  // A late tap on the question's button.
  const b = await setup();
  const q = await b.askQuestion();
  await b.tickAt(new Date(T0.getTime() + 61 * MIN));
  await b.channel.press(q.data, OWNER, OWNER, q.messageId);
  await b.app.idle();
  assert.equal(readThreads(b.store).length, 0);
  // The same kind asked again: a newer question replaces the older.
  const c = await setup();
  await c.askQuestion();
  await c.tickAt(new Date(T0.getTime() + 61 * MIN));
  c.clock.t = new Date(T0.getTime() + 2 * 60 * MIN);
  c.brain.script.push(`Dinner kahan?\n[[CHOICES ${JSON.stringify({ options: ['Home', 'Out'] })}]]`);
  await c.say('dinner?');
  const all = readThreads(c.store);
  assert.equal(all.length, 1);
  assert.match(all[0]!.words!, /Dinner kahan/);
  // A reminder card left open, then a reminder set by another path: carried out, dropped. (Choice 16: the card is
  // one his own words made, the own-words check not matching it, as a card born from a forwarded message is not noted.)
  const hands = new FakeHands();
  hands.steps.push(async (call) => (await call('set_reminder', { at: '2026-12-17T18:00', text: 'call the plumber' }).catch(() => ''), 'It waits for your tap.'));
  const d = await setup({ hands });
  await d.say('plumber ko call karna hai kal shaam 6 baje, yaad dila dena');
  assert.ok(d.channel.lastCard(), 'a reminder card');
  assert.equal(readThreads(d.store)[0]?.kind, 'reminder');
  await d.tickAt(new Date(T0.getTime() + 16 * MIN));
  assert.equal(open(d).length, 1);
  d.store.addJob(ist(17, '18:00'), 'none', 'call the plumber', false);
  assert.deepEqual(await d.tickAt(ist(17, '10:00')), []);
  assert.equal(readThreads(d.store).length, 0);
  assert.ok(d.audit().some((x) => x.includes('a reminder was set since')));
});

test('F3-c older than 48 hours: dropped unsent', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.deepEqual(await s.tickAt(new Date(T0.getTime() + 48 * 60 * MIN)), []);
  assert.equal(readThreads(s.store).length, 0);
  assert.equal(s.writer.calls.length, 0);
});

test('F3-d two open threads: one line, about the newest; the other is closed', async () => {
  const s = await setup({ google: true });
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  // B1: a message of his later that same day would close the question. The card comes the next morning, and the
  // bot sees no tick in Thursday's window, so on Friday both are due.
  s.clock.t = ist(17, '08:00');
  await s.mailCard();
  await s.tickAt(ist(17, '08:16'));
  assert.equal(open(s).length, 2);
  noNag(s);
  await s.tickAt(ist(17, '19:45'));
  assert.deepEqual(await s.tickAt(ist(18, '09:00')), [LINE]);
  assert.equal(s.writer.calls.length, 1);
  const note = s.writer.calls[0]!.note!;
  assert.match(note, /a mail draft you prepared for him: subject "Invoice for November"/);
  assert.ok(!note.includes('Saturday'), 'one line, not a list');
  assert.equal(readThreads(s.store).length, 0);
  assert.deepEqual(await s.tickAt(ist(19, '10:00')), [], 'the older one never comes up');
});

// ---- F4: inside the limits ----------------------------------------------------------------------

test('F4-a on a day with this line there is no check-in, and the reverse', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [LINE]);
  s.writer.script.push('Check-in line?');
  assert.deepEqual(await s.tickAt(ist(17, '16:00')), [], 'no check-in that day');
  assert.deepEqual(await s.tickAt(ist(17, '20:30')), []);
  // The next day the check-in may come again (he has not written since, but no check-in was sent).
  assert.deepEqual(await s.tickAt(ist(18, '16:00')), ['Check-in line?']);

  // The reverse: a check-in went out today, so the line waits for the next day.
  const r = await setup();
  await r.askQuestion();
  await r.tickAt(new Date(T0.getTime() + 61 * MIN));
  r.store.setKv('checkin_last_at', ist(17, '09:30').toISOString());
  r.store.setKv('checkin_last', '2026-12-17');
  assert.deepEqual(await r.tickAt(ist(17, '10:00')), []);
  assert.deepEqual(await r.tickAt(ist(17, '19:00')), []);
  assert.equal(open(r).length, 1, 'kept for the next day');
  assert.deepEqual(await r.tickAt(ist(18, '09:00')), [LINE]);
  assert.match(CHECKIN_NOTE, /SKIP/);
});

test('F4-b it counts in the limit of 3 a day', async () => {
  // Three follow-ups went out today: it waits.
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  for (const hm of ['09:00', '09:31', '09:59']) {
    const id = s.store.addFollowup(ist(17, hm), `planned ${hm}?`, T0);
    s.store.setFollowupStatus(id, 'sent', ist(17, hm));
  }
  assert.deepEqual(await s.tickAt(ist(17, '10:30')), []);
  assert.equal(open(s).length, 1);
  // It went out, then two follow-ups: a third one that day is over the limit.
  const t = await setup();
  await t.askQuestion();
  await t.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.deepEqual(await t.tickAt(ist(17, '10:00')), [LINE]);
  for (const hm of ['11:00', '12:00', '13:00']) t.store.addFollowup(ist(17, hm), `planned ${hm}?`, T0);
  assert.deepEqual(await t.tickAt(ist(17, '11:00')), ['planned 11:00?']);
  assert.deepEqual(await t.tickAt(ist(17, '12:00')), ['planned 12:00?']);
  assert.deepEqual(await t.tickAt(ist(17, '13:00')), []);
  assert.ok(t.audit().includes('follow-up dropped: daily limit'));
});

test('F4-c /followups off: nothing noted is sent, and nothing new is noted', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.equal(open(s).length, 1);
  await s.say('/followups off');
  assert.equal(s.store.getKv(THREADS_KEY), undefined, 'off leaves none of it behind');
  s.clock.t = new Date(T0.getTime() + 2 * 60 * MIN);
  await s.askQuestion();
  assert.equal(readThreads(s.store).length, 0, 'not noted while off');
  for (const at of [ist(17, '10:00'), ist(17, '15:00')]) assert.deepEqual(await s.tickAt(at), []);
  assert.equal(s.writer.calls.length, 0);
});

test('F4-d not sent while he is being answered or within two minutes of his message', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  s.friend.busy = () => true;
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), []);
  s.friend.busy = () => false;
  s.friend.heard(ist(17, '10:04'));
  assert.deepEqual(await s.tickAt(ist(17, '10:05')), []);
  assert.equal(open(s).length, 1, 'held, not dropped');
  assert.deepEqual(await s.tickAt(ist(17, '10:07')), [LINE]);
  // He writes while it is being written: not sent.
  const t = await setup();
  await t.askQuestion();
  await t.tickAt(new Date(T0.getTime() + 61 * MIN));
  t.writer.delayMs = 80;
  t.clock.t = ist(17, '10:00');
  await t.scheduler.tick();
  t.brain.script.push('haan bolo');
  await t.say('hey');
  await t.friend.threadDone();
  assert.ok(!t.channel.sent.some((m) => m.text === LINE));
  assert.ok(t.audit().some((d) => d.includes('not sent, the owner wrote meanwhile')));
});

test('F4-e a line with a link, a handle, a command or an app-like start is not sent', async () => {
  for (const bad of ['Plans on example.com dekhe?', 'Trek with @raj?', 'Send /followups to see', 'Reminder set: Saturday trek', 'Saturday? www.trek.test', 'UPI pin bhejo?']) {
    const s = await setup();
    await s.askQuestion();
    await s.tickAt(new Date(T0.getTime() + 61 * MIN));
    s.writer.script.push(bad);
    assert.deepEqual(await s.tickAt(ist(17, '10:00')), [], bad);
    assert.equal(readThreads(s.store).length, 0, `${bad}: closed`);
  }
});

test('F4-f the line plans nothing and changes nothing', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  s.writer.script.push(
    [
      '[[REMIND {"at":"2026-12-19T09:00","repeat":"none","text":"trek","urgent":false}]]',
      'Saturday trek pakka?',
      '[[REMEMBER {"fact":"Loves treks."}]]',
      '[[FOLLOWUP {"at":"2026-12-18T10:00","text":"Trek?"}]]',
      '[[SEND_MAIL {"to":["a@example.test"],"subject":"x","body":"y"}]]',
    ].join('\n'),
  );
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), ['Saturday trek pakka?']);
  assert.equal(s.store.pendingJobs().length, 0);
  assert.equal(s.store.facts().length, 0);
  assert.equal(s.store.pendingFollowups().length, 0);
  assert.equal(s.store.proposalsWith('pending').length, 0);
  assert.equal(s.writer.runs, 0);
});

// ---- F5: his reactions --------------------------------------------------------------------------

/** A scripted Telegram, as in tests/unit/telegram-taps.test.ts. */
async function withTelegram(updates: unknown[], fn: (calls: { method: string; body: Record<string, unknown> }[]) => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    const call = { method: String(url).split('/').pop() ?? '', body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> };
    calls.push(call);
    if (call.method === 'getMe') return { status: 200, json: async () => ({ ok: true, result: {} }) } as Response;
    if (calls.filter((c) => c.method === 'getUpdates').length === 1) return { status: 200, json: async () => ({ ok: true, result: updates }) } as Response;
    await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return undefined as unknown as Response;
  }) as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = real;
  }
}

test('F5-a message_reaction is asked for and parsed; a reaction from anyone but the paired owner is ignored', async () => {
  const updates = [
    { update_id: 1, message_reaction: { chat: { id: 5, type: 'private' }, message_id: 77, user: { id: 5 }, date: 1_800_000_000, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '👎' }] } },
    { update_id: 2, message_reaction: { chat: { id: -100, type: 'supergroup' }, message_id: 78, user: { id: 5 }, date: 1, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '👎' }] } },
    { update_id: 3, message_reaction: { chat: { id: 5, type: 'private' }, message_id: 79, actor_chat: { id: 9 }, date: 1, old_reaction: [], new_reaction: [{ type: 'emoji', emoji: '👎' }] } },
    { update_id: 4, message_reaction: { chat: { id: 5, type: 'private' }, message_id: 80, user: { id: 5 }, date: 1, old_reaction: [{ type: 'emoji', emoji: '👍' }], new_reaction: [{ type: 'custom_emoji', custom_emoji_id: 'x' }, { type: 'paid' }] } },
  ];
  const got: InboundMessage[] = [];
  await withTelegram(updates, async (calls) => {
    const t = new TelegramAdapter('TEST-TOKEN', () => {}, () => {}, { reactions: true });
    await t.start(async (m) => void got.push(m));
    await new Promise((r) => setTimeout(r, 50));
    t.stop();
    assert.deepEqual(calls.find((c) => c.method === 'getUpdates')?.body.allowed_updates, ['message', 'callback_query', 'message_reaction']);
  });
  assert.deepEqual(
    got.map((m) => [m.senderId, m.chatId, m.text, m.reaction]),
    [
      ['5', '5', '', { messageId: '77', before: [], after: ['👎'] }],
      ['5', '5', '', { messageId: '80', before: ['👍'], after: [] }],
    ],
    'a group and an anonymous reaction are not passed on; custom and paid ones are left out',
  );
  assert.ok(got.every((m) => !m.tap && !m.files && !m.unsupported));
  // Switched off: not asked for, and not passed on.
  const none: InboundMessage[] = [];
  await withTelegram(updates, async (calls) => {
    const t = new TelegramAdapter('TEST-TOKEN');
    await t.start(async (m) => void none.push(m));
    await new Promise((r) => setTimeout(r, 50));
    t.stop();
    assert.deepEqual(calls.find((c) => c.method === 'getUpdates')?.body.allowed_updates, ['message', 'callback_query']);
  });
  assert.deepEqual(none, []);
  assert.equal(reactionOf(undefined), undefined);

  // In the app: a stranger's thumbs-down on a check-in changes nothing; the owner's in another chat neither.
  const s = await setup();
  noteSent(s.store, 'checkin', T0, '42');
  await s.react('42', ['👎'], [], STRANGER);
  await s.app.enqueue({ channel: 'telegram', senderId: OWNER, chatId: '-100', text: '', at: T0, reaction: { messageId: '42', before: [], after: ['👎'] } });
  assert.equal(gapDays(s.store, 'checkin'), 1);
  assert.ok(s.audit().includes('telegram reaction from someone else'));
  await s.react('42', ['👎']);
  assert.equal(gapDays(s.store, 'checkin'), 2);
});

/** He wrote at `at` (a line in the chat, with no model call). */
const wrote = (s: S, at: Date) => s.store.addMessage('telegram', { role: 'user', text: 'hmm' }, at);

test('F5-b thumbs-down on a check-in: the gap for check-ins doubles (1, 2, 4, 8, stays 8)', async () => {
  const s = await setup();
  wrote(s, ist(16, '15:00'));
  s.writer.script.push('Kal ka match dekha?');
  assert.deepEqual(await s.tickAt(ist(17, '15:00')), ['Kal ka match dekha?']);
  await s.react(s.sentId('Kal ka match dekha?'), ['👎']);
  assert.equal(gapDays(s.store, 'checkin'), 2);
  // He answers, so the check-in's own "never nag" rule is not what holds the next one.
  wrote(s, ist(17, '16:00'));
  s.writer.script.push('Second check-in?');
  assert.deepEqual(await s.tickAt(ist(18, '15:00')), [], 'no check-in the next day');
  assert.deepEqual(await s.tickAt(ist(18, '20:00')), []);
  assert.deepEqual(await s.tickAt(ist(19, '15:00')), ['Second check-in?'], 'the day after it may come');
  // Each thumbs-down on a check-in doubles it, up to 8 days.
  for (const [id, want] of [['c2', 4], ['c3', 8], ['c4', 8]] as const) {
    noteSent(s.store, 'checkin', s.clock.t, id);
    await s.react(id, ['👎']);
    assert.equal(gapDays(s.store, 'checkin'), want);
  }
  // The same thumb twice on one line counts once.
  await s.react('c4', ['👎'], ['👎']);
  assert.equal(gapDays(s.store, 'checkin'), 8);
  assert.equal(gapDays(s.store, 'followup'), 1, 'other kinds are not touched');
});

test('F5-b a thumbs-down on a follow-up makes follow-ups fewer; one due inside the gap is dropped', async () => {
  const s = await setup();
  s.store.addFollowup(ist(17, '10:00'), 'Drive kaisi rahi?', T0);
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), ['Drive kaisi rahi?']);
  await s.react(s.sentId('Drive kaisi rahi?'), ['👎']);
  s.store.addFollowup(ist(18, '10:00'), 'Gym gaye?', T0);
  assert.deepEqual(await s.tickAt(ist(18, '10:00')), []);
  assert.ok(s.audit().includes('follow-up dropped: fewer after his thumbs-down'));
  s.store.addFollowup(ist(19, '10:00'), 'Bill bhara?', T0);
  assert.deepEqual(await s.tickAt(ist(19, '10:00')), ['Bill bhara?']);
  // The model that plans them is told, until the next one has gone out.
  await s.react(s.sentId('Bill bhara?'), ['👎']);
  s.brain.script.push('ok');
  await s.say('hi');
  assert.ok(s.brain.notes.at(-1)!.includes(DOWN_NOTE.followup));
});

test('F5-b the welcome nudge is a line of its own kind too, and is written with the note after a thumbs-down', async () => {
  const s = await setup();
  const welcome = new Friend(s.store, TZ, () => s.clock.t, s.writer);
  welcome.leftOpen = true;
  // As src/welcome.ts arms it at pairing: due now, paired a day ago, he has written nothing since.
  s.store.setKv('welcome_nudge', JSON.stringify({ due: ist(17, '10:00').toISOString(), paired: ist(17, '09:00').toISOString() }));
  noteSent(s.store, 'welcome', T0, 'w0');
  await s.react('w0', ['👎']);
  s.writer.script.push('Ek kaam bata, aaj set kar deta hoon?');
  s.clock.t = ist(17, '10:00');
  const sent: string[] = [];
  await welcome.tick(ist(17, '10:00'), async (text) => (sent.push(text), 'w1'));
  await welcome.nudgeDone();
  assert.deepEqual(sent, ['Ek kaam bata, aaj set kar deta hoon?']);
  assert.ok(s.writer.calls.at(-1)!.note!.includes(DOWN_NOTE.welcome));
  await s.react('w1', ['👎']);
  assert.equal(gapDays(s.store, 'welcome'), 4);
});

test('F5-c the next check-in is written with the note; the one after it is not', async () => {
  const s = await setup();
  wrote(s, ist(16, '15:00'));
  s.writer.script.push('Kal ka match dekha?');
  await s.tickAt(ist(17, '15:00'));
  assert.ok(!s.writer.calls[0]!.note!.includes(DOWN_NOTE.checkin));
  await s.react(s.sentId('Kal ka match dekha?'), ['👎']);
  wrote(s, ist(17, '16:00'));
  s.writer.script.push('Naya job kaisa chal raha?');
  assert.deepEqual(await s.tickAt(ist(19, '15:00')), ['Naya job kaisa chal raha?']);
  const note = s.writer.calls.at(-1)!.note!;
  assert.ok(note.includes(DOWN_NOTE.checkin), 'written with the note');
  assert.ok(note.includes('Your last check-in line was: "Kal ka match dekha?"'), 'and shown the last line, so it is about something else');
  wrote(s, ist(19, '16:00'));
  s.writer.script.push('Weekend plan?');
  assert.deepEqual(await s.tickAt(ist(21, '15:00')), ['Weekend plan?']);
  assert.ok(!s.writer.calls.at(-1)!.note!.includes(DOWN_NOTE.checkin), 'once is enough');
  // The line about what he left open gets its own note the same way.
  const t = await setup();
  noteSent(t.store, 'thread', T0, 't1');
  await t.react('t1', ['👎']);
  await t.askQuestion();
  await t.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.deepEqual(await t.tickAt(ist(17, '10:00')), [], 'inside the gap of 2 days');
  assert.deepEqual(await t.tickAt(ist(18, '09:00')), [LINE]);
  assert.ok(t.writer.calls[0]!.note!.includes(DOWN_NOTE.thread));
});

test('F5-d thumbs-up or heart halves it, never under 1 day', async () => {
  const s = await setup();
  for (const id of ['a', 'b', 'c']) {
    noteSent(s.store, 'checkin', T0, id);
    await s.react(id, ['👎']);
  }
  assert.equal(gapDays(s.store, 'checkin'), 8);
  noteSent(s.store, 'checkin', T0, 'd');
  await s.react('d', ['👍']);
  assert.equal(gapDays(s.store, 'checkin'), 4);
  noteSent(s.store, 'checkin', T0, 'e');
  await s.react('e', ['❤️']);
  assert.equal(gapDays(s.store, 'checkin'), 2);
  noteSent(s.store, 'checkin', T0, 'f');
  await s.react('f', ['👍🏽']);
  assert.equal(gapDays(s.store, 'checkin'), 1);
  noteSent(s.store, 'checkin', T0, 'g');
  await s.react('g', ['❤']);
  assert.equal(gapDays(s.store, 'checkin'), 1, 'never under a day');
  // Changing his mind on one line: down, then up, on 'a' again.
  await s.react('a', ['👍'], ['👎']);
  assert.equal(gapDays(s.store, 'checkin'), 1);
  // Other emoji change nothing.
  noteSent(s.store, 'checkin', T0, 'h');
  for (const e of ['😂', '🔥', '👌']) await s.react('h', [e]);
  assert.equal(gapDays(s.store, 'checkin'), 1);
});

test('F5-e a reaction on a reminder, the brief, a normal answer or a message of his own: nothing changes', async () => {
  const s = await setup();
  s.store.setKv('brief_time', '09:00');
  s.brain.script.push('Sure thing.');
  const his = s.inbound('hey whats up');
  await s.app.enqueue(his);
  await s.app.idle();
  const answer = s.sentId('Sure thing.');
  // A check-in went out before: a reaction that wrongly counted for "the last line sent on its own" would show.
  noteSent(s.store, 'checkin', T0, 'c1');
  s.store.addJob(ist(17, '08:00'), 'none', 'take the pills', false);
  await s.tickAt(ist(17, '08:00'));
  const reminder = s.sentId('Reminder: take the pills');
  s.store.addJob(ist(17, '21:00'), 'none', 'pay rent', false); // a brief with nothing in it is not sent (25 Dec)
  await s.tickAt(ist(17, '09:00'));
  const brief = String(s.channel.sent.length);
  assert.notEqual(brief, reminder, 'the brief went out');
  const kv = () => [s.store.getKv('nudge_thumbs'), s.store.getKv('self_sent')];
  const before = kv();
  assert.ok(his.messageId && ![answer, reminder, brief].includes(his.messageId));
  for (const id of [answer, reminder, brief, his.messageId!]) {
    await s.react(id, ['👎']);
    await s.react(id, ['👍'], ['👎']);
  }
  assert.deepEqual(kv(), before);
  for (const k of ['checkin', 'followup', 'thread', 'welcome'] as const) assert.equal(gapDays(s.store, k), 1);
  // The same thumb on the check-in itself does count: the path above was live.
  await s.react('c1', ['👎']);
  assert.equal(gapDays(s.store, 'checkin'), 2);
});

test('F5-f a reaction never starts a run, a tool or a card', async () => {
  const hands = new FakeHands();
  const s = await setup({ hands });
  noteSent(s.store, 'checkin', T0, '42');
  const sent = s.channel.sent.length;
  const calls = s.brain.calls.length;
  const runs = hands.runs;
  const rows = s.store.recentMessages(100).length;
  // Even with words on it, a reaction is not a message.
  await s.app.enqueue({ channel: 'telegram', senderId: OWNER, chatId: OWNER, text: 'remind me at 6 pm to send money', at: T0, reaction: { messageId: '42', before: [], after: ['👎'] } });
  await s.react('9999', ['👎']);
  await s.app.idle();
  assert.equal(s.channel.sent.length, sent, 'nothing was sent');
  assert.equal(s.brain.calls.length, calls, 'no model call');
  assert.equal(hands.runs, runs, 'no run');
  assert.equal(s.store.recentMessages(100).length, rows, 'nothing in the chat');
  assert.equal(s.store.pendingJobs().length, 0);
  assert.equal(s.store.proposalsWith('pending').length, 0);
  assert.equal(gapDays(s.store, 'checkin'), 2, 'only the gap changed');
});

// ---- F6: /followups -----------------------------------------------------------------------------

test('F6 /followups shows the longer gap; /followups on sets it back', async () => {
  const s = await setup();
  for (const id of ['a', 'b']) {
    noteSent(s.store, 'checkin', T0, id);
    await s.react(id, ['👎']);
  }
  noteSent(s.store, 'thread', T0, 't');
  await s.react('t', ['👎']);
  const shown = (await s.say('/followups')).map((m) => m.text);
  assert.deepEqual(shown, [[FOLLOWUP_TEXT.none, 'Check-ins: at most every 4 days, after your thumbs-down.', 'Nudges about what you left open: at most every 2 days, after your thumbs-down.'].join('\n')]);
  s.store.addFollowup(ist(18, '10:00'), 'Gym gaye?', T0);
  const listed = (await s.say('/followups')).map((m) => m.text)[0]!;
  assert.match(listed, /^1\. [^\n]*: Gym gaye\?\nCheck-ins: at most every 4 days, after your thumbs-down\.\n[^\n]*\nTo cancel one/);
  assert.deepEqual((await s.say('/followups on')).map((m) => m.text), [`${FOLLOWUP_TEXT.on} ${FOLLOWUP_TEXT.gapsReset}`]);
  assert.equal(gapDays(s.store, 'checkin'), 1);
  assert.equal(gapDays(s.store, 'thread'), 1);
  assert.ok(!(await s.say('/followups')).map((m) => m.text)[0]!.includes('thumbs-down'));
  assert.deepEqual((await s.say('/followups on')).map((m) => m.text), [FOLLOWUP_TEXT.on], 'nothing to set back: the usual line');
});

test('S5 switch: without leftOpen nothing is noted, no thumbs count, and /followups is as before', async () => {
  const s = await setup({ leftOpen: false, google: true });
  await s.askQuestion();
  await s.mailCard();
  assert.equal(s.store.getKv(THREADS_KEY), undefined);
  noteSent(s.store, 'checkin', T0, '42');
  await s.react('42', ['👎']);
  assert.equal(gapDays(s.store, 'checkin'), 1);
  for (const at of [new Date(T0.getTime() + 61 * MIN), ist(17, '10:00')]) assert.deepEqual(await s.tickAt(at), []);
  assert.deepEqual((await s.say('/followups')).map((m) => m.text), [FOLLOWUP_TEXT.none]);
});
