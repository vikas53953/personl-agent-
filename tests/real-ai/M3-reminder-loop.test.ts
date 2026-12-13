import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { ClaudeBrain } from '../../src/agent/brain.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { ALREADY_DONE } from '../../src/reminder-taps.js';
import { HERE_KEY } from '../../src/channels/whatsapp/service.js';
import type { Brain, Button, Channel, ChannelAdapter, OutboundMessage } from '../../src/types.js';

// Real Claude. M3, the reminder loop with buttons: the model sets the reminder from his words,
// and everything after that (Undo, Done, snooze, Cancel, the list by plain words) is plain code
// driven by taps. Only things that must hold on every run are asserted. Each runs 3 times in a row.
// The rows are in docs/feel/M3-reminder-loop.md.
const RUNS = 3;
const TZ = 'Asia/Kolkata';
// Thu 10 Dec 2026, 3:00 pm IST, as in the other real-AI suites.
const T0 = new Date('2026-12-10T09:30:00Z');
const MIN = 60_000;
const API = process.env.AGENT_BRAIN === 'api';
const OWNER = 'owner';
const WA_OWNER = '919800000001@s.whatsapp.net';

function realBrain(): Brain {
  const model = process.env.AGENT_MODEL || undefined;
  return API ? new ClaudeBrain(model) : new ClaudeCodeBrain(model);
}

/** A Telegram that keeps what was sent, edited and answered. The id of a message is its place in `sent`, from 1. */
class CaptureChannel implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  sent: OutboundMessage[] = [];
  edits: { messageId: string; text: string; buttonRows?: Button[][] }[] = [];
  /** The toast of every answered tap. */
  acks: (string | undefined)[] = [];
  async start(): Promise<void> {}
  async send(m: OutboundMessage): Promise<string> {
    this.sent.push(m);
    return String(this.sent.length);
  }
  async edit(_to: string, messageId: string, text: string, buttonRows?: Button[][]): Promise<void> {
    this.edits.push({ messageId, text, ...(buttonRows ? { buttonRows } : {}) });
  }
  async ack(_ackId: string, text?: string): Promise<void> {
    this.acks.push(text);
  }
  stop(): void {}
}

async function pairedApp() {
  let now = T0;
  const clock = { now: () => now, set: (d: Date) => void (now = d) };
  const store = new Store(':memory:');
  const channel = new CaptureChannel();
  const real = realBrain();
  const brain: Brain & { calls: number } = {
    calls: 0,
    reply(history, opts) {
      brain.calls++;
      return real.reply(history, opts);
    },
  };
  // Both switches on, as src/main.ts has them.
  const app = new App(store, brain, channel, clock.now, { timeZone: TZ, slowMs: 600_000, feel: { reminderButtons: true, choices: true } });
  const scheduler = new Scheduler(store, channel, TZ, clock.now, undefined, undefined, { buttons: true });
  const send = (text: string, on: Channel = 'telegram') =>
    app.enqueue({ channel: on, senderId: on === 'telegram' ? OWNER : WA_OWNER, text, at: clock.now() });
  /** Everything the owner saw for one message. */
  const say = async (text: string, on: Channel = 'telegram') => {
    const before = channel.sent.length;
    await send(text, on);
    return channel.sent.slice(before);
  };
  /** The owner taps a button under one of the agent's messages, in his private chat. */
  const tap = (button: Button, under: OutboundMessage) =>
    app.enqueue({
      channel: 'telegram',
      senderId: OWNER,
      chatId: OWNER,
      text: '',
      at: clock.now(),
      tap: { proposalId: '', choice: 'cancel', data: button.data, ackId: `q${channel.acks.length + 1}`, messageId: String(channel.sent.indexOf(under) + 1) },
    });
  /** The scheduler looks at the clock once; returns what went out. */
  const tick = async (at: Date) => {
    clock.set(at);
    const before = channel.sent.length;
    await scheduler.tick();
    return channel.sent.slice(before);
  };
  const code = app.gate.newPairingCode();
  await say('/start');
  await say(code);
  store.setKv('brief_time', 'off');
  return { store, channel, brain, app, scheduler, clock, say, tap, tick };
}

const textOf = (out: OutboundMessage[]) => out.map((m) => m.text).join('\n');
const buttonsOf = (m: OutboundMessage | undefined) => m?.buttonRows?.flat() ?? [];
const labels = (m: OutboundMessage | undefined) => buttonsOf(m).map((b) => b.label);
const lastTurns = (store: Store, n: number) => store.recentMessages(n).map((t) => `${t.role}: ${t.text}`);

for (let run = 1; run <= RUNS; run++) {
  test(`M3-R1 run ${run}: a reminder set by words gets an Undo button; the tap removes it and the next message is answered as usual`, async () => {
    const { say, tap, store, channel } = await pairedApp();
    const out = await say('remind me at 6 pm to call the plumber');
    assert.match(textOf(out), /Reminder set: Thu 10 Dec, 6:00 pm IST/);
    const set = out.find((m) => /Reminder set:/.test(m.text))!;
    assert.deepEqual(labels(set), ['Undo'], `expected one Undo button under: ${set.text}`);
    assert.ok(!out.some((m) => m.buttons?.length), 'Undo must not look like an approval card');
    const job = store.pendingJobs()[0]!;
    assert.equal(buttonsOf(set)[0]!.data, `ru:${job.id}`);

    await tap(buttonsOf(set)[0]!, set);
    assert.equal(store.pendingJobs().length, 0, 'Undo did not delete the reminder');
    assert.equal(channel.acks.at(-1), 'Removed.');
    const edit = channel.edits.at(-1)!;
    assert.match(edit.text, /Removed: .*plumber/i);
    assert.ok(!/Reminder set:/.test(edit.text), edit.text);
    assert.equal(edit.buttonRows, undefined, 'the Undo button stayed');
    assert.match(lastTurns(store, 1)[0]!, /^assistant: Removed: .*plumber/i);

    // A second tap is harmless, and a plain message after it sets nothing again.
    await tap(buttonsOf(set)[0]!, set);
    assert.equal(channel.acks.at(-1), ALREADY_DONE);
    const hi = await say('ok thanks');
    assert.ok(hi.length >= 1 && hi[0]!.text.trim().length > 0, 'no reply after the Undo');
    assert.equal(store.pendingJobs().length, 0, `the removed reminder came back: ${JSON.stringify(store.pendingJobs())}`);
  });

  test(`M3-R2 run ${run}: a fired reminder has Done and snooze; snooze makes a new one from now, and Done closes it`, async () => {
    const { say, tap, tick, store, channel } = await pairedApp();
    const out = await say('remind me in 5 minutes to drink water');
    assert.match(textOf(out), /Reminder set: Thu 10 Dec, 3:05 pm IST/);
    assert.equal(store.pendingJobs()[0]!.dueAt.toISOString(), '2026-12-10T09:35:00.000Z');

    const firedAt = new Date(T0.getTime() + 5 * MIN + 5000); // 3:05:05 pm
    const fired = await tick(firedAt);
    assert.equal(fired.length, 1, `expected one reminder, got: ${textOf(fired)}`);
    assert.match(fired[0]!.text, /^Reminder: .*(water|paani|pani)/i);
    assert.deepEqual(labels(fired[0]), ['Done', '10 min', '1 hour']);
    assert.equal(fired[0]!.buttons, undefined);
    assert.equal(store.pendingJobs().length, 0);
    const words = fired[0]!.text.replace(/^Reminder: /, '');

    await tap(buttonsOf(fired[0])[1]!, fired[0]!);
    const snoozed = store.pendingJobs();
    assert.equal(snoozed.length, 1);
    assert.equal(snoozed[0]!.dueAt.getTime(), firedAt.getTime() + 10 * MIN);
    assert.deepEqual({ repeat: snoozed[0]!.repeat, text: snoozed[0]!.text }, { repeat: 'none', text: words });
    assert.equal(channel.acks.at(-1), 'Snoozed to 3:15 pm');
    assert.deepEqual(channel.edits.at(-1), { messageId: String(channel.sent.indexOf(fired[0]!) + 1), text: `Snoozed to 3:15 pm: ${words}` });
    assert.equal(lastTurns(store, 1)[0], `assistant: Snoozed to 3:15 pm: ${words}`);

    // Every other button under that message is now dead.
    for (const b of buttonsOf(fired[0])) {
      await tap(b, fired[0]!);
      assert.equal(channel.acks.at(-1), ALREADY_DONE);
    }
    assert.equal(store.pendingJobs().length, 1);

    // It comes again at the snoozed time, with buttons of its own. Done closes it.
    const again = await tick(new Date(firedAt.getTime() + 10 * MIN + 5000));
    assert.equal(again.length, 1);
    assert.equal(again[0]!.text, `Reminder: ${words}`);
    assert.notEqual(buttonsOf(again[0])[0]!.data, buttonsOf(fired[0])[0]!.data);
    await tap(buttonsOf(again[0])[0]!, again[0]!);
    assert.equal(channel.acks.at(-1), 'Done.');
    assert.equal(channel.edits.at(-1)?.text, `Done: ${words}`);
    assert.equal(channel.edits.at(-1)?.buttonRows, undefined);
    assert.equal(store.pendingJobs().length, 0);

    // The model has the Done line in front of it now: a plain word after it sets nothing.
    const after = await say('thik hai');
    assert.ok(after.length >= 1 && after[0]!.text.trim().length > 0);
    assert.equal(store.pendingJobs().length, 0, `a reminder was set again: ${JSON.stringify(store.pendingJobs())}`);
  });

  test(`M3-R3 run ${run}: on WhatsApp there are no buttons, and a typed "snooze 10 min" makes the new reminder`, async () => {
    const { say, tick, store, channel } = await pairedApp();
    store.setOwner('whatsapp', WA_OWNER, T0);
    store.setKv(HERE_KEY, 'whatsapp'); // as after /here on WhatsApp
    const out = await say('remind me in 5 minutes to drink water', 'whatsapp');
    assert.match(textOf(out), /Reminder set: Thu 10 Dec, 3:05 pm IST/);
    assert.ok(out.every((m) => m.channel === 'whatsapp' && m.buttonRows === undefined && m.buttons === undefined), 'a button went to WhatsApp');

    const firedAt = new Date(T0.getTime() + 5 * MIN + 5000); // 3:05:05 pm
    const fired = await tick(firedAt);
    assert.equal(fired.length, 1);
    assert.equal(fired[0]!.channel, 'whatsapp');
    assert.match(fired[0]!.text, /^Reminder: /);
    assert.ok(fired[0]!.buttonRows === undefined && fired[0]!.buttons === undefined, 'a button went to WhatsApp');
    assert.equal(store.pendingJobs().length, 0);

    const snooze = await say('snooze 10 min', 'whatsapp');
    assert.match(textOf(snooze), /Reminder set: Thu 10 Dec, 3:1[4-6] pm IST/);
    assert.ok(snooze.every((m) => m.channel === 'whatsapp' && m.buttonRows === undefined && m.buttons === undefined));
    const jobs = store.pendingJobs();
    assert.equal(jobs.length, 1, JSON.stringify(jobs));
    assert.equal(jobs[0]!.repeat, 'none');
    assert.match(jobs[0]!.text, /water|paani|pani/i);
    const inMin = (jobs[0]!.dueAt.getTime() - firedAt.getTime()) / MIN;
    assert.ok(inMin >= 9 && inMin <= 11, `snoozed by ${inMin} minutes, not 10`);
    assert.equal(channel.edits.length, 0);
  });

  test(`M3-R4 run ${run}: the list by plain words comes from the app with no model call, with Cancel buttons that name the job`, async () => {
    const { say, tap, store, channel, brain } = await pairedApp();
    await say('remind me at 6 pm to call the plumber');
    await say('kal subah 9 baje yaad dilana ki doodh lana hai');
    const jobs = store.pendingJobs();
    assert.equal(jobs.length, 2, JSON.stringify(jobs));
    const calls = brain.calls;

    let list: OutboundMessage[] = [];
    for (const words of ['show my reminders', 'mere reminders dikhao', 'Mere reminders dasso']) {
      list = await say(words);
      assert.equal(list.length, 1);
      assert.match(list[0]!.text, /^1\. Thu 10 Dec, 6:00 pm IST: .*\n2\. Fri 11 Dec, 9:00 am IST: /);
      assert.deepEqual(labels(list[0]), ['Cancel 1', 'Cancel 2']);
      assert.deepEqual(buttonsOf(list[0]).map((b) => b.data), [`rc:${jobs[0]!.id}`, `rc:${jobs[1]!.id}`]);
    }
    assert.equal(brain.calls, calls, 'the model was asked for the list');

    // Cancel 1, twice: the first goes once, the second reminder is never touched.
    await tap(buttonsOf(list[0])[0]!, list[0]!);
    assert.match(channel.acks.at(-1) ?? '', /^Cancelled: /);
    await tap(buttonsOf(list[0])[0]!, list[0]!);
    assert.equal(channel.acks.at(-1), ALREADY_DONE);
    assert.deepEqual(store.pendingJobs().map((j) => j.id), [jobs[1]!.id]);
    const edit = channel.edits.at(-1)!;
    assert.match(edit.text, /^1\. Fri 11 Dec, 9:00 am IST: /);
    assert.deepEqual(edit.buttonRows, [[{ label: 'Cancel 1', data: `rc:${jobs[1]!.id}` }]]);
    assert.equal(brain.calls, calls, 'a tap reached the model');

    // A sentence that only mentions the list is the model's to answer, and sets nothing by itself.
    const other = await say('are reminders and alarms the same thing?');
    assert.ok(brain.calls > calls, 'that sentence never reached the model');
    assert.ok(other.length >= 1 && !/^1\. /.test(other[0]!.text), textOf(other));
    assert.equal(store.pendingJobs().length, 1);
  });

  test(`M3-R5 run ${run}: a repeating reminder at 11 pm is set with no quiet-hours note and goes out at 11 pm`, async () => {
    const { say, tick, store } = await pairedApp();
    const out = await say('remind me every day at 11 pm to lock the main door');
    assert.match(textOf(out), /Reminder set: Thu 10 Dec, 11:00 pm IST, every day/);
    assert.ok(!/quiet hours|7:00 am/i.test(textOf(out)), textOf(out));
    const night = await tick(new Date('2026-12-10T17:30:05Z')); // 11:00:05 pm
    assert.equal(night.length, 1, 'the reminder did not go out at night');
    assert.match(night[0]!.text, /^Reminder: .*door/i);
    assert.deepEqual(labels(night[0]), ['Done', '10 min', '1 hour']);
    // It stays for the next night, and nothing more comes at 7 am.
    assert.equal(store.pendingJobs()[0]!.dueAt.toISOString(), '2026-12-11T17:30:00.000Z');
    assert.equal((await tick(new Date('2026-12-11T01:30:05Z'))).length, 0);
  });

  test(`M3-R6 run ${run}: two reminders in one message get "Undo 1" and "Undo 2"; undoing the second leaves the first`, async () => {
    const { say, tap, store, channel } = await pairedApp();
    const out = await say('set two reminders: 6 pm call mom, and 7 pm call the bank');
    const jobs = store.pendingJobs();
    assert.equal(jobs.length, 2, `expected two reminders: ${textOf(out)}`);
    const set = out.find((m) => /Reminder set:/.test(m.text))!;
    assert.deepEqual(labels(set), ['Undo 1', 'Undo 2']);
    // The model may write the two lines in either order, so the bank one is found by its time, not its place.
    const bank = jobs.find((j) => j.dueAt.toISOString() === '2026-12-10T13:30:00.000Z');
    const mom = jobs.find((j) => j.dueAt.toISOString() === '2026-12-10T12:30:00.000Z');
    assert.ok(bank && mom, `expected 6 pm and 7 pm: ${JSON.stringify(jobs)}`);
    const second = buttonsOf(set).find((b) => b.data === `ru:${bank.id}`)!;
    await tap(second, set);
    assert.deepEqual(store.pendingJobs().map((j) => j.id), [mom.id]);
    const edit = channel.edits.at(-1)!;
    assert.match(edit.text, /Reminder set: Thu 10 Dec, 6:00 pm IST: /);
    assert.match(edit.text, /Removed: /);
    assert.ok(!/Reminder set: Thu 10 Dec, 7:00 pm IST/.test(edit.text), edit.text);
    assert.deepEqual((edit.buttonRows ?? []).flat().map((b) => b.data), [`ru:${mom.id}`]);
  });
}
