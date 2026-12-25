import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractReminders, sameDue } from '../../src/reminders.js';
import { Scheduler } from '../../src/scheduler.js';
import { Store } from '../../src/store.js';
import { FakeChannel } from './helpers.js';

const TZ = 'Asia/Kolkata';
// 10:00:50 in his zone: "in 2 minutes" worked out on the clock's whole minute gives 10:02:00, only 70 s away.
const NOW = new Date('2026-12-25T04:30:50Z');
const line = (o: object) => `ok [[REMIND ${JSON.stringify(o)}]]`;

test('RIM-1: "in 2 minutes" is counted from this second, not from the whole minute', () => {
  const r = extractReminders(line({ at: '2026-12-25T10:02', in_minutes: 2, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r.length, 1);
  assert.equal(r[0]!.at.getTime() - NOW.getTime(), 120_000);
});

test('RIM-2: without in_minutes the clock time stands as before', () => {
  const r = extractReminders(line({ at: '2026-12-25T10:02', repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.toISOString(), '2026-12-25T04:32:00.000Z');
});

test('RIM-3: a span that is not a real one is left out and the clock time is used', () => {
  for (const bad of [0, -5, Number.NaN, 7 * 24 * 60 + 1, '2']) {
    const r = extractReminders(line({ at: '2026-12-25T10:02', in_minutes: bad, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
    assert.equal(r[0]!.at.toISOString(), '2026-12-25T04:32:00.000Z', String(bad));
  }
});

test('RIM-4: a repeating reminder keeps its clock time, whatever span comes with it', () => {
  const r = extractReminders(line({ at: '2026-12-25T10:02', in_minutes: 2, repeat: 'daily', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.toISOString(), '2026-12-25T04:32:00.000Z');
});

test('RIM-5: the span alone, with no usable clock time, still sets it', () => {
  const r = extractReminders(line({ in_minutes: 30, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.getTime() - NOW.getTime(), 30 * 60_000);
});

test('RIM-6: a span that disagrees with a clock time still to come gives way to the clock time', () => {
  const r = extractReminders(line({ at: '2026-12-25T12:00', in_minutes: 2, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.toISOString(), '2026-12-25T06:30:00.000Z');
});

test('RIM-7: a clock time already past does not beat the span', () => {
  const r = extractReminders(line({ at: '2026-12-25T09:00', in_minutes: 2, repeat: 'none', text: 'tea' }), TZ, NOW).requests;
  assert.equal(r[0]!.at.getTime() - NOW.getTime(), 120_000);
});

test('RIM-8: the same span worked out seconds apart is one ask; two clock times a minute apart are two', () => {
  const at = (s: string) => new Date(s);
  assert.equal(sameDue(at('2026-12-25T04:32:50Z'), at('2026-12-25T04:32:58Z')), true);
  assert.equal(sameDue(at('2026-12-25T04:32:00Z'), at('2026-12-25T04:32:58Z')), true);
  assert.equal(sameDue(at('2026-12-25T04:32:00Z'), at('2026-12-25T04:33:00Z')), false);
  assert.equal(sameDue(at('2026-12-25T04:32:50Z'), at('2026-12-25T04:35:00Z')), false);
});

test('RIM-9: the span counts from when he asked, not from when the model got to it', () => {
  const asked = new Date(NOW.getTime() - 9_000);
  const one = (min: number, from: Date) => extractReminders(line({ in_minutes: min, repeat: 'none', text: 'tea' }), TZ, NOW, from).requests[0]!.at.getTime() - NOW.getTime();
  assert.equal(one(2, asked), 111_000);
  // Already over by the time the model got to it: due now, never refused and never in the past.
  assert.equal(one(1, new Date(NOW.getTime() - 90_000)), 0);
});

async function clockwork(fail = 0) {
  let t = NOW;
  const store = new Store(':memory:');
  const channel = new FakeChannel();
  const send = channel.send.bind(channel);
  let left = fail;
  let calls = 0;
  channel.send = async (m) => {
    calls++;
    await new Promise((r) => setTimeout(r, 5));
    if (left-- > 0) throw new Error('down');
    return send(m);
  };
  store.setOwner('telegram', '1', NOW);
  store.setKv('brief_time', 'off');
  return { store, scheduler: new Scheduler(store, channel, TZ, () => t), plus: (ms: number) => void (t = new Date(t.getTime() + ms)), count: () => channel.sent.length, calls: () => calls };
}

test('RIM-10: it goes out in the second it is due, and only once when the 20 s tick runs beside it', async () => {
  const s = await clockwork();
  s.store.addJob(new Date(NOW.getTime() + 5_000), 'none', 'tea', false);
  s.plus(4_999);
  await s.scheduler.onTheDot();
  assert.equal(s.count(), 0);
  s.plus(1);
  await Promise.all([s.scheduler.onTheDot(), s.scheduler.tick(), s.scheduler.onTheDot()]);
  assert.equal(s.count(), 1);
  assert.equal(s.store.pendingJobs().length, 0);
});

test('RIM-11: a send that failed is tried again by the 20 s tick, not every second', async () => {
  const s = await clockwork(1);
  s.store.addJob(NOW, 'daily', 'tea', false);
  for (let i = 0; i < 5; i++) {
    await s.scheduler.onTheDot();
    s.plus(1_000);
  }
  assert.equal(s.calls(), 1);
  await s.scheduler.tick();
  assert.equal(s.count(), 1);
  await s.scheduler.onTheDot();
  assert.equal(s.count(), 1);
});

test('RIM-12: one he cancels while another is being sent does not go out', async () => {
  const s = await clockwork();
  s.store.addJob(NOW, 'none', 'first', false);
  s.store.addJob(NOW, 'none', 'second', false);
  const pass = s.scheduler.onTheDot();
  s.store.deleteJob(s.store.pendingJobs().find((j) => j.text === 'second')!.id);
  await pass;
  assert.equal(s.count(), 1);
});

test('RIM-13: a new one coming due does not send the failed one again before the tick', async () => {
  const s = await clockwork(1);
  s.store.addJob(NOW, 'none', 'failed', false);
  await s.scheduler.onTheDot();
  s.plus(1_000);
  s.store.addJob(new Date(NOW.getTime() + 1_000), 'none', 'new', false);
  await s.scheduler.onTheDot();
  assert.equal(s.calls(), 2);
  assert.deepEqual(s.store.pendingJobs().map((j) => j.text), ['failed']);
});
