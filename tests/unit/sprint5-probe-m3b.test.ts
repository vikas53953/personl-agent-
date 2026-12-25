import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import { BOUNCE_CHECKS_MS, Receipts } from '../../src/receipts.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeGoogle, type FakeMail } from './google-fake.js';

// Independent checker "b", Sprint 5 milestone 3 (honest receipts, CR-10): behaviour, timing, reliability. Each probe
// FAILS on the code as built and shows one defect, unless marked "doubt closed". Scripted brain, stand-in Google, a clock
// the test moves (the PC's clock; a stand-in mail's `at` is Google's own time).

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-10T09:30:00Z'); // Thu 10 Dec 2026, 3:00 pm IST
const MIN = 60_000;
const HOUR = 60 * MIN;
const MAIL = { to: ['asha@example.test'], subject: 'Audit dates', body: 'Hi Asha,\n18 Dec is final.\nRegards' };
const SEND = (o: unknown = MAIL) => `[[SEND_MAIL ${JSON.stringify(o)}]]`;
const at = (ms: number) => new Date(T0.getTime() + ms);
const GMAIL_DAEMON = 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>';
// Corrected by the fixer, in the open (lead decision 1: a notice counts only in the sent mail's Gmail thread). Gmail
// puts its own notice in the thread of the mail it is about; the stand-in now has threads (a sent mail's is
// `thr-sent-{n}`), so each notice here sits in the thread of the first mail sent, as Gmail would put it. Assertions unchanged.
const notice = (id: string, when: Date, snippet: string, subject = 'Delivery Status Notification (Failure)', threadId = 'thr-sent-1'): FakeMail => ({
  id,
  from: GMAIL_DAEMON,
  subject,
  at: when.toISOString(),
  snippet,
  threadId,
});
const NOT_FOUND = (to: string) => `Address not found Your message wasn't delivered to ${to} because the address couldn't be found, or is unable to receive mail.`;
const CORRECTION = /^Correction: /;

async function setup(o: { path?: string } = {}) {
  let now = T0;
  const clock = { set: (d: Date) => (now = d), now: () => now };
  const store = new Store(o.path ?? ':memory:');
  store.setKv('brief_time', 'off');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const channel = new FakeChannel();
  const g = new FakeGoogle();
  const google = new GoogleAuth(store, 'test-client-id', 'test-client-secret', g.fetch, clock.now);
  const receipts = new Receipts(store, TZ, clock.now, google);
  const app = new App(store, brain, channel, clock.now, { timeZone: TZ, google, receipts });
  await app.start();
  const scheduler = new Scheduler(store, channel, TZ, clock.now, google, undefined, {}, undefined, undefined, receipts);
  if (!store.getOwner('telegram')) {
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
    await app.enqueue(msg(OWNER, '/connect google'));
    const reply = channel.sent.at(-1)!.text;
    const state = new URL(/https:\/\/accounts\.google\.com\S+/.exec(reply)![0]).searchParams.get('state');
    await app.enqueue(msg(OWNER, `${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef`));
    assert.ok(google.connected());
  }
  const approve = async (reply: string) => {
    brain.script.push(reply);
    const before = channel.sent.length;
    await app.enqueue(msg(OWNER, 'mail kar do'));
    const card = channel.sent.slice(before).some((m) => m.buttons?.length) ? channel.lastCard() : undefined;
    assert.ok(card, 'no card was made');
    await channel.tap(card.id, 'approve', OWNER);
    return channel.edits.at(-1)!.text;
  };
  const tickAt = async (t: Date) => {
    clock.set(t);
    const before = channel.sent.length;
    await scheduler.tick();
    await receipts.idle();
    await scheduler.tick();
    return channel.sent.slice(before).map((m) => m.text);
  };
  const corrections = () => channel.sent.filter((m) => CORRECTION.test(m.text)).map((m) => m.text);
  return { store, brain, channel, g, google, receipts, app, scheduler, clock, approve, tickAt, corrections };
}

test('RB1 (S5-R2, R2-a/R2-b): a delay notice ("temporary problem, Gmail will retry") is not a delivery failure: no "It did not arrive."', async () => {
  const s = await setup();
  await s.approve(SEND());
  // Gmail's own delay notice: same sender, the address in the preview, but the mail is still being tried and may arrive.
  s.g.mails = [
    notice(
      'delay1',
      at(MIN),
      "Delivery incomplete There was a temporary problem delivering your message to asha@example.test. Gmail will retry for 47 more hours. You'll be notified if the delivery fails permanently.",
      'Delivery Status Notification (Delay)',
    ),
  ];
  const out: string[] = [];
  for (const ms of BOUNCE_CHECKS_MS) out.push(...(await s.tickAt(at(ms))));
  assert.deepEqual(out, [], 'the app told him, as fact, that a mail Gmail is still retrying did not arrive');
});

test('RB2 (S5-R2, R2-a): "arrived after the send" is judged on Google\'s clock, not the PC\'s: a PC clock 3 minutes fast does not hide a bounce', async () => {
  const s = await setup();
  // The PC says 3:00 pm; Google's clock says 2:57 pm. Gmail's notice comes 30 s after the send by Google's clock.
  await s.approve(SEND());
  s.g.mails = [notice('b1', at(-3 * MIN + 30_000), NOT_FOUND('asha@example.test'))];
  const out: string[] = [];
  for (const ms of BOUNCE_CHECKS_MS) out.push(...(await s.tickAt(at(ms))));
  assert.equal(out.filter((t) => CORRECTION.test(t)).length, 1, 'a real bounce was never told because the PC clock ran ahead of Google\'s');
});

test('RB3 (S5-R2, R2-f): one failure notice gives at most one correction, also when two mails went to that address before it came', async () => {
  const s = await setup();
  await s.approve(SEND());
  s.clock.set(at(MIN));
  await s.approve(SEND({ ...MAIL, subject: 'Agenda' }));
  // One notice (for one of the two mails), after both sends.
  s.g.mails = [notice('b1', at(90_000), NOT_FOUND('asha@example.test'))];
  for (const ms of BOUNCE_CHECKS_MS) await s.tickAt(at(ms + MIN));
  assert.equal(s.corrections().length, 1, JSON.stringify(s.corrections()));
});

test('RB4 (S5-R2/R3, R2-c): a last check that failed (Google down a few minutes at 24 h) is made again once Google is back, so a bounce from hour 7 is told', async () => {
  const s = await setup();
  await s.approve(SEND());
  for (const ms of BOUNCE_CHECKS_MS.slice(0, 4)) assert.deepEqual(await s.tickAt(at(ms)), []);
  s.g.mails = [notice('b1', at(7 * HOUR), NOT_FOUND('asha@example.test'))]; // a remote server gave up after 7 hours of retries
  s.g.apiStatus = 503;
  await s.tickAt(at(24 * HOUR));
  s.g.apiStatus = 200;
  // Corrected by the fixer, in the open (lead decision 5): a failed last check is tried again each hour, at most six
  // more times, so the try after Google is back comes an hour later, not ten minutes later.
  await s.tickAt(at(24 * HOUR + 10 * MIN));
  await s.tickAt(at(25 * HOUR));
  assert.equal(s.corrections().length, 1, 'the bounce is lost for good because the one failed check at 24 h counted as made');
});

test('RB5 (S5-R2, R2-a): more than ten newer notices about other addresses (his other mails, backscatter) do not hide the one naming this mail\'s address', async () => {
  const s = await setup();
  // Corrected by the fixer, in the open: the stand-in answers a search as Gmail would (only what its words find), so
  // the search the check sends is what decides; before, it listed every mail whatever was asked.
  s.g.honourQuery = true;
  await s.approve(SEND());
  // Gmail lists newest first: eleven notices about other addresses came after the one about asha.
  const others = Array.from({ length: 11 }, (_, i) => notice(`o${i}`, at(110_000 - i * 1000), NOT_FOUND(`nobody${i}@example.test`)));
  s.g.mails = [...others, notice('b1', at(20_000), NOT_FOUND('asha@example.test'))];
  const out = await s.tickAt(at(2 * MIN));
  assert.equal(out.filter((t) => CORRECTION.test(t)).length, 1, 'only the ten newest notices were looked at');
});

test('RB6 doubt closed (S5-R2, W9): bot off from minute 1 to hour 25, notice at minute 5: one check at start, the correction is told once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-m3b-'));
  try {
    const path = join(dir, 'agent.db');
    const a = await setup({ path });
    await a.approve(SEND());
    await a.tickAt(at(MIN));
    a.store.close();
    const b = await setup({ path });
    b.g.mails = [notice('b1', at(5 * MIN), NOT_FOUND('asha@example.test'))];
    const out = await b.tickAt(at(25 * HOUR)); // 4:00 pm IST next day, not night
    assert.deepEqual(out, ['Correction: my mail to asha@example.test at Thu 10 Dec, 3:00 pm came back undelivered. It did not arrive.']);
    assert.deepEqual(await b.tickAt(at(26 * HOUR)), []);
    b.store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RB7 doubt closed (S5-R2, R2-e): found at 23:00, a restart during the night hold, sent once at 07:00', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'probe-m3b-'));
  try {
    const path = join(dir, 'agent.db');
    const a = await setup({ path });
    a.clock.set(new Date('2026-12-10T17:28:00Z')); // 10:58 pm IST
    await a.approve(SEND());
    a.g.mails = [notice('b1', new Date('2026-12-10T17:29:00Z'), NOT_FOUND('asha@example.test'))];
    assert.deepEqual(await a.tickAt(new Date('2026-12-10T17:30:00Z')), [], '11:00 pm: held');
    a.store.close();
    const b = await setup({ path });
    b.g.mails = a.g.mails;
    assert.deepEqual(await b.tickAt(new Date('2026-12-11T01:29:00Z')), [], '6:59 am: held');
    assert.equal((await b.tickAt(new Date('2026-12-11T01:30:00Z'))).filter((t) => CORRECTION.test(t)).length, 1, '7:00 am: once');
    assert.deepEqual(await b.tickAt(new Date('2026-12-11T02:30:00Z')), []);
    b.store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
