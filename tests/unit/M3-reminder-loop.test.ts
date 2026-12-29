import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { asksForReminderList, confirmation, listText } from '../../src/reminders.js';
import { ALREADY_DONE, FIRED_KEEP_MS, FIRED_KEY, MAX_CANCEL_BUTTONS, TAP_TEXT, UNDO_KEY, UNDO_MS } from '../../src/reminder-taps.js';
import { TelegramAdapter, tapOf } from '../../src/channels/telegram.js';
import { HERE_KEY } from '../../src/channels/whatsapp/service.js';
import { SYSTEM_PROMPT } from '../../src/agent/prompt.js';
import type { InboundMessage, OutboundMessage, WebReader } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// M3, the reminder loop with buttons. Pre-checks with a scripted brain and a fake Telegram.
// The rows are in docs/feel/M3-reminder-loop.md; the real-AI proof is tests/real-ai/M3-reminder-loop.test.ts.

const OWNER = '1001';
const STRANGER = '9999';
const WA_OWNER = '919800000001@s.whatsapp.net';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-13T11:40:00Z'); // Sun 13 Dec 2026, 5:10 pm IST
const MIN = 60_000;
/** What Telegram accepts as button data, and what the adapter passes on from a tap. */
const DATA_OK = /^[\w:.-]{1,64}$/;

const remind = (text: string, at = '2026-12-13T18:00', extra: object = {}) =>
  `[[REMIND ${JSON.stringify({ at, repeat: 'none', text, urgent: false, ...extra })}]]`;

/** A Telegram whose answers take a moment, so two taps really overlap. */
class SlowChannel extends FakeChannel {
  failFor: string | undefined;
  override async send(m: OutboundMessage): Promise<string | undefined> {
    if (this.failFor === m.channel) throw new Error('down');
    return super.send(m);
  }
  override async ack(ackId: string, text?: string): Promise<void> {
    await new Promise((r) => setTimeout(r, 5));
    return super.ack(ackId, text);
  }
  override async edit(to: string, messageId: string, text: string, buttonRows?: OutboundMessage['buttonRows']): Promise<void> {
    await new Promise((r) => setTimeout(r, 5));
    return super.edit(to, messageId, text, buttonRows);
  }
}

async function setup(opts: { feel?: boolean; buttons?: boolean; reader?: WebReader; lateMs?: number } = {}) {
  let t = T0;
  const clock = {
    now: () => t,
    set: (d: Date) => void (t = d),
    plus: (ms: number) => void (t = new Date(t.getTime() + ms)),
  };
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const channel = new SlowChannel();
  const app = new App(store, brain, channel, clock.now, {
    timeZone: TZ,
    ...(opts.feel === false ? {} : { feel: { reminderButtons: true } }),
    ...(opts.reader ? { reader: opts.reader } : {}),
  });
  const scheduler = new Scheduler(store, channel, TZ, clock.now, undefined, undefined, { ...(opts.buttons === false ? {} : { buttons: true }), ...(opts.lateMs ? { lateMs: opts.lateMs } : {}) });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  store.setKv('brief_time', 'off');
  const idOf = (m: OutboundMessage) => String(channel.sent.indexOf(m) + 1);
  const dataOf = (m: OutboundMessage | undefined) => channel.buttonsOf(m).map((b) => b.data);
  const labelsOf = (m: OutboundMessage | undefined) => (m?.buttonRows ?? []).map((r) => r.map((b) => b.label));
  /** The owner types something; returns what he got back. */
  const say = async (text: string, script?: string) => {
    if (script !== undefined) brain.script.push(script);
    const before = channel.sent.length;
    await app.enqueue(msg(OWNER, text));
    return channel.sent.slice(before);
  };
  /** A reminder becomes due and goes out. Returns the message as sent. */
  const fire = async (text: string, repeat: 'none' | 'daily' = 'none') => {
    store.addJob(clock.now(), repeat, text, false);
    clock.plus(5000);
    await scheduler.tick();
    return channel.sent.at(-1)!;
  };
  const press = (data: string, messageId?: string, from = OWNER, chat: string | null = from) => channel.press(data, from, chat, messageId);
  const history = (n = 6) => store.recentMessages(n).map((x) => `${x.role}: ${x.text}`);
  const drops = () => store.auditRows().filter((r) => r.kind === 'drop').map((r) => r.detail);
  return { store, brain, channel, app, scheduler, clock, idOf, dataOf, labelsOf, say, fire, press, history, drops };
}

// ---------------------------------------------------------------- item 2: a fired reminder

test('M3-1: a fired reminder carries [Done] [10 min] [1 hour] in buttonRows, never in buttons; with the switch off it has none', async () => {
  const t = await setup();
  const m = await t.fire('drink water');
  assert.equal(m.text, 'Reminder: drink water');
  assert.equal(m.buttons, undefined, 'approval-card helpers read `buttons`: reminder buttons must never be there');
  assert.deepEqual(t.labelsOf(m), [['Done', '10 min', '1 hour']]);
  const [done, ten, hour] = t.dataOf(m);
  assert.match(done!, /^rd:[0-9a-f]{16}$/);
  const token = done!.slice(3);
  assert.equal(ten, `rs:${token}:10`);
  assert.equal(hour, `rs:${token}:60`);
  for (const d of t.dataOf(m)) assert.match(d, DATA_OK);
  assert.equal(t.channel.lastCard(), undefined, 'a reminder must not look like an approval card');

  // A text too long for one Telegram message goes out as before, without buttons.
  const long = await t.fire('x'.repeat(4100));
  assert.equal(long.buttonRows, undefined);

  const off = await setup({ buttons: false });
  const plain = await off.fire('drink water');
  assert.deepEqual(plain, { channel: 'telegram', to: OWNER, text: 'Reminder: drink water' });
  assert.equal(off.store.getKv(FIRED_KEY), undefined);
});

test('M3-2: Done takes the buttons off, the text becomes "Done: ...", and the chat the model reads says so', async () => {
  const t = await setup();
  const m = await t.fire('drink water');
  const calls = t.brain.calls.length;
  await t.press(t.dataOf(m)[0]!, t.idOf(m));
  assert.deepEqual(t.channel.edits, [{ to: OWNER, messageId: t.idOf(m), text: 'Done: drink water' }]);
  assert.equal(t.channel.acks.at(-1)?.text, TAP_TEXT.done);
  assert.deepEqual(t.history(2), ['assistant: Reminder: drink water', 'assistant: Done: drink water']);
  assert.equal(t.store.pendingJobs().length, 0);
  assert.equal(t.brain.calls.length, calls, 'a tap never reaches the model');
});

test('M3-3: snooze makes a new one-off reminder from now, edits the text to "Snoozed to 5:24 pm: ...", and that one fires with fresh buttons', async () => {
  const t = await setup();
  t.clock.set(new Date('2026-12-13T11:44:00Z')); // 5:14 pm
  const m = await t.fire('drink water');
  await t.press(t.dataOf(m)[1]!, t.idOf(m));
  const jobs = t.store.pendingJobs();
  assert.equal(jobs.length, 1);
  assert.deepEqual({ repeat: jobs[0]!.repeat, text: jobs[0]!.text }, { repeat: 'none', text: 'drink water' });
  assert.equal(jobs[0]!.dueAt.getTime(), t.clock.now().getTime() + 10 * MIN);
  assert.deepEqual(t.channel.edits, [{ to: OWNER, messageId: t.idOf(m), text: 'Snoozed to 5:24 pm: drink water' }]);
  assert.equal(t.channel.acks.at(-1)?.text, 'Snoozed to 5:24 pm');
  assert.equal(t.history(1)[0], 'assistant: Snoozed to 5:24 pm: drink water');

  // Ten minutes later it comes again, as a reminder of its own with new buttons.
  t.clock.plus(10 * MIN + 1000);
  await t.scheduler.tick();
  const again = t.channel.sent.at(-1)!;
  assert.equal(again.text, 'Reminder: drink water');
  assert.notEqual(t.dataOf(again)[0], t.dataOf(m)[0], 'every firing has its own token');
  assert.equal(t.store.pendingJobs().length, 0);

  // [1 hour] on that one.
  await t.press(t.dataOf(again)[2]!, t.idOf(again));
  assert.equal(t.store.pendingJobs()[0]!.dueAt.getTime(), t.clock.now().getTime() + 60 * MIN);
  assert.equal(t.channel.edits.at(-1)?.text, 'Snoozed to 6:24 pm: drink water');
});

test('M3-4: a second tap on a finished reminder says "Already done." and does nothing else', async () => {
  const t = await setup();
  const m = await t.fire('drink water');
  const [done, ten, hour] = t.dataOf(m);
  await t.press(ten!, t.idOf(m));
  const edits = t.channel.edits.length;
  const msgs = t.store.recentMessages(50).length;
  for (const d of [ten!, hour!, done!]) {
    await t.press(d, t.idOf(m));
    assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
  }
  assert.equal(t.store.pendingJobs().length, 1, 'a later tap snoozed it a second time');
  assert.equal(t.channel.edits.length, edits);
  assert.equal(t.store.recentMessages(50).length, msgs);
});

test('M3-5: two taps in the same moment cannot both act', async () => {
  const t = await setup();
  const m = await t.fire('drink water');
  const [done, ten, hour] = t.dataOf(m);
  await Promise.all([t.press(ten!, t.idOf(m)), t.press(ten!, t.idOf(m)), t.press(hour!, t.idOf(m)), t.press(done!, t.idOf(m))]);
  assert.equal(t.store.pendingJobs().length, 1, 'the double tap made two snoozed reminders');
  assert.equal(t.channel.edits.length, 1);
  assert.deepEqual(t.channel.acks.slice(-4).map((a) => a.text).sort(), [ALREADY_DONE, ALREADY_DONE, ALREADY_DONE, 'Snoozed to 5:20 pm'].sort());
  assert.equal(t.history(10).filter((l) => /Snoozed|Done:/.test(l)).length, 1);

  // And Done twice at once is one Done.
  const n = await t.fire('second');
  await Promise.all([t.press(t.dataOf(n)[0]!, t.idOf(n)), t.press(t.dataOf(n)[0]!, t.idOf(n))]);
  assert.equal(t.channel.edits.filter((e) => e.text === 'Done: second').length, 1);
  assert.equal(t.history(10).filter((l) => l === 'assistant: Done: second').length, 1);
});

test('M3-6: a repeating reminder gets a new token each time it fires; Done on one firing leaves the next alone, and snooze adds a one-off', async () => {
  const t = await setup();
  const first = await t.fire('take medicine', 'daily');
  t.clock.plus(24 * 60 * MIN);
  await t.scheduler.tick();
  const second = t.channel.sent.at(-1)!;
  assert.equal(second.text, 'Reminder: take medicine');
  assert.notEqual(t.dataOf(first)[0], t.dataOf(second)[0]);
  await t.press(t.dataOf(first)[0]!, t.idOf(first));
  assert.equal(t.channel.edits.at(-1)?.messageId, t.idOf(first));
  // The second firing is still open, and snoozing it keeps the daily job and adds a one-off.
  await t.press(t.dataOf(second)[1]!, t.idOf(second));
  assert.equal(t.channel.edits.at(-1)?.messageId, t.idOf(second));
  assert.deepEqual(t.store.pendingJobs().map((j) => j.repeat).sort(), ['daily', 'none']);
});

test('M3-7b: a reminder over a minute late says so; one a few seconds late does not (PC run, 25 Dec: 73 s late, not said)', async () => {
  for (const [late, says] of [[75_000, true], [20_000, false]] as const) {
    const t = await setup({ lateMs: 60_000 });
    t.store.addJob(T0, 'none', 'drink water', false);
    t.clock.plus(late);
    await t.scheduler.tick();
    assert.equal(/late, was due/.test(t.channel.sent.at(-1)!.text), says);
  }
});

test('M3-7: a late reminder keeps its buttons, and Done or snooze show only its own words', async () => {
  const t = await setup();
  t.store.addJob(T0, 'none', 'call Sharma ji', false);
  t.clock.plus(90 * MIN);
  await t.scheduler.tick();
  const m = t.channel.sent.at(-1)!;
  assert.equal(m.text, 'Reminder (late, was due Sun 13 Dec, 5:10 pm IST): call Sharma ji');
  assert.equal(t.dataOf(m).length, 3);
  await t.press(t.dataOf(m)[0]!, t.idOf(m));
  assert.equal(t.channel.edits.at(-1)?.text, 'Done: call Sharma ji');
});

test('M3-8: fired records older than 48 hours are dropped on a tick, their dead buttons taken off, and a tap then says "Already done."', async () => {
  const t = await setup();
  const old = await t.fire('old one');
  const answered = await t.fire('answered');
  await t.press(t.dataOf(answered)[0]!, t.idOf(answered));
  t.clock.plus(FIRED_KEEP_MS - 60 * MIN);
  await t.scheduler.tick();
  assert.equal(Object.keys(JSON.parse(t.store.getKv(FIRED_KEY) ?? '{}') as object).length, 2, 'dropped too early');
  const fresh = await t.fire('fresh one');
  t.clock.plus(2 * 60 * MIN);
  const edits = t.channel.edits.length;
  await t.scheduler.tick();
  const left = JSON.parse(t.store.getKv(FIRED_KEY) ?? '{}') as Record<string, { text: string }>;
  assert.deepEqual(Object.values(left).map((f) => f.text), ['fresh one']);
  // Only the one nobody answered had buttons left to take off.
  assert.deepEqual(t.channel.edits.slice(edits), [{ to: OWNER, messageId: t.idOf(old), text: 'Reminder: old one' }]);
  await t.press(t.dataOf(old)[1]!, t.idOf(old));
  assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
  assert.equal(t.store.pendingJobs().length, 0);
  // The fresh one still works.
  await t.press(t.dataOf(fresh)[0]!, t.idOf(fresh));
  assert.equal(t.channel.edits.at(-1)?.text, 'Done: fresh one');
});

test('M3-9: a reminder that could not be sent leaves no record behind, and the retry works as usual', async () => {
  const t = await setup();
  t.store.addJob(t.clock.now(), 'none', 'drink water', false);
  t.clock.plus(5000);
  t.channel.failFor = 'telegram';
  await t.scheduler.tick();
  assert.equal(t.store.getKv(FIRED_KEY), '{}');
  assert.equal(t.store.pendingJobs().length, 1);
  t.channel.failFor = undefined;
  await t.scheduler.tick();
  const m = t.channel.sent.at(-1)!;
  assert.equal(Object.keys(JSON.parse(t.store.getKv(FIRED_KEY)!) as object).length, 1);
  await t.press(t.dataOf(m)[0]!, t.idOf(m));
  assert.equal(t.channel.edits.at(-1)?.text, 'Done: drink water');
});

// ---------------------------------------------------------------- item 3: Undo

test('M3-10: a reminder set directly gets one [Undo] button, in buttonRows, naming its job', async () => {
  const t = await setup();
  const out = await t.say('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.text, 'ok\nReminder set: Sun 13 Dec, 6:00 pm IST: call the plumber');
  assert.equal(out[0]!.buttons, undefined);
  assert.deepEqual(out[0]!.buttonRows, [[{ label: 'Undo', data: `ru:${t.store.pendingJobs()[0]!.id}` }]]);
  assert.match(t.dataOf(out[0])[0]!, DATA_OK);
  assert.equal(t.channel.lastCard(), undefined);
});

test('M3-11: Undo deletes that reminder, turns its line into "Removed: ...", and tells the chat the model reads', async () => {
  const t = await setup();
  const [m] = await t.say('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  const calls = t.brain.calls.length;
  t.clock.plus(UNDO_MS); // the last moment it still works
  await t.press(t.dataOf(m)[0]!, t.idOf(m!));
  assert.equal(t.store.pendingJobs().length, 0);
  assert.deepEqual(t.channel.edits, [{ to: OWNER, messageId: t.idOf(m!), text: 'ok\nRemoved: call the plumber' }]);
  assert.equal(t.channel.acks.at(-1)?.text, TAP_TEXT.removed);
  assert.deepEqual(t.history(2), ['assistant: ok\nReminder set: Sun 13 Dec, 6:00 pm IST: call the plumber', 'assistant: Removed: call the plumber']);
  assert.equal(t.brain.calls.length, calls);
  // Twice is once.
  await t.press(t.dataOf(m)[0]!, t.idOf(m!));
  assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
  assert.equal(t.channel.edits.length, 1);
});

test('M3-12: several reminders in one reply get "Undo 1" to "Undo n"; undoing one keeps the other buttons and lines', async () => {
  const t = await setup();
  const script = ['sure', remind('one', '2026-12-13T18:00'), remind('two', '2026-12-13T19:00', { urgent: true }), remind('three', '2026-12-14T09:00', { repeat: 'daily' })].join('\n');
  const [m] = await t.say('three reminders please', script);
  const ids = t.store.pendingJobs().map((j) => j.id);
  assert.deepEqual(m!.buttonRows, [
    [
      { label: 'Undo 1', data: `ru:${ids[0]}` },
      { label: 'Undo 2', data: `ru:${ids[1]}` },
      { label: 'Undo 3', data: `ru:${ids[2]}` },
    ],
  ]);
  await t.press(`ru:${ids[1]}`, t.idOf(m!));
  assert.deepEqual(t.store.pendingJobs().map((j) => j.text), ['one', 'three']);
  assert.deepEqual(t.channel.edits.at(-1), {
    to: OWNER,
    messageId: t.idOf(m!),
    text: 'sure\nReminder set: Sun 13 Dec, 6:00 pm IST: one\nRemoved: two\nReminder set: Mon 14 Dec, 9:00 am IST, every day: three',
    buttonRows: [
      [
        { label: 'Undo 1', data: `ru:${ids[0]}` },
        { label: 'Undo 3', data: `ru:${ids[2]}` },
      ],
    ],
  });
  await t.press(`ru:${ids[2]}`, t.idOf(m!));
  await t.press(`ru:${ids[0]}`, t.idOf(m!));
  assert.equal(t.store.pendingJobs().length, 0);
  assert.deepEqual(t.channel.edits.at(-1), { to: OWNER, messageId: t.idOf(m!), text: 'sure\nRemoved: one\nRemoved: two\nRemoved: three' });
  assert.deepEqual(t.history(3), ['assistant: Removed: two', 'assistant: Removed: three', 'assistant: Removed: one']);
});

test('M3-13: after 15 minutes Undo says it is too late, the buttons go, and the reminder stays', async () => {
  const t = await setup();
  const [m] = await t.say('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  t.clock.plus(UNDO_MS + 1000);
  await t.press(t.dataOf(m)[0]!, t.idOf(m!));
  assert.equal(t.channel.acks.at(-1)?.text, TAP_TEXT.tooLate);
  assert.equal(t.store.pendingJobs().length, 1);
  assert.deepEqual(t.channel.edits, [{ to: OWNER, messageId: t.idOf(m!), text: m!.text }]);
  assert.ok(!t.history(3).some((l) => /Removed/.test(l)));
  // A tap that was already on its way: the same answer, and the message is not edited again.
  await t.press(t.dataOf(m)[0]!, t.idOf(m!));
  assert.equal(t.channel.acks.at(-1)?.text, TAP_TEXT.tooLate);
  assert.equal(t.channel.edits.length, 1);
  assert.equal(t.store.pendingJobs().length, 1);
});

test('M3-14: Undo on a reminder that already fired or was cancelled says "Already done." and only its own button goes', async () => {
  const t = await setup();
  const script = [remind('soon', '2026-12-13T17:12'), remind('later', '2026-12-13T21:00')].join('\n');
  const [m] = await t.say('two reminders', script);
  const [soon, later] = t.store.pendingJobs().map((j) => j.id);
  t.clock.plus(3 * MIN);
  await t.scheduler.tick(); // "soon" goes out and its one-off job is gone
  assert.equal(t.channel.sent.at(-1)?.text, 'Reminder: soon');
  await t.press(`ru:${soon}`, t.idOf(m!));
  assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
  assert.deepEqual(t.channel.edits.at(-1), { to: OWNER, messageId: t.idOf(m!), text: m!.text, buttonRows: [[{ label: 'Undo 2', data: `ru:${later}` }]] });
  assert.ok(!t.history(4).some((l) => /Removed/.test(l)));
  // Cancelled by the typed command, then Undo.
  await t.say('/reminders cancel 1');
  assert.equal(t.channel.sent.at(-1)?.text, 'Cancelled: later');
  await t.press(`ru:${later}`, t.idOf(m!));
  assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
  assert.deepEqual(t.channel.edits.at(-1), { to: OWNER, messageId: t.idOf(m!), text: m!.text });
});

test('M3-15: two Undo taps in the same moment remove the reminder once', async () => {
  const t = await setup();
  const [m] = await t.say('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  const data = t.dataOf(m)[0]!;
  await Promise.all([t.press(data, t.idOf(m!)), t.press(data, t.idOf(m!)), t.press(data, t.idOf(m!))]);
  assert.equal(t.channel.edits.length, 1);
  assert.deepEqual(t.channel.acks.slice(-3).map((a) => a.text).sort(), [ALREADY_DONE, ALREADY_DONE, TAP_TEXT.removed].sort());
  assert.equal(t.history(10).filter((l) => l === 'assistant: Removed: call the plumber').length, 1);
});

test('M3-16: no Undo without the switch, on a reply written beside a lookup, or when the text is too long for one message', async () => {
  const off = await setup({ feel: false });
  const plain = await off.say('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  assert.deepEqual(plain, [{ channel: 'telegram', to: OWNER, text: 'ok\nReminder set: Sun 13 Dec, 6:00 pm IST: call the plumber' }]);
  assert.equal(off.store.getKv(UNDO_KEY), undefined);

  // Set in the same breath as a web lookup: the answer was written from outside text, so it stays as it was.
  const reader: WebReader = { search: async () => ({ text: 'Delhi is 19 C today.' }) };
  const web = await setup({ reader });
  web.brain.script.push(`[[SEARCH {"q":"delhi weather"}]]\n${remind('carry a jacket')}`, 'It is 19 C.');
  const out = await web.say('weather in delhi, and remind me at 6 pm to carry a jacket');
  assert.match(out.map((x) => x.text).join('\n'), /Reminder set: Sun 13 Dec, 6:00 pm IST: carry a jacket/);
  assert.ok(out.every((x) => x.buttonRows === undefined));
  assert.equal(web.store.pendingJobs().length, 1);

  const long = await setup();
  const [m] = await long.say('remind me', `${'word '.repeat(900)}\n${remind('call the plumber')}`);
  assert.equal(m!.buttonRows, undefined);
  assert.match(m!.text, /Reminder set: Sun 13 Dec, 6:00 pm IST: call the plumber$/);
});

test('M3-17: a reply that only quotes a "Reminder set" line in its own words still gets Undo on the real line', async () => {
  const t = await setup();
  const line = 'Reminder set: Sun 13 Dec, 6:00 pm IST: call the plumber';
  const [m] = await t.say('remind me at 6 pm to call the plumber', `${line}\n${remind('call the plumber')}`);
  assert.equal(m!.text, `${line}\n${line}`);
  await t.press(t.dataOf(m)[0]!, t.idOf(m!));
  assert.equal(t.channel.edits.at(-1)?.text, `${line}\nRemoved: call the plumber`);
});

// ---------------------------------------------------------------- item 4: /reminders

async function withTwo() {
  const t = await setup();
  const a = t.store.addJob(new Date('2026-12-13T12:30:00Z'), 'none', 'first', false);
  const b = t.store.addJob(new Date('2026-12-14T03:30:00Z'), 'daily', 'second', false);
  return { ...t, a, b };
}

test('M3-18: /reminders shows the list with a [Cancel n] button per reminder, each naming the job id', async () => {
  const t = await withTwo();
  const [m] = await t.say('/reminders');
  assert.equal(m!.text, listText(t.store.pendingJobs(), TZ));
  assert.equal(m!.buttons, undefined);
  assert.deepEqual(m!.buttonRows, [
    [
      { label: 'Cancel 1', data: `rc:${t.a}` },
      { label: 'Cancel 2', data: `rc:${t.b}` },
    ],
  ]);
  assert.equal(t.brain.calls.length, 0);
  // Nothing pending: the plain line, no buttons.
  const empty = await setup();
  assert.deepEqual(await empty.say('/reminders'), [{ channel: 'telegram', to: OWNER, text: 'No reminders pending.' }]);
});

test('M3-19: with many reminders the buttons come in rows of up to 3, and never more than 12', async () => {
  const t = await setup();
  for (let i = 0; i < 14; i++) t.store.addJob(new Date(T0.getTime() + (i + 1) * 60 * MIN), 'none', `r${i + 1}`, false);
  const [m] = await t.say('/reminders');
  assert.deepEqual(m!.buttonRows!.map((r) => r.length), [3, 3, 3, 3]);
  assert.equal(t.channel.buttonsOf(m).length, MAX_CANCEL_BUTTONS);
  assert.deepEqual(t.channel.buttonsOf(m).map((b) => b.label), Array.from({ length: 12 }, (_, i) => `Cancel ${i + 1}`));
  for (const d of t.dataOf(m)) assert.match(d, DATA_OK);
  assert.match(m!.text, /^14\. /m, 'the list itself still shows every reminder');
});

test('M3-20: a Cancel tap deletes that job, says "Cancelled: ...", and the message becomes the fresh list with fresh buttons', async () => {
  const t = await withTwo();
  t.store.setKv(`held:${t.a}`, '1'); // as an older version may have left it
  const [m] = await t.say('/reminders');
  await t.press(`rc:${t.a}`, t.idOf(m!));
  assert.deepEqual(t.store.pendingJobs().map((j) => j.text), ['second']);
  assert.equal(t.store.getKv(`held:${t.a}`), undefined);
  assert.equal(t.channel.acks.at(-1)?.text, 'Cancelled: first');
  assert.deepEqual(t.channel.edits, [
    { to: OWNER, messageId: t.idOf(m!), text: listText(t.store.pendingJobs(), TZ), buttonRows: [[{ label: 'Cancel 1', data: `rc:${t.b}` }]] },
  ]);
  assert.equal(t.brain.calls.length, 0);
  // The last one: the list is empty and the buttons are gone.
  await t.press(`rc:${t.b}`, t.idOf(m!));
  assert.deepEqual(t.channel.edits.at(-1), { to: OWNER, messageId: t.idOf(m!), text: 'No reminders pending.' });
  assert.equal(t.store.pendingJobs().length, 0);
});

test('M3-21: a repeated or stale Cancel tap can never cancel the wrong reminder: it says "Already done." and refreshes the list', async () => {
  const t = await withTwo();
  const [m] = await t.say('/reminders');
  // The same button three times in the same moment: "first" goes once, "second" stays.
  await Promise.all([t.press(`rc:${t.a}`, t.idOf(m!)), t.press(`rc:${t.a}`, t.idOf(m!)), t.press(`rc:${t.a}`, t.idOf(m!))]);
  assert.deepEqual(t.store.pendingJobs().map((j) => j.text), ['second']);
  assert.deepEqual(t.channel.acks.slice(-3).map((a) => a.text).sort(), [ALREADY_DONE, ALREADY_DONE, 'Cancelled: first'].sort());
  assert.equal(t.channel.edits.length, 1, 'the list was edited to the same thing again');

  // An old list message: its reminder was cancelled by the typed command meanwhile.
  const [old] = await t.say('/reminders');
  await t.say('/reminders cancel 1');
  const third = t.store.addJob(new Date('2026-12-15T03:30:00Z'), 'none', 'third', false);
  await t.press(`rc:${t.b}`, t.idOf(old!));
  assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
  assert.deepEqual(t.store.pendingJobs().map((j) => j.text), ['third'], 'a stale button cancelled the reminder that took its place');
  assert.deepEqual(t.channel.edits.at(-1), {
    to: OWNER,
    messageId: t.idOf(old!),
    text: listText(t.store.pendingJobs(), TZ),
    buttonRows: [[{ label: 'Cancel 1', data: `rc:${third}` }]],
  });
});

test('M3-22: typed "/reminders cancel 2" works exactly as before, and without the switch the list has no buttons', async () => {
  const t = await withTwo();
  assert.deepEqual(await t.say('/reminders cancel 2'), [{ channel: 'telegram', to: OWNER, text: 'Cancelled: second' }]);
  const bad = await t.say('/reminders cancel 9');
  assert.match(bad[0]!.text, /^There is no reminder with that number\.\n1\. /);
  assert.equal(bad[0]!.buttonRows, undefined);

  const off = await setup({ feel: false });
  off.store.addJob(new Date('2026-12-13T12:30:00Z'), 'none', 'first', false);
  assert.deepEqual(await off.say('/reminders'), [{ channel: 'telegram', to: OWNER, text: listText(off.store.pendingJobs(), TZ) }]);
});

const LIST_YES = [
  'show my reminders',
  'Show my reminders.',
  'my reminders',
  'list reminders',
  'list my reminders',
  'what are my reminders?',
  'What are my reminders',
  'show me my reminders please',
  'can you show my reminders',
  'pending reminders',
  'what reminders do i have',
  'mere reminders dikhao',
  'Mere reminders dikhao na',
  'reminders dikhao',
  'reminders dikha do',
  'reminders batao',
  'mere reminders bata do',
  'mere reminders dikha',
  'mere reminders dasso',
  'reminders das do',
  'mere saare reminders dikhao',
  'mere reminders',
  'mere reminders kya hain',
  '  show   my   reminders  ',
];
const LIST_NO = [
  // The bare word is too often an answer to a question ("notes or reminders?"), so it goes to the model.
  'reminders',
  'the reminders',
  'Reminders?',
  'remind me to show my reminders list to Raj',
  'show my reminders to Raj',
  'show my reminders list to Raj',
  'remind me at 6 pm to call the plumber',
  'remind me to list reminders for the team',
  'set a reminder',
  'cancel my reminders',
  'delete all reminders',
  'reminder',
  'reminders at 5 pm',
  'show my reminders for tomorrow',
  'what are reminders',
  'how do reminders work',
  'mere reminders hata do',
  'reminders dikhao kal subah 9 baje',
  'kal 9 baje reminder laga do',
  'mujhe yaad dilana ki reminders dikhao',
  'show my emails',
  'my reminders are not working',
  'reminders dikhao aur ek naya laga do',
  '/reminders',
  '',
];

test('M3-23: asksForReminderList takes only a whole message that asks for the list, in English, Hinglish and Punjabi', () => {
  for (const s of LIST_YES) assert.equal(asksForReminderList(s), true, `should be a list request: "${s}"`);
  for (const s of LIST_NO) assert.equal(asksForReminderList(s), false, `should not be a list request: "${s}"`);
});

test('M3-24: plain words for the list are answered by the app with no model call; anything longer goes to the model; off without the switch', async () => {
  const t = await withTwo();
  for (const words of ['show my reminders', 'mere reminders dikhao', 'mere reminders dasso']) {
    const out = await t.say(words);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.text, listText(t.store.pendingJobs(), TZ));
    assert.equal(t.channel.buttonsOf(out[0]).length, 2);
  }
  assert.equal(t.brain.calls.length, 0, 'the model was asked for the list');
  const model = await t.say('remind me to show my reminders list to Raj', 'When?');
  assert.equal(model[0]!.text, 'When?');
  assert.equal(t.brain.calls.length, 1);

  const off = await setup({ feel: false });
  await off.say('show my reminders', 'Send /reminders to see them.');
  assert.equal(off.brain.calls.length, 1);
  assert.equal(off.channel.sent.at(-1)?.text, 'Send /reminders to see them.');
});

// ---------------------------------------------------------------- item 6: night reminders

test('M3-25: reminders he set arrive on time at night, one-off and repeating, with their buttons; the morning brief still waits for 7 am', async () => {
  const t = await setup();
  t.store.setKv('brief_time', '06:30');
  t.store.addJob(new Date('2026-12-13T17:30:00Z'), 'daily', 'lock the main door', false); // 11:00 pm
  t.store.addJob(new Date('2026-12-13T21:30:00Z'), 'none', 'take the tablet', false); // 3:00 am
  const before = t.channel.sent.length;
  t.clock.set(new Date('2026-12-13T17:30:05Z'));
  await t.scheduler.tick();
  t.clock.set(new Date('2026-12-13T21:30:05Z'));
  await t.scheduler.tick();
  t.clock.set(new Date('2026-12-14T01:05:00Z')); // 6:35 am: past the brief's time, still quiet hours
  await t.scheduler.tick();
  const night = t.channel.sent.slice(before);
  assert.deepEqual(night.map((m) => m.text), ['Reminder: lock the main door', 'Reminder: take the tablet']);
  assert.ok(night.every((m) => t.channel.buttonsOf(m).length === 3));
  t.clock.set(new Date('2026-12-14T01:31:00Z')); // 7:01 am
  await t.scheduler.tick();
  assert.match(t.channel.sent.at(-1)?.text ?? '', /^Good morning\./);
  assert.equal(t.channel.sent.at(-1)?.buttonRows, undefined, 'the brief has no reminder buttons');
});

test('M3-26: the confirmation is one line, with no quiet-hours note, also for a repeating reminder at night', () => {
  const at = new Date('2026-12-13T17:30:00Z');
  assert.equal(confirmation({ at, repeat: 'daily', text: 'lock the main door', urgent: false }, TZ), 'Reminder set: Sun 13 Dec, 11:00 pm IST, every day: lock the main door');
  assert.equal(confirmation({ at, repeat: 'none', text: 'x', urgent: true }, TZ), 'Reminder set: Sun 13 Dec, 11:00 pm IST: x (urgent)');
});

// ---------------------------------------------------------------- item 7: WhatsApp has no buttons

test('M3-27: a reminder delivered to WhatsApp carries no buttons and keeps no record; when WhatsApp is down the Telegram copy has them', async () => {
  const t = await setup();
  t.store.setOwner('whatsapp', WA_OWNER, T0);
  t.store.setKv(HERE_KEY, 'whatsapp');
  const m = await t.fire('drink water');
  assert.deepEqual(m, { channel: 'whatsapp', to: WA_OWNER, text: 'Reminder: drink water' });
  assert.equal(m.buttonRows, undefined);
  assert.equal(m.buttons, undefined);
  assert.equal(t.store.getKv(FIRED_KEY), '{}');
  assert.equal(t.history(1)[0], 'assistant: Reminder: drink water');

  t.channel.failFor = 'whatsapp';
  const fallback = await t.fire('second');
  assert.equal(fallback.channel, 'telegram');
  assert.equal(t.dataOf(fallback).length, 3);
  await t.press(t.dataOf(fallback)[0]!, t.idOf(fallback));
  assert.equal(t.channel.edits.at(-1)?.text, 'Done: second');
});

test('M3-28: on WhatsApp a reminder set, the list and the plain words all come as text only, and typed cancel works', async () => {
  const t = await setup();
  t.store.setOwner('whatsapp', WA_OWNER, T0);
  const wa = async (text: string, script?: string) => {
    if (script !== undefined) t.brain.script.push(script);
    const before = t.channel.sent.length;
    await t.app.enqueue({ channel: 'whatsapp', senderId: WA_OWNER, text, at: T0 });
    return t.channel.sent.slice(before);
  };
  const set = await wa('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  assert.deepEqual(set, [{ channel: 'whatsapp', to: WA_OWNER, text: 'ok\nReminder set: Sun 13 Dec, 6:00 pm IST: call the plumber' }]);
  assert.equal(t.store.getKv(UNDO_KEY), undefined);
  for (const words of ['/reminders', 'show my reminders']) {
    assert.deepEqual(await wa(words), [{ channel: 'whatsapp', to: WA_OWNER, text: listText(t.store.pendingJobs(), TZ) }]);
  }
  assert.equal(t.brain.calls.length, 1, 'the list by plain words asked the model');
  assert.deepEqual(await wa('/reminders cancel 1'), [{ channel: 'whatsapp', to: WA_OWNER, text: 'Cancelled: call the plumber' }]);
  // A tap that claims to come from WhatsApp does nothing: these buttons exist on Telegram only.
  const m = await t.fire('drink water');
  const tap: InboundMessage = { channel: 'whatsapp', senderId: WA_OWNER, chatId: WA_OWNER, text: '', at: T0, tap: { proposalId: '', choice: 'cancel', data: t.dataOf(m)[0]!, ackId: 'x' } };
  await t.app.enqueue(tap);
  assert.equal(t.channel.edits.length, 0);
  assert.ok(t.drops().includes('whatsapp button press with unknown data'));
});

// ---------------------------------------------------------------- security

test('M3-29: a stranger\'s tap is dropped with no answer at all, on every kind of button', async () => {
  const t = await withTwo();
  const fired = await t.fire('drink water');
  const [set] = await t.say('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  const [list] = await t.say('/reminders');
  const jobs = t.store.pendingJobs().length;
  const acks = t.channel.acks.length;
  const hist = t.store.recentMessages(50).length;
  for (const [m, i] of [[fired, 0], [fired, 1], [set!, 0], [list!, 0]] as const) {
    await t.press(t.dataOf(m)[i]!, t.idOf(m), STRANGER);
  }
  assert.equal(t.channel.acks.length, acks, 'a stranger got an answer');
  assert.equal(t.channel.edits.length, 0);
  assert.equal(t.store.pendingJobs().length, jobs);
  assert.equal(t.store.recentMessages(50).length, hist);
  assert.equal(t.drops().filter((d) => d === 'telegram button press from a non-owner').length, 4);
  // The owner's own tap still works afterwards.
  await t.press(t.dataOf(fired)[0]!, t.idOf(fired));
  assert.equal(t.channel.edits.at(-1)?.text, 'Done: drink water');
});

test('M3-30: the owner\'s tap from a group, or with no chat at all, does nothing', async () => {
  const t = await withTwo();
  const fired = await t.fire('drink water');
  const [list] = await t.say('/reminders');
  for (const chat of ['-100500', null]) {
    await t.press(t.dataOf(fired)[1]!, t.idOf(fired), OWNER, chat);
    await t.press(t.dataOf(list)[0]!, t.idOf(list!), OWNER, chat);
    assert.equal(t.channel.acks.at(-1)?.text, undefined);
  }
  assert.equal(t.store.pendingJobs().length, 2);
  assert.equal(t.channel.edits.length, 0);
  assert.equal(t.drops().filter((d) => /not his private chat/.test(d)).length, 4);
});

test('M3-31: malformed button data is dropped with a log row and no crash; nothing changes and the model is never asked', async () => {
  const t = await withTwo();
  const fired = await t.fire('drink water');
  const token = t.dataOf(fired)[0]!.slice(3);
  const bad = [
    '',
    'rd:',
    'rd:short',
    `rd:${token}0`,
    `rd:${token.toUpperCase()}x`,
    `rs:${token}`,
    `rs:${token}:15`,
    `rs:${token}:10:60`,
    `rs:${token}:-10`,
    `rs:${token}:1e9`,
    'rc:',
    'rc:0',
    'rc:-1',
    'rc:1.5',
    'rc:abc',
    `rc:${t.a} `,
    'rc:99999999999999999999',
    'ru:1;DROP TABLE jobs',
    'ru:__proto__',
    'rd:__proto__',
    'rx:1',
    'constructor',
    'x'.repeat(500),
    '[[REMIND {"at":"2026-12-13T18:00","text":"pay 5000"}]]',
  ];
  const before = t.drops().length;
  for (const d of bad) await t.press(d, t.idOf(fired));
  assert.equal(t.drops().length - before, bad.length);
  assert.ok(t.drops().slice(before).every((d) => d === 'telegram button press with unknown data'), 'the data itself must never be logged');
  assert.equal(t.store.pendingJobs().length, 2);
  assert.equal(t.channel.edits.length, 0);
  assert.equal(t.brain.calls.length, 0);
  assert.ok(!t.store.auditRows().some((r) => r.kind === 'error'));
  // Well formed but never ours: a finished-button answer, and still nothing happens.
  await t.press('rd:0123456789abcdef', t.idOf(fired));
  await t.press('rs:0123456789abcdef:60', t.idOf(fired));
  assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
  await t.press('ru:424242', t.idOf(fired));
  assert.equal(t.channel.acks.at(-1)?.text, TAP_TEXT.tooLate);
  assert.equal(t.store.pendingJobs().length, 2);
  assert.equal(t.channel.edits.length, 0);
  // The real button still works after all that.
  await t.press(t.dataOf(fired)[0]!, t.idOf(fired));
  assert.equal(t.channel.edits.at(-1)?.text, 'Done: drink water');
});

test('M3-32: records in kv that cannot be read are treated as empty, never a crash', async () => {
  const t = await setup();
  const fired = await t.fire('drink water');
  const [set] = await t.say('remind me at 6 pm to call the plumber', `ok\n${remind('call the plumber')}`);
  for (const junk of ['not json', '[]', '"text"', 'null', '{"x":1}']) {
    t.store.setKv(FIRED_KEY, junk);
    t.store.setKv(UNDO_KEY, junk);
    await t.press(t.dataOf(fired)[0]!, t.idOf(fired));
    await t.press(t.dataOf(set)[0]!, t.idOf(set!));
    await t.scheduler.tick();
  }
  assert.equal(t.channel.edits.length, 0);
  assert.equal(t.store.pendingJobs().length, 1);
  assert.ok(!t.store.auditRows().some((r) => r.kind === 'error'));
  // And the next reminder works again.
  const next = await t.fire('next');
  await t.press(t.dataOf(next)[0]!, t.idOf(next));
  assert.equal(t.channel.edits.at(-1)?.text, 'Done: next');
});

test('M3-33: an edit or a toast that fails never undoes the tap or breaks the next one', async () => {
  const t = await setup();
  const m = await t.fire('drink water');
  t.channel.edit = async () => {
    throw new Error('message is not modified');
  };
  t.channel.ack = async () => {
    throw new Error('query is too old');
  };
  await t.press(t.dataOf(m)[1]!, t.idOf(m));
  assert.equal(t.store.pendingJobs().length, 1);
  assert.equal(t.history(1)[0], 'assistant: Snoozed to 5:20 pm: drink water');
  assert.equal(t.store.auditRows().filter((r) => r.kind === 'error').length, 2);
});

// ---------------------------------------------------------------- prompt and Telegram shapes

test('M3-34: the prompt names the new app-written lines', () => {
  for (const line of ['"Removed: ..."', '"Done: ..."', '"Snoozed to ..."']) assert.ok(SYSTEM_PROMPT.includes(line), line);
  assert.ok(!/held|quiet hours/i.test(SYSTEM_PROMPT));
});

test('M3-35: Telegram sends rows of buttons as an inline keyboard, an edit keeps the rows it is given, and a tap passes reminder data on untouched', async () => {
  const real = globalThis.fetch;
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    calls.push({ method: String(url).split('/').pop() ?? '', body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return { status: 200, json: async () => ({ ok: true, result: { message_id: 7 } }) } as Response;
  }) as typeof fetch;
  try {
    const tg = new TelegramAdapter('T');
    const rows = [
      [
        { label: 'Done', data: 'rd:0123456789abcdef' },
        { label: '10 min', data: 'rs:0123456789abcdef:10' },
      ],
      [{ label: 'Cancel 4', data: 'rc:4' }],
    ];
    assert.equal(await tg.send({ channel: 'telegram', to: OWNER, text: 'Reminder: x', buttonRows: rows }), '7');
    await tg.edit(OWNER, '7', 'list', [[{ label: 'Cancel 1', data: 'rc:9' }]]);
    await tg.edit(OWNER, '7', 'Done: x');
    assert.deepEqual(calls[0]!.body.reply_markup, {
      inline_keyboard: [
        [
          { text: 'Done', callback_data: 'rd:0123456789abcdef' },
          { text: '10 min', callback_data: 'rs:0123456789abcdef:10' },
        ],
        [{ text: 'Cancel 4', callback_data: 'rc:4' }],
      ],
    });
    assert.deepEqual(calls[1]!.body.reply_markup, { inline_keyboard: [[{ text: 'Cancel 1', callback_data: 'rc:9' }]] });
    assert.deepEqual(calls[2]!.body.reply_markup, { inline_keyboard: [] });
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(tapOf('rs:0123456789abcdef:60').data, 'rs:0123456789abcdef:60');
  assert.equal(tapOf('rc:12').data, 'rc:12');
  // Approval cards are read as before, and odd or oversized data is not passed on at all.
  assert.deepEqual(tapOf('ap:AbCdEfGhIjKlMnOp'), { proposalId: 'AbCdEfGhIjKlMnOp', choice: 'approve' });
  assert.equal(tapOf('rc:1 OR 1=1').data, undefined);
  assert.equal(tapOf(`rc:${'1'.repeat(80)}`).data, undefined);
});
