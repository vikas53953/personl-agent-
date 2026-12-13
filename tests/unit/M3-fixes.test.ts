import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Rows added after the independent checkers' run (docs/feel/M3-reminder-loop.md, M3-F rows).
const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-13T09:30:00Z'); // Sun 13 Dec 2026, 3:00 pm IST

async function paired() {
  const store = new Store(':memory:');
  const channel = new FakeChannel();
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const app = new App(store, brain, channel, () => T0, { timeZone: TZ, feel: { reminderButtons: true, choices: true } });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  return { store, channel, brain, app };
}

const CH = '[[CHOICES {"options":["Yes","No"]}]]';

test('M3-F1: while a card waits for his tap, a question gets no choice buttons (a tapped "Yes" would only be told to tap Approve)', async () => {
  const s = await paired();
  await s.app.approvals.proposeReminders('telegram', OWNER, [{ at: new Date(T0.getTime() + 3_600_000), repeat: 'none', text: 'x', urgent: false }], true);
  assert.equal(s.app.approvals.open().length, 1);
  s.brain.script.push(`Shall I?\n${CH}`);
  await s.app.enqueue(msg(OWNER, 'what do you think'));
  const last = s.channel.sent.at(-1)!;
  assert.equal(last.text, 'Shall I?');
  assert.equal(s.channel.buttonsOf(last).filter((b) => b.data.startsWith('ch:')).length, 0);
});

test('M3-F2: typed "/reminders cancel 1" leaves a "Cancelled: ..." line in the chat the model reads', async () => {
  const s = await paired();
  s.store.addJob(new Date(T0.getTime() + 3_600_000), 'none', 'call the plumber', false);
  await s.app.enqueue(msg(OWNER, '/reminders cancel 1'));
  assert.equal(s.channel.sent.at(-1)!.text, 'Cancelled: call the plumber');
  assert.deepEqual(s.store.recentMessages(1).map((t) => [t.role, t.text]), [['assistant', 'Cancelled: call the plumber']]);
});

test('M3-F3: with only choices switched on, reminder button data does nothing', async () => {
  const store = new Store(':memory:');
  const channel = new FakeChannel();
  const app = new App(store, new FakeBrain(), channel, () => T0, { timeZone: TZ, feel: { choices: true } });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const id = store.addJob(new Date(T0.getTime() + 3_600_000), 'none', 'keep me', false);
  await channel.press(`rc:${id}`, OWNER);
  await channel.press(`ru:${id}`, OWNER);
  assert.equal(store.pendingJobs().length, 1);
  assert.equal(channel.acks.length, 2); // still answered, so the button stops spinning
});

test('M3-F4: the bare word "reminders" goes to the model, so it can be an answer to a question', async () => {
  const s = await paired();
  s.brain.script.push('As reminders, then.');
  await s.app.enqueue(msg(OWNER, 'reminders'));
  assert.equal(s.channel.sent.at(-1)!.text, 'As reminders, then.');
});
