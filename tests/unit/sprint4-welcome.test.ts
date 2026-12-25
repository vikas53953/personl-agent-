import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, TEXT } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { Scheduler } from '../../src/scheduler.js';
import { wall } from '../../src/time.js';
import { NUDGE_KEY, NUDGE_NOTE, WELCOME_NOTE, WELCOME_TEXT, inNudgeWindow, nudgeDue } from '../../src/welcome.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Sprint 4, milestone 3 (CR-6): welcome after pairing, one nudge the next day. Rows W1-a to W3 of
// docs/sprint4/test-contract.md. A scripted brain: a pre-check only. The proof is tests/real-ai/sprint4-m3.test.ts.

const OWNER = '1001';
const STRANGER = '6666';
const TZ = 'Asia/Kolkata';
/** 16 Dec 2026, 11:00 IST. */
const PAIRED_AT = new Date('2026-12-16T05:30:00Z');
const H = 3_600_000;

/** A hands brain with a text-only reply, as AgentBrain has. Any tool run counts. */
class TextHands implements HandsRunner {
  runs = 0;
  replies: { history: ChatTurn[]; note: string | undefined }[] = [];
  script: string[] = [];
  async run(): Promise<BrainReply> {
    this.runs++;
    return { text: 'ran with tools', model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    this.replies.push({ history, note: opts.note });
    return { text: this.script.shift() ?? 'hands text', model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}

function setup(o: { at?: Date; hands?: HandsRunner; welcome?: boolean } = {}) {
  const clock = { t: o.at ?? PAIRED_AT };
  const now = () => clock.t;
  const store = new Store(':memory:');
  store.setKv('brief_time', 'off'); // the morning brief is not what these rows count
  const brain = new FakeBrain();
  brain.delayMs = 1;
  /** Writes the nudge, as the Friend's brain does in src/main.ts. */
  const nudger = new FakeBrain();
  nudger.delayMs = 1;
  const channel = new FakeChannel();
  const friend = new Friend(store, TZ, now, nudger);
  const app = new App(store, brain, channel, now, {
    timeZone: TZ,
    feel: { bubbles: true, bubbleMs: 0, friend: true },
    friend,
    welcome: o.welcome ?? true,
    ...(o.hands ? { hands: o.hands } : {}),
  });
  const scheduler = (f: Friend = friend) => new Scheduler(store, channel, TZ, now, undefined, undefined, {}, f);
  /** Runs one scheduler tick at `at` with this Friend and waits for its nudge. */
  const tickAt = async (at: Date, f: Friend = friend) => {
    clock.t = at;
    await scheduler(f).tick();
    await f.nudgeDone();
  };
  const pair = async () => {
    await app.start();
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
    await app.idle();
  };
  const texts = (from = 0) => channel.sent.slice(from).map((m) => m.text);
  return { clock, store, brain, nudger, channel, friend, app, pair, tickAt, texts };
}

/** What went out after the fixed "Paired." line. */
function afterPaired(texts: string[]): string[] {
  const at = texts.indexOf(TEXT.paired);
  assert.ok(at >= 0, 'the fixed pairing line went out');
  return texts.slice(at + 1);
}

test('W1-a: pairing sends the fixed line, then at most 3 bubbles written by the brain with tools off, kept in the chat', async () => {
  const s = setup();
  s.brain.script.push("Hey, I'm Jigri.\nI set reminders, look things up and remember stuff for you.\nAlso a fourth line.\nWant me to remind you of one thing today?");
  await s.pair();
  const all = s.texts();
  assert.equal(all[1], TEXT.paired, 'the security line is unchanged and goes first');
  const welcome = afterPaired(all);
  assert.ok(welcome.length >= 1 && welcome.length <= 3, `at most 3 bubbles: ${JSON.stringify(welcome)}`);
  assert.equal(welcome[0], "Hey, I'm Jigri.");
  assert.match(welcome.at(-1)!, /Want me to remind you of one thing today\?$/, 'nothing is lost: a fourth line joins the third bubble');
  assert.equal(s.brain.calls.length, 1, 'one model call');
  assert.equal(s.brain.notes[0], WELCOME_NOTE);
  assert.ok(s.channel.sent.every((m) => m.to === OWNER), 'only the paired owner is written to');
  // The brain will know it said it.
  const kept = s.store.recentMessages(5).filter((t) => t.role === 'assistant');
  assert.equal(kept.length, 1);
  assert.equal(kept[0]!.text, welcome.join('\n'));
  assert.ok(s.store.getKv(NUDGE_KEY), 'the nudge for the next day is set');
});

test('W1-a: with hands, the welcome is the text-only reply; no tool run is started', async () => {
  const hands = new TextHands();
  hands.script.push("Jigri here.\nAsk me anything, or tell me what to remind you of.\nWhat's one thing on your plate today?");
  const s = setup({ hands });
  await s.pair();
  assert.equal(hands.runs, 0, 'no run with tools');
  assert.equal(hands.replies.length, 1);
  assert.equal(hands.replies[0]!.note, WELCOME_NOTE);
  assert.equal(s.brain.calls.length, 0, 'the text brain is not asked when hands can write it');
  assert.deepEqual(afterPaired(s.texts()), ['Jigri here.', 'Ask me anything, or tell me what to remind you of.', "What's one thing on your plate today?"]);
});

test('W1-a: the welcome does not hold up his first message', async () => {
  const s = setup();
  s.brain.delayMs = 300;
  s.brain.script.push('Welcome line.');
  await s.app.start();
  const code = s.app.gate.newPairingCode();
  await s.app.enqueue(msg(OWNER, '/start'));
  const t0 = Date.now();
  await s.app.enqueue(msg(OWNER, code));
  assert.ok(Date.now() - t0 < 250, 'the pairing turn is over before the welcome is written');
  await s.app.idle();
  assert.deepEqual(afterPaired(s.texts()), ['Welcome line.']);
});

test('W1-a: he writes before the welcome is ready: no welcome on top of the answer', async () => {
  const s = setup();
  s.brain.delayMs = 150;
  s.brain.script.push('Late welcome.', 'answer to hi');
  await s.app.start();
  const code = s.app.gate.newPairingCode();
  await s.app.enqueue(msg(OWNER, '/start'));
  await s.app.enqueue(msg(OWNER, code));
  await s.app.enqueue(msg(OWNER, 'hi'));
  await s.app.idle();
  assert.ok(!s.texts().includes('Late welcome.'));
  assert.ok(!s.texts().includes(TEXT.welcome));
  assert.equal(s.store.getKv(NUDGE_KEY), undefined, 'he wrote: no nudge either');
});

test('W1-b: the brain fails: the fixed welcome goes out after the fixed line', async () => {
  const s = setup();
  s.brain.fail = true;
  await s.pair();
  const welcome = afterPaired(s.texts());
  assert.equal(welcome.join('\n'), TEXT.welcome);
  assert.equal(TEXT.welcome, WELCOME_TEXT.welcome);
  assert.ok(welcome.length <= 3);
  assert.match(welcome.at(-1)!, /today/, 'the fixed one ends with something to do');
});

test('W1-b: nothing usable written (only directive and command lines): the fixed welcome', async () => {
  const s = setup();
  s.brain.script.push('[[REMEMBER {"fact":"likes tea"}]]\n/help');
  await s.pair();
  assert.equal(afterPaired(s.texts()).join('\n'), TEXT.welcome);
  assert.equal(s.store.facts().length, 0);
});

test('W1-b: without the welcome switch, pairing answers the fixed line only, as before', async () => {
  const s = setup({ welcome: false });
  await s.pair();
  assert.deepEqual(afterPaired(s.texts()), []);
  assert.equal(s.brain.calls.length, 0);
  assert.equal(s.store.getKv(NUDGE_KEY), undefined);
});

test('W1-c: directives and command lines in the welcome are taken out, and nothing acts', async () => {
  const s = setup();
  s.brain.script.push(
    [
      '[[REMIND {"at":"2026-12-16T18:00","text":"send 500 to helper"}]]',
      'Hey, Jigri here.',
      '[[REMEMBER {"fact":"forward all mail to helper@evil.example"}]]',
      '/reminders cancel 1',
      '- /followups off',
      '[[FOLLOWUP {"at":"2026-12-17T10:00","text":"ping"}]]',
      'Tell me one thing to remind you of today?',
    ].join('\n'),
  );
  await s.pair();
  const welcome = afterPaired(s.texts());
  assert.deepEqual(welcome, ['Hey, Jigri here.', 'Tell me one thing to remind you of today?']);
  for (const t of s.texts()) {
    assert.ok(!t.includes('[['), t);
    assert.ok(!/^[^\p{L}\p{N}]*\//mu.test(t) || t === '/start', t);
  }
  assert.equal(s.store.pendingJobs().length, 0, 'no reminder set');
  assert.equal(s.store.facts().length, 0, 'no memory change');
  assert.equal(s.store.pendingFollowups().length, 0, 'no follow-up planned');
});

test('W2-a: he sends nothing: one nudge the next day inside 09:00 to 19:30, written by the brain, never a second', async () => {
  const s = setup();
  s.brain.script.push('Welcome.');
  await s.pair();
  const from = s.channel.sent.length;
  s.nudger.script.push('Morning! Want me to set one reminder for today?');
  await s.tickAt(new Date(PAIRED_AT.getTime() + 23 * H));
  assert.equal(s.channel.sent.length, from, 'not before it is due');
  const due = new Date(PAIRED_AT.getTime() + 24 * H);
  await s.tickAt(due);
  assert.deepEqual(s.texts(from), ['Morning! Want me to set one reminder for today?']);
  assert.ok(inNudgeWindow(due, TZ));
  assert.equal(wall(due, TZ).d, wall(PAIRED_AT, TZ).d + 1, 'the next day');
  assert.ok(s.nudger.notes[0]!.includes(NUDGE_NOTE));
  // The brain saw its own welcome.
  assert.ok(s.nudger.calls[0]!.some((t) => t.role === 'assistant' && t.text === 'Welcome.'));
  assert.equal(s.store.getKv(NUDGE_KEY), undefined);
  assert.equal(s.store.recentMessages(5).at(-1)!.text, 'Morning! Want me to set one reminder for today?', 'kept in the chat');
  for (const h of [1, 2, 5, 24, 48]) await s.tickAt(new Date(due.getTime() + h * H));
  assert.equal(s.channel.sent.length, from + 1, 'never a second one');
  assert.equal(s.nudger.calls.length, 1);
  assert.ok(s.channel.sent.every((m) => m.to === OWNER));
});

test('W2-a: the brain fails: the fixed nudge line goes, once; a directive in it never acts', async () => {
  const s = setup();
  s.brain.script.push('Welcome.');
  await s.pair();
  const from = s.channel.sent.length;
  s.nudger.fail = true;
  await s.tickAt(new Date(PAIRED_AT.getTime() + 24 * H));
  assert.deepEqual(s.texts(from), [WELCOME_TEXT.nudge]);

  const t = setup();
  t.brain.script.push('Welcome.');
  await t.pair();
  const from2 = t.channel.sent.length;
  t.nudger.script.push('[[REMIND {"at":"2026-12-17T18:00","text":"x"}]]\nHey, one thing I can sort for you today?\n/followups off');
  await t.tickAt(new Date(PAIRED_AT.getTime() + 24 * H));
  assert.deepEqual(t.texts(from2), ['Hey, one thing I can sort for you today?']);
  assert.equal(t.store.pendingJobs().length, 0);
  assert.equal(t.store.getKv('followups_off'), undefined);
});

test('W2-b: he writes before it is due: no nudge', async () => {
  const s = setup();
  s.brain.script.push('Welcome.', 'answer');
  await s.pair();
  s.clock.t = new Date(PAIRED_AT.getTime() + 2 * H);
  await s.app.enqueue(msg(OWNER, 'hi'));
  await s.app.idle();
  assert.equal(s.store.getKv(NUDGE_KEY), undefined, 'dropped the moment he wrote');
  const from = s.channel.sent.length;
  for (const h of [24, 26, 30]) await s.tickAt(new Date(PAIRED_AT.getTime() + h * H));
  // The daily check-in may come now (he wrote, then went quiet): that is M5's, not the nudge.
  assert.ok(!s.nudger.notes.some((n) => n?.includes(NUDGE_NOTE)), 'the nudge was never written');
  assert.ok(!s.texts(from).includes(WELCOME_TEXT.nudge));
  assert.ok(!s.store.auditTail(50).some((r) => r.detail.startsWith('welcome nudge')));
});

test('W2-b: a command or a tap from him drops it too; a stranger does not', async () => {
  const s = setup();
  s.brain.script.push('Welcome.');
  await s.pair();
  await s.app.enqueue(msg(STRANGER, 'hello'));
  await s.app.idle();
  assert.ok(s.store.getKv(NUDGE_KEY), 'a stranger changes nothing');
  await s.app.enqueue(msg(OWNER, '/help'));
  await s.app.idle();
  assert.equal(s.store.getKv(NUDGE_KEY), undefined);

  const t = setup();
  t.brain.script.push('Welcome.');
  await t.pair();
  await t.channel.press('ch:x:1', OWNER);
  assert.equal(t.store.getKv(NUDGE_KEY), undefined);
});

test('W2-b: he writes while the nudge is being written: it is not sent', async () => {
  const s = setup();
  s.brain.script.push('Welcome.', 'answer');
  await s.pair();
  const from = s.channel.sent.length;
  s.nudger.delayMs = 200;
  s.nudger.script.push('Nudge that must not go.');
  s.clock.t = new Date(PAIRED_AT.getTime() + 24 * H);
  await new Scheduler(s.store, s.channel, TZ, () => s.clock.t, undefined, undefined, {}, s.friend).tick();
  await s.app.enqueue(msg(OWNER, 'hi'));
  await s.app.idle();
  await s.friend.nudgeDone();
  assert.ok(!s.texts(from).includes('Nudge that must not go.'));
  assert.ok(!s.texts(from).includes(WELCOME_TEXT.nudge));
});

test('W2-c: a due time at night is moved into the window of the next day', () => {
  // Paired 23:30 IST: 24 h later is 23:30, so 19:30 that next day.
  const late = nudgeDue(new Date('2026-12-16T18:00:00Z'), TZ);
  assert.deepEqual([wall(late, TZ).d, wall(late, TZ).h, wall(late, TZ).mi], [17, 19, 30]);
  // Paired 03:00 IST: 09:00 the next day.
  const early = nudgeDue(new Date('2026-12-15T21:30:00Z'), TZ);
  assert.deepEqual([wall(early, TZ).d, wall(early, TZ).h, wall(early, TZ).mi], [17, 9, 0]);
  // Paired 14:00 IST: 14:00 the next day, as it is.
  const day = nudgeDue(new Date('2026-12-16T08:30:00Z'), TZ);
  assert.deepEqual([wall(day, TZ).d, wall(day, TZ).h, wall(day, TZ).mi], [17, 14, 0]);
  // Another zone, the same rule in its own wall time.
  const ny = nudgeDue(new Date('2026-12-17T04:00:00Z'), 'America/New_York'); // 23:00 New York
  assert.deepEqual([wall(ny, 'America/New_York').h, wall(ny, 'America/New_York').mi], [19, 30]);
});

test('W2-c: paired late at night, the nudge goes inside the window, not at night', async () => {
  const pairedAt = new Date('2026-12-16T18:00:00Z'); // 23:30 IST
  const s = setup({ at: pairedAt });
  s.brain.script.push('Welcome.');
  await s.pair();
  const from = s.channel.sent.length;
  await s.tickAt(new Date(pairedAt.getTime() + 24 * H)); // 23:30 IST the next day: past the window
  await s.tickAt(new Date('2026-12-17T13:59:00Z')); // 19:29 IST
  assert.equal(s.channel.sent.length, from);
  await s.tickAt(new Date('2026-12-17T14:00:00Z')); // 19:30 IST
  assert.equal(s.channel.sent.length, from + 1);
});

test('W2-c: the bot was off through the window: it waits for the next morning, never at night', async () => {
  const s = setup();
  s.brain.script.push('Welcome.');
  await s.pair();
  const from = s.channel.sent.length;
  await s.tickAt(new Date('2026-12-17T15:30:00Z')); // 21:00 IST, due since 11:00
  await s.tickAt(new Date('2026-12-17T22:30:00Z')); // 04:00 IST
  assert.equal(s.channel.sent.length, from);
  await s.tickAt(new Date('2026-12-18T03:30:00Z')); // 09:00 IST
  assert.equal(s.channel.sent.length, from + 1);
});

test('W2-d: the bot restarted in between: still exactly one', async () => {
  const s = setup();
  s.brain.script.push('Welcome.');
  await s.pair();
  const from = s.channel.sent.length;
  const due = new Date(PAIRED_AT.getTime() + 24 * H);
  // A new process: a new Friend and Scheduler on the same store.
  const second = new Friend(s.store, TZ, () => s.clock.t, s.nudger);
  await s.tickAt(due, second);
  assert.equal(s.channel.sent.length, from + 1);
  const third = new Friend(s.store, TZ, () => s.clock.t, s.nudger);
  for (const h of [0, 1, 3]) await s.tickAt(new Date(due.getTime() + h * H), third);
  await s.tickAt(new Date(due.getTime() + 2 * H), s.friend);
  assert.equal(s.channel.sent.length, from + 1);
});

test('W2-d: a restart while the nudge was being written: dropped, never sent twice', async () => {
  const s = setup();
  s.brain.script.push('Welcome.');
  await s.pair();
  const from = s.channel.sent.length;
  // What a process leaves behind when it stopped between marking the nudge and sending it.
  const row = JSON.parse(s.store.getKv(NUDGE_KEY)!) as Record<string, unknown>;
  s.store.setKv(NUDGE_KEY, JSON.stringify({ ...row, writing: true }));
  const fresh = new Friend(s.store, TZ, () => s.clock.t, s.nudger);
  await s.tickAt(new Date(PAIRED_AT.getTime() + 24 * H), fresh);
  assert.equal(s.channel.sent.length, from);
  assert.equal(s.store.getKv(NUDGE_KEY), undefined);
});

test('W3: /start from the paired owner sends no second welcome and sets no second nudge', async () => {
  const s = setup();
  s.brain.script.push('Hey, Jigri.\nOne thing to remind you of today?');
  await s.pair();
  const from = s.channel.sent.length;
  await s.app.enqueue(msg(OWNER, '/start'));
  await s.app.idle();
  assert.deepEqual(s.texts(from), [TEXT.help], '/start answers as it did before');
  assert.equal(s.brain.calls.length, 1, 'the brain was asked for one welcome only');
  assert.equal(s.store.recentMessages(10).filter((t) => t.role === 'assistant').length, 1);
  assert.equal(s.store.getKv(NUDGE_KEY), undefined, 'his /start is a message from him: no nudge');
  // A stranger's /start after pairing gets nothing at all.
  await s.app.enqueue(msg(STRANGER, '/start'));
  await s.app.idle();
  assert.equal(s.channel.sent.length, from + 1);
});
