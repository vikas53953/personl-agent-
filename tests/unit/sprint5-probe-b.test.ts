import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import { Friend } from '../../src/followups.js';
import { readThreads } from '../../src/open-threads.js';
import { gapDays, noteSent } from '../../src/thumbs.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeGoogle } from './google-fake.js';

// Independent checker "b", Sprint 5 milestone 1 (what he left open, CR-8). Each probe FAILS on the code as
// built and shows one defect, unless marked "doubt closed". Scripted brain and a clock the test moves.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const ist = (day: number, hm: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${hm}:00+05:30`);
const T0 = ist(16, '14:00');
const MIN = 60_000;
const ASK = `Saturday ka plan? Kya mood hai?\n[[CHOICES ${JSON.stringify({ options: ['Trek', 'Movie', 'Brunch'] })}]]`;
const LINE = 'Saturday ka kya socha, trek ya movie?';
const MAIL = { to: ['sharma@example.test'], subject: 'Invoice for November', body: 'Namaste Sharma ji,\nInvoice attached.' };

class Writer implements HandsRunner {
  calls: { history: ChatTurn[]; note: string | undefined }[] = [];
  script: string[] = [];
  delayMs = 1;
  onCall: (() => void) | undefined;
  async run(): Promise<BrainReply> {
    return { text: 'ran with tools', model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    this.calls.push({ history, note: opts.note });
    this.onCall?.();
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, this.delayMs);
      opts.signal?.addEventListener('abort', () => (clearTimeout(t), reject(new Error('stopped'))));
    });
    return { text: this.script.shift() ?? LINE, model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}

async function setup(o: { google?: boolean } = {}) {
  const clock = { t: T0 };
  const now = () => clock.t;
  const store = new Store(':memory:');
  store.setKv('brief_time', 'off');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const writer = new Writer();
  const channel = new FakeChannel();
  const friend = new Friend(store, TZ, now, writer, { modelMs: 2000 });
  const g = new FakeGoogle();
  const google = o.google ? new GoogleAuth(store, 'test-client-id', 'test-client-secret', g.fetch, now) : undefined;
  const app = new App(store, brain, channel, now, { timeZone: TZ, feel: { friend: true, choices: true }, friend, leftOpen: true, ...(google ? { google } : {}) });
  const scheduler = new Scheduler(store, channel, TZ, now, undefined, undefined, {}, friend);
  await app.start();
  let ids = 5000;
  const say = async (text: string, more: Partial<InboundMessage> = {}) => {
    const before = channel.sent.length;
    await app.enqueue({ ...msg(OWNER, text), at: clock.t, messageId: String(++ids), ...more });
    await app.idle();
    return channel.sent.slice(before);
  };
  const code = app.gate.newPairingCode();
  await say('/start');
  await say(code);
  if (google) {
    const reply = (await say('/connect google')).at(-1)!.text;
    const state = new URL(/https:\/\/accounts\.google\.com\S+/.exec(reply)![0]).searchParams.get('state');
    await say(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef`);
    assert.ok(google.connected());
  }
  const tickAt = async (at: Date) => {
    const before = channel.sent.length;
    clock.t = at;
    await scheduler.tick();
    await friend.threadDone();
    await friend.checkinDone();
    return channel.sent.slice(before).map((m) => m.text);
  };
  const askQuestion = async () => {
    brain.script.push(ASK);
    await say('plan something for saturday');
    assert.ok(channel.sent.some((m) => (m.buttonRows?.flat().length ?? 0) > 0), 'the question went out with buttons');
  };
  const mailCard = async () => {
    brain.script.push(`Draft ready. [[SEND_MAIL ${JSON.stringify(MAIL)}]]`);
    await say('mail sharma ji the invoice');
    assert.ok(channel.lastCard(), 'a mail card went out');
  };
  const react = (messageId: string, after: string[], before: string[] = []) =>
    app.enqueue({ channel: 'telegram', senderId: OWNER, chatId: OWNER, text: '', at: clock.t, reaction: { messageId, before, after } });
  return { clock, store, brain, writer, channel, friend, app, scheduler, say, tickAt, askQuestion, mailCard, react };
}

test('B1 (S5-F1, F1-c): a typed answer to the question after its buttons stopped working means no line about it the next day', async () => {
  const s = await setup();
  await s.askQuestion(); // 14:00, buttons work until 15:00
  await s.tickAt(new Date(T0.getTime() + 61 * MIN)); // noted as open
  // He comes back at 17:00, sees the question (no buttons now) and types his answer.
  s.clock.t = new Date(T0.getTime() + 3 * 60 * MIN);
  s.brain.script.push('Trek it is, Saturday 6 am.');
  await s.say('trek karte hain saturday ko');
  const next = await s.tickAt(ist(17, '10:00'));
  const told = s.writer.calls.map((c) => c.note ?? '').join('\n');
  assert.deepEqual(next, [], 'he answered it; yet the next day he is nudged about it');
  assert.ok(!told.includes('did not reply to it'), 'the brain is told he did not reply, which is false');
});

test('B2 (S5-F3, F3-d): a newer thread, not yet due, is not wiped when an older one is nudged; it gets its own line the next day', async () => {
  const s = await setup({ google: true });
  await s.askQuestion(); // Wed 14:00
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  // Thu 09:30 (no tick ran since the night): a mail card he leaves untapped; it runs out at 09:45.
  s.clock.t = ist(17, '09:30');
  await s.mailCard();
  // Thu 09:46: Wednesday's question is nudged. Thursday's card is younger: it is due Friday, not closed.
  assert.deepEqual(await s.tickAt(ist(17, '09:46')), [LINE]);
  assert.equal(readThreads(s.store).length, 1, 'the card left open today was dropped together with the nudged one');
  s.writer.script.push('Sharma ji wala mail bhejna hai abhi?');
  assert.deepEqual(await s.tickAt(ist(18, '10:00')), ['Sharma ji wala mail bhejna hai abhi?']);
});

test('B3 (S5-F3/F4-d): a line held back because he wrote while it was being written is not lost; it can still go later', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  s.writer.delayMs = 80;
  s.clock.t = ist(17, '10:00');
  await s.scheduler.tick();
  s.brain.script.push('haan bolo');
  await s.say('hey'); // unrelated, not coming back to the question
  await s.friend.threadDone();
  assert.ok(!s.channel.sent.some((m) => m.text === LINE), 'not sent over his message (as built)');
  assert.ok(s.store.auditRows().some((r) => r.detail.includes('the owner wrote meanwhile')), 'held back because he wrote');
  s.writer.delayMs = 1;
  const later = await s.tickAt(ist(17, '13:00'));
  assert.deepEqual(later, [LINE], 'he never came back to it: nothing said SKIP, yet the thread is closed for good');
});

test('B4 (S5-F2, F2-d): a line started at 19:30 that is ready at 19:31 waits for the next day (under 48 hours) instead of being lost', async () => {
  const s = await setup();
  await s.askQuestion(); // Wed 14:00
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  s.writer.delayMs = 30;
  s.writer.onCall = () => void (s.clock.t = ist(17, '19:31')); // the brain takes a minute
  s.clock.t = ist(17, '19:30');
  await s.scheduler.tick();
  await s.friend.threadDone();
  assert.ok(!s.channel.sent.some((m) => m.text === LINE), 'not sent after 19:30 (as built)');
  assert.ok(s.store.auditRows().some((r) => r.detail.includes('too late in the day')), 'held back as too late');
  s.writer.onCall = undefined;
  // Fri 09:00 is 43 hours after it was asked.
  assert.deepEqual(await s.tickAt(ist(18, '09:00')), [LINE]);
});

test('B5 (S5-F2, F2-d): a line that goes two days later is not told "yesterday"', async () => {
  const s = await setup();
  await s.askQuestion(); // Wed 14:00
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  await s.tickAt(ist(17, '19:45')); // the bot saw no tick inside Thursday's window
  assert.deepEqual(await s.tickAt(ist(18, '09:00')), [LINE]);
  const note = s.writer.calls.at(-1)!.note!;
  assert.ok(!/yesterday/i.test(note), 'told "yesterday he left something open" about Wednesday, on Friday');
});

test('B6 (S5-F5, doubt closed): a check-in gap of 8 days does not hold the line about what he left open', async () => {
  const s = await setup();
  for (const id of ['a', 'b', 'c']) {
    noteSent(s.store, 'checkin', T0, id);
    await s.react(id, ['👎']);
  }
  assert.equal(gapDays(s.store, 'checkin'), 8);
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [LINE]);
});
