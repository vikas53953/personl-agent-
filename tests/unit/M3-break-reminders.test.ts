import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { asksForReminderList } from '../../src/reminders.js';
import { ALREADY_DONE, FIRED_KEY, UNDO_KEY, UNDO_MS } from '../../src/reminder-taps.js';
import { tapOf } from '../../src/channels/telegram.js';
import type { OutboundMessage } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Throwaway break tests for M3 reminder buttons (independent checker). Each test states the
// expected behaviour; a failing assert here is a finding.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-13T11:40:00Z'); // Sun 13 Dec 2026, 5:10 pm IST
const MIN = 60_000;

const remind = (text: string, at = '2026-12-13T18:00', extra: object = {}) =>
  `[[REMIND ${JSON.stringify({ at, repeat: 'none', text, urgent: false, ...extra })}]]`;

class Ch extends FakeChannel {
  failSend: string | undefined;
  failEdit = false;
  failAck = false;
  override async send(m: OutboundMessage): Promise<string | undefined> {
    if (this.failSend === m.channel) throw new Error('down');
    return super.send(m);
  }
  override async ack(ackId: string, text?: string): Promise<void> {
    await new Promise((r) => setTimeout(r, 3));
    if (this.failAck) throw new Error('ack fail');
    return super.ack(ackId, text);
  }
  override async edit(to: string, messageId: string, text: string, rows?: OutboundMessage['buttonRows']): Promise<void> {
    await new Promise((r) => setTimeout(r, 3));
    if (this.failEdit) throw new Error('edit fail');
    return super.edit(to, messageId, text, rows);
  }
}

async function setup(opts: { feel?: boolean; store?: Store; channel?: Ch; pair?: boolean; start?: Date } = {}) {
  let t = opts.start ?? T0;
  const clock = { now: () => t, set: (d: Date) => void (t = d), plus: (ms: number) => void (t = new Date(t.getTime() + ms)) };
  const store = opts.store ?? new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const channel = opts.channel ?? new Ch();
  const app = new App(store, brain, channel, clock.now, { timeZone: TZ, ...(opts.feel === false ? {} : { feel: { reminderButtons: true } }) });
  const scheduler = new Scheduler(store, channel, TZ, clock.now, undefined, undefined, opts.feel === false ? {} : { buttons: true });
  await app.start();
  if (opts.pair !== false) {
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
    store.setKv('brief_time', 'off');
  }
  const idOf = (m: OutboundMessage) => String(channel.sent.indexOf(m) + 1);
  const dataOf = (m: OutboundMessage | undefined) => channel.buttonsOf(m).map((b) => b.data);
  const say = async (text: string, script?: string) => {
    if (script !== undefined) brain.script.push(script);
    const before = channel.sent.length;
    await app.enqueue(msg(OWNER, text));
    return channel.sent.slice(before);
  };
  const press = (data: string, messageId?: string) => channel.press(data, OWNER, OWNER, messageId);
  const history = (n = 6) => store.recentMessages(n).map((x) => `${x.role}: ${x.text}`);
  return { store, brain, channel, app, scheduler, clock, idOf, dataOf, say, press, history };
}

// ------------------------------------------------------------------ Undo text

test('BREAK-1: Undo on a reminder whose line is a prefix of another line edits the WRONG line', async () => {
  const t = await setup();
  // Same time, same words, one urgent: the urgent line starts with the plain one.
  const out = await t.say('remind me at 6 pm to call mom, and an urgent one too', `Done.\n${remind('call mom')}\n${remind('call mom', '2026-12-13T18:00', { urgent: true })}`);
  const set = out.at(-1)!;
  console.log('SENT:', JSON.stringify(set.text), t.channel.buttonsOf(set));
  const [plainUndo] = t.dataOf(set);
  await t.press(plainUndo!, t.idOf(set));
  const left = t.store.pendingJobs().map((j) => `${j.text}${j.urgent ? ' (urgent)' : ''}`);
  const shown = t.channel.edits.at(-1)!.text;
  console.log('JOBS LEFT:', left, '\nEDITED TO:', JSON.stringify(shown));
  assert.deepEqual(left, ['call mom (urgent)']);
  // The message must show the urgent one still set and the plain one removed.
  assert.match(shown, /Removed: call mom\nReminder set: Sun 13 Dec, 6:00 pm IST: call mom \(urgent\)$/);
});

test('BREAK-1b: same with text prefix ("call mom" vs "call mom and dad")', async () => {
  const t = await setup();
  const out = await t.say('two', `${remind('call mom')}\n${remind('call mom and dad')}`);
  const set = out.at(-1)!;
  await t.press(t.dataOf(set)[0]!, t.idOf(set));
  const shown = t.channel.edits.at(-1)!.text;
  console.log('JOBS LEFT:', t.store.pendingJobs().map((j) => j.text), '\nEDITED TO:', JSON.stringify(shown));
  assert.deepEqual(t.store.pendingJobs().map((j) => j.text), ['call mom and dad']);
  assert.equal(shown, 'Removed: call mom\nReminder set: Sun 13 Dec, 6:00 pm IST: call mom and dad');
});

// ------------------------------------------------------------------ chat history after Cancel

test('BREAK-2: after a Cancel tap the chat the model reads still says the reminder is set, with nothing saying it was cancelled', async () => {
  const t = await setup();
  await t.say('remind me at 6 pm to call the plumber', `Sure.\n${remind('call the plumber')}`);
  const list = (await t.say('/reminders'))[0]!;
  await t.press(t.dataOf(list)[0]!, t.idOf(list));
  assert.equal(t.store.pendingJobs().length, 0);
  const h = t.history(10);
  console.log('HISTORY AFTER CANCEL TAP:', h);
  assert.ok(h.some((l) => /Cancelled: call the plumber/.test(l)), 'no history line for the Cancel tap; the model will still think it is set');
});

// ------------------------------------------------------------------ restart

test('BREAK-3: restart between fire and tap, and between set and Undo (new App + Scheduler over same Store)', async () => {
  const store = new Store(':memory:');
  const a = await setup({ store });
  const fired = (() => {
    store.addJob(a.clock.now(), 'none', 'drink water', false);
    return a.clock.plus(5000);
  })();
  void fired;
  await a.scheduler.tick();
  const m = a.channel.sent.at(-1)!;
  const out = await a.say('set', `${remind('call mom')}`);
  const set = out.at(-1)!;
  // New process over the same database, new adapter.
  const ch2 = new Ch();
  const b = await setup({ store, channel: ch2, pair: false, start: a.clock.now() });
  await ch2.press(a.dataOf(m)[1]!, OWNER, OWNER, a.idOf(m));
  await ch2.press(a.dataOf(set)[0]!, OWNER, OWNER, a.idOf(set));
  console.log('ACKS:', ch2.acks, 'EDITS:', ch2.edits);
  assert.deepEqual(store.pendingJobs().map((j) => j.text), ['drink water']);
  assert.ok(ch2.acks.some((x) => /^Snoozed to/.test(x.text ?? '')));
  assert.ok(ch2.acks.some((x) => x.text === 'Removed.'));
  void b;
});

// ------------------------------------------------------------------ snooze across midnight

test('BREAK-4: snooze 1 hour at 11:30 pm says only "Snoozed to 12:30 am", with no day', async () => {
  const t = await setup({ start: new Date('2026-12-13T18:00:00Z') }); // 11:30 pm IST
  t.store.addJob(t.clock.now(), 'none', 'sleep', false);
  t.clock.plus(5000);
  await t.scheduler.tick();
  const m = t.channel.sent.at(-1)!;
  await t.press(t.dataOf(m)[2]!, t.idOf(m));
  console.log('EDIT:', t.channel.edits.at(-1)?.text, 'JOB:', t.store.pendingJobs()[0]?.dueAt.toISOString());
  // Not asserted as a failure: noted for the report.
});

// ------------------------------------------------------------------ night

test('BREAK-5: one-off at 3:00 am and repeating at 11:00 pm arrive on time with no late label; brief at 6:00 waits for 7 am', async () => {
  const t = await setup({ start: new Date('2026-12-13T17:29:00Z') }); // 10:59 pm IST
  t.store.setKv('brief_time', '06:00');
  t.store.setKv('brief_last', '2026-12-13');
  t.store.addJob(new Date('2026-12-13T17:30:00Z'), 'daily', 'lock door', false);
  t.store.addJob(new Date('2026-12-13T21:30:00Z'), 'none', 'pill', false);
  t.clock.set(new Date('2026-12-13T17:30:10Z'));
  await t.scheduler.tick();
  t.clock.set(new Date('2026-12-13T21:30:10Z'));
  await t.scheduler.tick();
  t.clock.set(new Date('2026-12-14T00:31:00Z')); // 6:01 am
  await t.scheduler.tick();
  const n = t.channel.sent.length;
  t.clock.set(new Date('2026-12-14T01:31:00Z')); // 7:01 am
  await t.scheduler.tick();
  const texts = t.channel.sent.slice(-3).map((m) => m.text.split('\n')[0]);
  console.log(texts);
  assert.deepEqual(texts.slice(0, 2), ['Reminder: lock door', 'Reminder: pill']);
  assert.equal(t.channel.sent.length, n + 1, 'brief at 7 am');
});

// ------------------------------------------------------------------ failures

test('BREAK-6: ack and edit both throwing: Done still recorded once, no crash; scheduler tick with throwing edit on expiry survives', async () => {
  const t = await setup();
  t.store.addJob(t.clock.now(), 'none', 'water', false);
  t.clock.plus(5000);
  await t.scheduler.tick();
  const m = t.channel.sent.at(-1)!;
  t.channel.failAck = true;
  t.channel.failEdit = true;
  await t.press(t.dataOf(m)[0]!, t.idOf(m));
  await t.press(t.dataOf(m)[1]!, t.idOf(m));
  assert.equal(t.store.pendingJobs().length, 0);
  const errs = t.store.auditRows().filter((r) => r.kind === 'error').map((r) => r.detail);
  console.log('ERRORS:', errs);
  t.clock.plus(49 * 60 * MIN);
  t.store.addJob(t.clock.now(), 'none', 'next', false);
  t.clock.plus(5000);
  const before = t.channel.sent.length;
  await t.scheduler.tick();
  assert.equal(t.channel.sent.length, before + 1);
});

test('BREAK-6b: /here WhatsApp down -> Telegram with buttons; WhatsApp up -> no buttons and no record', async () => {
  const t = await setup();
  t.store.setOwner('whatsapp', 'wa@x', T0);
  t.store.setKv('here', 'whatsapp');
  const { HERE_KEY } = await import('../../src/channels/whatsapp/service.js');
  t.store.setKv(HERE_KEY, 'whatsapp');
  t.channel.failSend = 'whatsapp';
  t.store.addJob(t.clock.now(), 'none', 'a', false);
  t.clock.plus(5000);
  await t.scheduler.tick();
  const m = t.channel.sent.at(-1)!;
  assert.equal(m.channel, 'telegram');
  assert.equal(t.dataOf(m).length, 3);
  t.channel.failSend = undefined;
  t.store.addJob(t.clock.now(), 'none', 'b', false);
  t.clock.plus(5000);
  await t.scheduler.tick();
  const w = t.channel.sent.at(-1)!;
  assert.equal(w.channel, 'whatsapp');
  assert.equal(w.buttonRows, undefined);
  assert.equal(Object.keys(JSON.parse(t.store.getKv(FIRED_KEY)!)).length, 1);
});

// ------------------------------------------------------------------ Undo edge cases

test('BREAK-7: Undo 15 min after on a reminder that already fired says "Too late ... Send /reminders to cancel it" (nothing to cancel)', async () => {
  const t = await setup();
  const out = await t.say('x', remind('soon', '2026-12-13T17:15'));
  const set = out.at(-1)!;
  t.clock.plus(6 * MIN);
  await t.scheduler.tick();
  t.clock.plus(UNDO_MS);
  await t.press(t.dataOf(set)[0]!, t.idOf(set));
  console.log('ACK:', t.channel.acks.at(-1));
});

test('BREAK-8: Undo button tapped with feel on while the group record is gone (kv wiped) - says too late, harmless', async () => {
  const t = await setup();
  const out = await t.say('x', remind('a'));
  const set = out.at(-1)!;
  t.store.setKv(UNDO_KEY, '{"not":"array"}');
  await t.press(t.dataOf(set)[0]!, t.idOf(set));
  assert.equal(t.store.pendingJobs().length, 1);
  t.store.setKv(FIRED_KEY, '[1,2,3]');
  t.store.addJob(t.clock.now(), 'none', 'z', false);
  t.clock.plus(5000);
  await t.scheduler.tick();
  assert.equal(t.channel.sent.at(-1)!.text, 'Reminder: z');
});

test('BREAK-9: rc: for a job id the owner never saw in any list cancels it (no list check)', async () => {
  const t = await setup();
  const id = t.store.addJob(new Date('2026-12-14T00:00:00Z'), 'none', 'never listed', false);
  await t.press(`rc:${id}`, '999');
  console.log('JOBS:', t.store.pendingJobs().length, 'ACK:', t.channel.acks.at(-1), 'EDITS:', t.channel.edits);
});

test('BREAK-10: Cancel tap on a list message whose id is unknown edits that message into a list anyway', async () => {
  const t = await setup();
  const out = await t.say('x', remind('a'));
  const set = out.at(-1)!;
  const id = t.store.pendingJobs()[0]!.id;
  // Forged: rc: data pointed at the Undo message
  await t.press(`rc:${id}`, t.idOf(set));
  console.log('EDIT:', t.channel.edits.at(-1));
});

// ------------------------------------------------------------------ plain words

test('BREAK-11: plain-word list regex false positives / negatives', () => {
  const pos = ['show my reminders', 'mere reminders dikhao', 'reminders', 'my reminders?', 'Show me my reminders please', 'list reminders', 'reminders dikha do', 'what are my reminders', 'mainu mere reminders dasso', 'saare reminders batao', 'reminder list', 'kya reminders hai', 'mere reminders kya hain', 'which reminders do i have', 'show reminder', 'reminders bata do yaar', 'show all reminders', "what's on my reminders list"];
  const neg = ['remind me to show my reminders list to Raj', 'my reminders are annoying', 'reminders are annoying', 'mere reminders hatao', 'delete my reminders', 'cancel all reminders', 'no reminders', 'stop reminders', 'reminders band karo', 'clear reminders', 'all reminders off', 'reminders kal se band', 'show my reminders to Raj', 'mere reminders bahut hain', 'pending'];
  const fp = neg.filter((s) => asksForReminderList(s));
  const fn = pos.filter((s) => !asksForReminderList(s));
  console.log('FALSE POSITIVES:', fp, '\nFALSE NEGATIVES:', fn);
});

// ------------------------------------------------------------------ tapOf & adapter

test('BREAK-12: tapOf edge data', () => {
  for (const d of ['ap:', 'ap:x'.padEnd(70, 'x'), 'rd:' + 'a'.repeat(61), 'rd:' + 'a'.repeat(62), 'rc:1\n', 'rc:１', 'AP:abc', 'cx', 'ap', 'rc:0', '']) {
    console.log(JSON.stringify(d), '->', JSON.stringify(tapOf(d)));
  }
});

// ------------------------------------------------------------------ feel off

test('BREAK-13: feel off - tap with reminder data goes to approvals; outputs identical; plain words go to the model', async () => {
  const t = await setup({ feel: false });
  await t.press('rd:0123456789abcdef', '1');
  console.log('FEEL OFF ACKS:', t.channel.acks, 'DROPS:', t.store.auditRows().filter((r) => r.kind === 'drop').map((r) => r.detail));
  const out = await t.say('show my reminders');
  assert.match(out[0]!.text, /^echo/);
});

// ------------------------------------------------------------------ Done + Cancel/Undo cross family concurrency

test('BREAK-14: Undo and Cancel on the same job at the same moment, and Cancel on a job that is firing', async () => {
  const t = await setup();
  const out = await t.say('x', remind('a'));
  const set = out.at(-1)!;
  const list = (await t.say('/reminders'))[0]!;
  await Promise.all([t.press(t.dataOf(set)[0]!, t.idOf(set)), t.press(t.dataOf(list)[0]!, t.idOf(list))]);
  console.log('ACKS:', t.channel.acks.slice(-2), 'HIST:', t.history(3), 'EDITS:', t.channel.edits.slice(-2).map((e) => e.text));
  assert.equal(t.store.pendingJobs().length, 0);
});

test('BREAK-15: a repeating reminder Undo after it already fired once inside 15 minutes deletes the whole series', async () => {
  const t = await setup();
  const out = await t.say('x', remind('daily walk', '2026-12-13T17:12', { repeat: 'daily' }));
  const set = out.at(-1)!;
  t.clock.plus(3 * MIN);
  await t.scheduler.tick();
  const fired = t.channel.sent.at(-1)!;
  await t.press(t.dataOf(set)[0]!, t.idOf(set));
  console.log('JOBS:', t.store.pendingJobs(), 'ACK:', t.channel.acks.at(-1));
  // The fired message's snooze still works afterwards and creates a one-off for a series he removed.
  await t.press(t.dataOf(fired)[1]!, t.idOf(fired));
  console.log('AFTER SNOOZE JOBS:', t.store.pendingJobs().map((j) => j.text + '/' + j.repeat));
});

test('BREAK-16: kv FIRED record huge / many open records', async () => {
  const t = await setup();
  const big: Record<string, unknown> = {};
  for (let i = 0; i < 20000; i++) big[i.toString(16).padStart(16, '0')] = { text: 'x', shown: 'x', at: t.clock.now().getTime(), urgent: false, state: 'open', messageId: String(i) };
  t.store.setKv(FIRED_KEY, JSON.stringify(big));
  const s = Date.now();
  t.store.addJob(t.clock.now(), 'none', 'z', false);
  t.clock.plus(5000);
  await t.scheduler.tick();
  console.log('tick ms with 20k records:', Date.now() - s);
  assert.equal(t.channel.sent.at(-1)!.text, 'Reminder: z');
});

test('BREAK-17: a model reply that writes its own "Reminder set" line AFTER the app line? Not possible: app lines come last. But memory "Saved:" line containing the confirmation', async () => {
  const t = await setup();
  const out = await t.say('x', `${remind('a')}\n[[REMEMBER Reminder set: Sun 13 Dec, 6:00 pm IST: a]]`);
  console.log('SENT:', JSON.stringify(out.at(-1)!.text), t.channel.buttonsOf(out.at(-1)));
  const set = out.at(-1)!;
  if (t.dataOf(set)[0]) {
    await t.press(t.dataOf(set)[0]!, t.idOf(set));
    console.log('EDIT:', JSON.stringify(t.channel.edits.at(-1)?.text));
  }
});

test('BREAK-18: ALREADY_DONE on unknown Done token from owner', async () => {
  const t = await setup();
  await t.press('rd:ffffffffffffffff', '5');
  assert.equal(t.channel.acks.at(-1)?.text, ALREADY_DONE);
});

// ------------------------------------------------------------------ round 2

test('BREAK-19: an Undo button nobody taps stays under the message for ever (no sweep after 15 min or 48 h)', async () => {
  const t = await setup();
  const out = await t.say('x', remind('a', '2026-12-20T18:00'));
  const set = out.at(-1)!;
  const edits = t.channel.edits.length;
  t.clock.plus(UNDO_MS + MIN);
  await t.scheduler.tick();
  t.clock.plus(3 * 24 * 60 * MIN);
  await t.scheduler.tick();
  console.log('EDITS after 3 days of ticks:', t.channel.edits.slice(edits), 'UNDO kv:', t.store.getKv(UNDO_KEY)?.slice(0, 80));
  assert.ok(t.channel.edits.slice(edits).some((e) => e.messageId === t.idOf(set)), 'the dead Undo button was never taken off');
});

class DupChannel extends Ch {
  lostOnce = false;
  override async send(m: OutboundMessage): Promise<string | undefined> {
    const id = await super.send(m);
    if (m.buttonRows && !this.lostOnce) {
      this.lostOnce = true;
      throw new Error('timeout after Telegram took it');
    }
    return id;
  }
}

test('BREAK-20: a send that reached Telegram but threw (timeout) goes out again; the first copy keeps live-looking buttons that answer "Already done."', async () => {
  const ch = new DupChannel();
  const t = await setup({ channel: ch });
  t.store.addJob(t.clock.now(), 'none', 'water', false);
  t.clock.plus(5000);
  await t.scheduler.tick();
  const first = ch.sent.at(-1)!;
  t.clock.plus(20_000);
  await t.scheduler.tick();
  const second = ch.sent.at(-1)!;
  console.log('COPIES:', ch.sent.filter((m) => m.text === 'Reminder: water').length);
  await t.press(t.dataOf(first)[0]!, t.idOf(first));
  console.log('TAP ON FIRST COPY ->', ch.acks.at(-1)?.text, '; second copy data differs:', t.dataOf(first)[0] !== t.dataOf(second)[0]);
});

test('BREAK-21: choices on, reminderButtons off: reminder buttons still act', async () => {
  const store = new Store(':memory:');
  const ch = new Ch();
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const app = new App(store, brain, ch, () => T0, { timeZone: TZ, feel: { choices: true } });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const id = store.addJob(new Date('2026-12-14T00:00:00Z'), 'none', 'x', false);
  await ch.press(`rc:${id}`, OWNER, OWNER, '1');
  console.log('JOBS after rc tap with reminderButtons off:', store.pendingJobs().length, ch.acks.at(-1));
});

test('BREAK-22: Cancel toast of a 300-char reminder with an emoji at the 200 boundary is cut inside a surrogate pair by the adapter', () => {
  const text = 'a'.repeat(188) + '\u{1F600}' + 'b'.repeat(100);
  const toast = `Cancelled: ${text}`.slice(0, 200);
  console.log('LAST CODE UNIT:', toast.charCodeAt(199).toString(16), 'lone high surrogate:', /[\ud800-\udbff]$/.test(toast));
});

test('BREAK-23: list with 13 reminders: 12 buttons in 4 rows; 13th only by typed cancel; text mentions /reminders cancel 13', async () => {
  const t = await setup();
  for (let i = 0; i < 13; i++) t.store.addJob(new Date(T0.getTime() + (i + 1) * 3_600_000), 'none', `r${i + 1}`, false);
  const list = (await t.say('/reminders'))[0]!;
  console.log(list.buttonRows?.map((r) => r.map((b) => b.label).join(',')), list.text.split('\n').at(-1));
  assert.equal(t.channel.buttonsOf(list).length, 12);
  const typed = await t.say('/reminders cancel 13');
  assert.equal(typed[0]!.text, 'Cancelled: r13');
});

test('BREAK-24: list of 13 x 300-char reminders (> 4000 chars) -> no buttons, Telegram chunking; Cancel on an older button list then says list too long', async () => {
  const t = await setup();
  for (let i = 0; i < 11; i++) t.store.addJob(new Date(T0.getTime() + (i + 1) * 3_600_000), 'none', `${i}`.padEnd(300, 'x'), false);
  const small = (await t.say('/reminders'))[0]!;
  assert.ok(t.channel.buttonsOf(small).length > 0, `len ${small.text.length}`);
  for (let i = 0; i < 3; i++) t.store.addJob(new Date(T0.getTime() + (i + 20) * 3_600_000), 'none', `z${i}`.padEnd(300, 'y'), false);
  const big = (await t.say('/reminders'))[0]!;
  console.log('big list len', big.text.length, 'buttons', t.channel.buttonsOf(big).length);
  await t.press(t.dataOf(small)[0]!, t.idOf(small));
  console.log('EDIT on small list:', t.channel.edits.at(-1));
});

test('BREAK-25: plain-word list on WhatsApp works by text; Telegram list path does not store anything for the model', async () => {
  const t = await setup();
  t.store.setOwner('whatsapp', 'wa@x', T0);
  t.store.addJob(new Date('2026-12-14T00:00:00Z'), 'none', 'x', false);
  await t.app.enqueue({ channel: 'whatsapp', senderId: 'wa@x', text: 'mere reminders dikhao', at: T0 });
  const m = t.channel.sent.at(-1)!;
  console.log('WA:', m.channel, JSON.stringify(m.text), m.buttonRows, 'brain calls', t.brain.calls.length);
  assert.equal(m.buttonRows, undefined);
});

test('BREAK-26: approval cards with feel on (both switches): ap/cx tap works exactly as before, a stranger gets nothing, a tainted REMIND gets no Undo', async () => {
  const store = new Store(':memory:');
  const ch = new Ch();
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const reader = { async search() { return { text: 'page' }; } };
  const app = new App(store, brain, ch, () => T0, { timeZone: TZ, reader, carryTaint: true, feel: { reminderButtons: true, choices: true } } as never);
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  brain.script.push('[[SEARCH {"q":"x"}]]', `Page says call at 7.\n${remind('call Sharma ji', '2026-12-13T19:00')}`);
  await app.enqueue(msg(OWNER, 'look up when to call sharma ji'));
  const card = ch.lastCard();
  assert.ok(card, 'no card');
  assert.ok(ch.sent.every((m) => !m.buttonRows), 'reminder buttons on a tainted turn');
  await ch.tap(card.id, 'approve', '9999');
  assert.equal(store.pendingJobs().length, 0);
  const acksBefore = ch.acks.length;
  await ch.tap(card.id, 'approve', OWNER);
  console.log('ACKS:', ch.acks.slice(acksBefore), 'EDIT:', ch.edits.at(-1)?.text, 'JOBS:', store.pendingJobs().map((j) => j.text));
  assert.equal(store.pendingJobs().length, 1);
});

test('BREAK-27: a one-word answer "reminders" (typed, or a choice tap) to the model\'s question is hijacked into the list; the model never sees it', async () => {
  const store = new Store(':memory:');
  const ch = new Ch();
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const app = new App(store, brain, ch, () => T0, { timeZone: TZ, feel: { reminderButtons: true, choices: true } });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  brain.script.push('Where should I keep this, in notes or as reminders?\n[[CHOICES {"options":["Notes","Reminders"]}]]');
  await app.enqueue(msg(OWNER, 'help me organise my week'));
  const q = ch.sent.at(-1)!;
  console.log('QUESTION:', q.text, ch.buttonsOf(q));
  const calls = brain.calls.length;
  const tapData = ch.buttonsOf(q).find((b) => b.label === 'Reminders')?.data;
  if (tapData) await ch.press(tapData, OWNER, OWNER, String(ch.sent.indexOf(q) + 1));
  await app.idle();
  await new Promise((r) => setTimeout(r, 50));
  await app.idle();
  console.log('AFTER TAP SENT:', ch.sent.slice(-2).map((m) => m.text), 'brain calls added:', brain.calls.length - calls);
  console.log('HISTORY:', store.recentMessages(4).map((x) => `${x.role}: ${x.text}`));
  assert.equal(brain.calls.length - calls, 1, 'his answer never reached the model: the app showed the reminder list instead');
});
