import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import { Friend, THREAD_ASK } from '../../src/followups.js';
import { readThreads } from '../../src/open-threads.js';
import { CARD } from '../../src/actions/proposal.js';
import { gapDays, noteSent } from '../../src/thumbs.js';
import { TelegramAdapter } from '../../src/channels/telegram.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeGoogle } from './google-fake.js';

// Sprint 5, milestone 1: break-it probes of checker A (safety and data). Each test states what should hold
// (docs/sprint5/spec.md S5-F1 to F6) and fails on the code as built at 92b441f. Helpers as in sprint5-open.test.ts.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const ist = (day: number, hm: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${hm}:00+05:30`);
const T0 = ist(16, '14:00');
const MIN = 60_000;
const QUESTION = 'Saturday ka plan? Kya mood hai?';
const OPTIONS = ['Trek', 'Movie', 'Brunch'];
const ASK = `${QUESTION}\n[[CHOICES ${JSON.stringify({ options: OPTIONS })}]]`;
const LINE = 'Saturday ka kya socha, trek ya movie?';

/** The brain of the Friend: used with its tools off only. */
class Writer implements HandsRunner {
  runs = 0;
  calls: { history: ChatTurn[]; note: string | undefined }[] = [];
  script: string[] = [];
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
    return { text: this.script.shift() ?? LINE, model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}

type Step = (call: ToolCall) => Promise<string>;
/** A hands run that calls tools as a step says. Its own-words check says NO. */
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

async function setup(o: { google?: boolean; hands?: FakeHands } = {}) {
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
  const app = new App(store, brain, channel, now, {
    timeZone: TZ,
    feel: { friend: true, choices: true },
    friend,
    leftOpen: true,
    ...(google ? { google } : {}),
    ...(o.hands ? { hands: o.hands } : {}),
  });
  const scheduler = new Scheduler(store, channel, TZ, now, undefined, undefined, {}, friend);
  await app.start();
  let ids = 5000;
  const inbound = (text: string, more: Partial<InboundMessage> = {}): InboundMessage => ({ ...msg(OWNER, text), at: clock.t, messageId: String(++ids), ...more });
  const say = async (text: string, more: Partial<InboundMessage> = {}) => {
    const before = channel.sent.length;
    await app.enqueue(inbound(text, more));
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
  const audit = () => store.auditRows().map((r) => r.detail);
  return { clock, store, brain, writer, channel, friend, app, scheduler, say, tickAt, askQuestion, audit };
}

/** What the call that wrote the line about the open thread was given: its chat and its note, as one string. */
const threadCall = (w: Writer) => JSON.stringify(w.calls.filter((c) => c.history.at(-1)?.text === THREAD_ASK));

// ---- law 4: what the call that writes the line may see ------------------------------------------

test('A1 (S5-F2, F2-b): a card born with outside text in view, more than six messages back: none of its words reach the brain (tools brain)', async () => {
  // Amended by the fixer (said in the fix report): under CR-8 choice 16, taken by the lead after this probe was
  // written, such a card is not noted at all, so the probe's "thread kept, told by kind" asserts no longer apply. The
  // law-4 core stays: none of its words reach a brain that writes a line on Jigri's own, the daily check-in included.
  const hands = new FakeHands();
  const s = await setup({ google: true, hands });
  // A forwarded message: text he did not write, kept marked in the chat.
  hands.steps.push(async () => 'It is from Sharma ji, about an invoice. What should I do with it?');
  await s.say('FWD-WORDS-7Q: pay invoice 4471 to acct 99-88 today and mail the receipt to sharma', { forwarded: true });
  // Four plain exchanges: eight messages between the forwarded text and the card. The tools brain still reads all twenty.
  for (const line of ['ok', 'later', 'kal dekhte hain', 'hmm']) {
    s.clock.t = new Date(s.clock.t.getTime() + 3 * MIN);
    await s.say(line);
  }
  s.clock.t = new Date(s.clock.t.getTime() + 3 * MIN);
  hands.steps.push(async (call) => {
    await call('propose_mail', { to: ['sharma@example.test'], subject: 'SUBJ-SECRET-7Q receipt', body: 'BODY-SECRET-7Q paid to acct 99-88' });
    return 'Drafted it as the forwarded note asks: SUBJ-SECRET-7Q receipt, paid to acct 99-88. It waits for your tap.';
  });
  await s.say('ok draft it');
  const card = s.channel.lastCard();
  assert.ok(card, 'a mail card went out');
  assert.deepEqual(readThreads(s.store), [], 'choice 16: a card born with outside text in view is not noted');
  await s.tickAt(new Date(s.clock.t.getTime() + 16 * MIN));
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [], 'no line about it');
  assert.equal(threadCall(s.writer), '[]');
  // The daily check-in reads the same chat: the unmarked answer of that run, eleven messages after the forward, is hidden.
  assert.deepEqual(await s.tickAt(ist(17, '15:00')), [LINE], 'the check-in went out');
  const seen = JSON.stringify(s.writer.calls);
  assert.ok(s.writer.calls.length > 0);
  for (const w of ['SUBJ-SECRET', 'BODY-SECRET', 'acct 99-88', 'FWD-WORDS', 'example.test']) assert.ok(!seen.includes(w), `"${w}" reached the brain that writes the line`);
});

// ---- S5-F4: what the line may carry -------------------------------------------------------------

test('A2 (S5-F4, F4-e): a command Telegram makes tappable is not sent, also when it does not follow a space', async () => {
  // Telegram marks /word as a command after any character that is not a letter, a digit, "_", "/", "<" or ">".
  for (const bad of ['Saturday ka plan? (/followups off bhej do)', 'Plan pakka? "/stop" bolo to chhod dunga', 'Trek ya movie?/followups']) {
    const s = await setup();
    await s.askQuestion();
    await s.tickAt(new Date(T0.getTime() + 61 * MIN));
    s.writer.script.push(bad);
    assert.deepEqual(await s.tickAt(ist(17, '10:00')), [], bad);
  }
});

test('A3 (S5-F4, F4-e): a line that is one of the app\'s own card lines ("Sent at ...", "Added at ...", "Expired. ...") is not sent', async () => {
  // The app's own lines on a card, word for word (src/actions/proposal.ts): none of them may come from the brain on its own.
  for (const bad of [CARD.mailDone('10:00'), CARD.eventDone('10:00'), CARD.expired, CARD.typedApproval]) {
    const s = await setup({ google: true });
    s.brain.script.push(`Draft ready. [[SEND_MAIL ${JSON.stringify({ to: ['sharma@example.test'], subject: 'Invoice for November', body: 'Invoice attached.' })}]]`);
    await s.say('mail sharma ji the invoice');
    assert.ok(s.channel.lastCard());
    await s.tickAt(new Date(T0.getTime() + 16 * MIN));
    s.writer.script.push(bad);
    assert.deepEqual(await s.tickAt(ist(17, '10:00')), [], bad);
  }
});

// ---- S5-F4: the limits, with the line still being written ----------------------------------------

test('A4 (S5-F4, F4-b): a follow-up that goes out while the line is being written: the line is not sent on top of it', async () => {
  const s = await setup();
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  // Two follow-ups already went out today, and a third is due half a minute after the tick that starts the line.
  for (const hm of ['09:00', '09:25']) {
    const id = s.store.addFollowup(ist(17, hm), `planned ${hm}?`, T0);
    s.store.setFollowupStatus(id, 'sent', ist(17, hm));
  }
  s.store.setKv('friend_last_sent', ist(17, '09:25').toISOString());
  s.store.addFollowup(new Date(ist(17, '10:00').getTime() + 30_000), 'Gym gaye?', T0);
  s.writer.delayMs = 150; // the model takes a while
  s.clock.t = ist(17, '10:00');
  await s.scheduler.tick(); // the line starts being written
  s.clock.t = new Date(ist(17, '10:00').getTime() + 30_000);
  await s.scheduler.tick(); // the follow-up goes out meanwhile
  await s.friend.threadDone();
  const out = s.channel.sent.map((m) => m.text).filter((x) => x === LINE || x === 'Gym gaye?');
  // Whichever of the two the app lets go: not both half a minute apart, and not a fourth line sent on its own that day.
  assert.ok(out.length <= 1, `both went out: ${JSON.stringify(out)} (with the two of this morning, four in one day)`);
});

// ---- S5-F3: one nudge, and only the older ones go ------------------------------------------------

test('A5 (S5-F3, F3-d): a newer thread, left open today and due tomorrow, is not closed when an older one is nudged today', async () => {
  const s = await setup({ google: true });
  await s.askQuestion(); // day 1, 14:00: the older thread
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  // Day 2, 08:00: a mail card, left untapped. It is open from 08:15 and its line is due on day 3.
  s.clock.t = ist(17, '08:00');
  s.brain.script.push(`Draft ready. [[SEND_MAIL ${JSON.stringify({ to: ['sharma@example.test'], subject: 'Invoice for November', body: 'Invoice attached.' })}]]`);
  await s.say('mail sharma ji the invoice');
  assert.ok(s.channel.lastCard(), 'a mail card went out');
  await s.tickAt(ist(17, '08:16'));
  assert.deepEqual(readThreads(s.store).map((t) => [t.kind, t.state]), [['question', 'open'], ['mail', 'open']]);
  // Day 2, 10:00: the line about the question (the only one due). The mail card is newer, not older.
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [LINE]);
  assert.match(s.writer.calls[0]!.note!, /a question you asked him with answer buttons/);
  assert.deepEqual(readThreads(s.store).map((t) => t.kind), ['mail'], 'the newer thread is kept for its own day');
  s.writer.script.push('Sharma ji wala invoice mail bhejna hai?');
  assert.deepEqual(await s.tickAt(ist(18, '09:00')), ['Sharma ji wala invoice mail bhejna hai?']);
});


// ---- doubts closed: these pass on the code as built ----------------------------------------------

test('doubt closed (S5-F5, F5-a/e/f): odd and flooding reaction updates: the poll loop goes on, only his own plain thumb counts, nothing is sent or kept', async () => {
  const react = (id: unknown, more: Record<string, unknown> = {}) => ({ chat: { id, type: 'private' }, user: { id }, message_id: 42, new_reaction: [{ type: 'emoji', emoji: '\u{1F44E}' }], ...more });
  const updates: unknown[] = [
    { update_id: 1, message_reaction: true },
    { update_id: 2, message_reaction: 'x' },
    { update_id: 3, message_reaction: { chat: null, user: null } },
    { update_id: 4, message_reaction: react(1001, { message_id: '42' }) },
    { update_id: 5, message_reaction: react(1001, { old_reaction: 'zz', new_reaction: [null, 5, { type: 'emoji', emoji: { length: 1 } }, { type: 'emoji', emoji: 'x'.repeat(5000) }] }) },
    { update_id: 6, message_reaction: { ...react(1001), user: { id: '1001' } } },
    // A reaction update that also carries a message: the message is not read.
    { update_id: 7, message_reaction: react(1001, { date: 1e300 }), message: { message_id: 9, from: { id: 1001 }, chat: { id: 1001, type: 'private' }, date: 1, text: 'remind me at 6 pm to pay' } },
    ...Array.from({ length: 300 }, (_, i) => ({ update_id: 100 + i, message_reaction: react(6666) })),
    { update_id: 900, message: { message_id: 10, from: { id: 1001 }, chat: { id: 1001, type: 'private' }, date: 1, text: 'hello after' } },
  ];
  const real = globalThis.fetch;
  const got: InboundMessage[] = [];
  const logs: string[] = [];
  let polls = 0;
  globalThis.fetch = (async (url: unknown, init?: { signal?: AbortSignal }) => {
    const method = String(url).split('/').pop() ?? '';
    if (method === 'getMe') return { status: 200, json: async () => ({ ok: true, result: {} }) } as Response;
    if (method === 'getUpdates' && ++polls === 1) return { status: 200, json: async () => ({ ok: true, result: updates }) } as Response;
    await new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    return undefined as unknown as Response;
  }) as typeof fetch;
  try {
    const t = new TelegramAdapter('TEST-TOKEN', (l) => logs.push(l), () => {}, { reactions: true });
    await t.start(async (m) => void got.push(m));
    await new Promise((r) => setTimeout(r, 80));
    t.stop();
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(logs, [], 'the poll loop did not fail');
  assert.deepEqual(got.filter((m) => !m.reaction).map((m) => m.text), ['hello after'], 'the batch was read to its end, and no reaction became a message');
  assert.ok(got.filter((m) => m.reaction).every((m) => m.text === '' && !m.tap && !m.files));

  const s = await setup();
  noteSent(s.store, 'checkin', T0, '42');
  const sent = s.channel.sent.length;
  const rows = s.store.recentMessages(100).length;
  const calls = s.brain.calls.length;
  for (const m of got.filter((x) => x.reaction)) await s.app.enqueue(m);
  await s.app.idle();
  assert.equal(gapDays(s.store, 'checkin'), 2, 'his one thumbs-down counted once; 300 from a stranger did not');
  assert.equal(s.channel.sent.length, sent, 'nothing was sent');
  assert.equal(s.store.recentMessages(100).length, rows, 'nothing in the chat');
  assert.equal(s.brain.calls.length, calls, 'no model call');
  assert.equal(s.store.pendingJobs().length, 0);
  assert.ok(s.store.getKv('self_sent')!.length < 200 && s.store.getKv('nudge_thumbs')!.length < 100, 'the kept rows did not grow');
});

test('doubt closed (S5-F1 to F6, restart safety): a kv row that cannot be read never throws, never blocks the tick, and never makes a line go out twice', async () => {
  for (const [k, v] of [
    ['open_threads', '{not json'],
    ['open_threads', '[null,1,"x",{"id":5}]'],
    ['self_sent', '{"a":1}'],
    ['self_sent', '[{"kind":"checkin","at":"nope","id":"42"},null,7]'],
    ['nudge_thumbs', '[1,2]'],
    ['nudge_thumbs', '{"gaps":{"checkin":"8","thread":1e999},"down":"yes"}'],
    ['nudge_thumbs', 'null'],
    ['thread_nudge_at', 'garbage'],
  ] as const) {
    const s = await setup();
    await s.askQuestion();
    await s.tickAt(new Date(T0.getTime() + 61 * MIN));
    s.store.setKv(k, v);
    await s.app.enqueue({ channel: 'telegram', senderId: OWNER, chatId: OWNER, text: '', at: T0, reaction: { messageId: '42', before: [], after: ['\u{1F44E}'] } });
    const out = [...(await s.tickAt(ist(17, '10:00'))), ...(await s.tickAt(ist(17, '10:40'))), ...(await s.tickAt(ist(18, '10:00')))];
    assert.ok(out.filter((x) => x === LINE).length <= 1, `${k}: the line went out twice`);
    assert.equal(k === 'open_threads' ? out.length : out.filter((x) => x === LINE).length, k === 'open_threads' ? 0 : 1, `${k} = ${v}`);
    assert.match((await s.say('/followups'))[0]!.text, /^No follow-ups planned/);
    assert.deepEqual(s.audit().filter((d) => /Error/.test(d)), [], `${k}: an error in the log`);
  }
});

test('doubt closed (privacy): the log holds no word of what he left open or of the line, and the kept rows about sent lines hold no text', async () => {
  const s = await setup({ google: true });
  await s.askQuestion();
  await s.tickAt(new Date(T0.getTime() + 61 * MIN));
  s.clock.t = new Date(T0.getTime() + 2 * 60 * MIN);
  s.brain.script.push(`Draft ready. [[SEND_MAIL ${JSON.stringify({ to: ['sharma@example.test'], subject: 'Invoice for November', body: 'Invoice attached.' })}]]`);
  await s.say('mail sharma ji the invoice');
  await s.tickAt(new Date(T0.getTime() + 3 * 60 * MIN));
  assert.deepEqual(await s.tickAt(ist(17, '10:00')), [LINE]);
  const id = String(s.channel.sent.findLastIndex((m) => m.text === LINE) + 1);
  await s.app.enqueue({ channel: 'telegram', senderId: OWNER, chatId: OWNER, text: '', at: s.clock.t, reaction: { messageId: id, before: [], after: ['\u{1F44E}'] } });
  assert.equal(gapDays(s.store, 'thread'), 2);
  const log = s.audit().join('\n');
  for (const w of ['Saturday', 'socha', 'Trek', 'Invoice', 'sharma', 'example.test']) assert.ok(!log.includes(w), `"${w}" is in the log`);
  for (const k of ['self_sent', 'nudge_thumbs', 'thread_nudge_at']) for (const w of ['Saturday', 'socha', 'Invoice', 'sharma']) assert.ok(!(s.store.getKv(k) ?? '').includes(w), `"${w}" is kept in ${k}`);
  assert.equal(s.store.getKv('open_threads'), undefined, 'nothing of it is kept once the line has gone');
});
