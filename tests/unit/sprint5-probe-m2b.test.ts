import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Scheduler } from '../../src/scheduler.js';
import { FEEL_ON, type Feel } from '../../src/feel.js';
import { GoogleAuth, REDIRECT } from '../../src/google/oauth.js';
import { Friend } from '../../src/followups.js';
import { Watchers } from '../../src/watchers.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { Brain, BrainOptions, BrainReply, ChatTurn, InboundMessage, WebReader, WebResult } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';
import { FakeGoogle, type FakeMail } from './google-fake.js';

// Sprint 5, milestone 2 (watchers, CR-9): break-it probes of checker B (behaviour, timing, reliability).
// Each WB probe fails on the code as built and should pass once the defect is fixed. The three marked
// "doubt closed" pass: they are kept as proof of what was attacked and held.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const ist = (day: number, hm: string) => new Date(`2026-12-${String(day).padStart(2, '0')}T${hm}:00+05:30`);
const T0 = ist(16, '14:00'); // Wed 16 Dec 2026, 2:00 pm IST
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIVE: Feel = { ...FEEL_ON, burstMs: 0, bubbleMs: 0 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PHONE = { kind: 'web', look: ['phone x price india'], tell_if: 'the price of Phone X drops below 50,000' };
const SHARMA = { kind: 'mail', look: ['from:sharma invoice'], tell_if: 'Sharma ji replies about the invoice' };
const REPLIED = 'Sharma ji replied about the invoice: payment goes out Friday.';

const page = (price: string) =>
  [`Phone X costs Rs ${price} at Shop Example today.`, 'Facts:', `- Phone X price Rs ${price} | as of 16 Dec 2026 | https://shop.example.com/phone-x`, 'Sources: Shop Example (https://shop.example.com/phone-x)'].join('\n');
const NO = (note = '54,999 on 16 Dec') => `HAPPENED: no\nNOTE: ${note}`;
const YES = (line = 'Phone X dropped to 48,999 at Shop Example.', note = '48,999 on 16 Dec') => `HAPPENED: yes\nLINE: ${line}\nNOTE: ${note}\nWAITS: state`;
const mail = (id: string, at: Date, subject = 'Re: Invoice 1182', snippet = 'Payment goes out Friday.'): FakeMail => ({ id, from: 'Sharma <sharma@example.test>', subject, at: at.toISOString(), snippet });
const event = (id: string, title: string, start: string, end: string, more: Record<string, unknown> = {}) => ({ id, summary: title, start: { dateTime: `${start}:00+05:30` }, end: { dateTime: `${end}:00+05:30` }, ...more });

class FakeReader implements WebReader {
  queries: string[] = [];
  results: string[] = [];
  hang = false;
  delayMs = 0;
  async search(query: string, signal?: AbortSignal): Promise<WebResult> {
    this.queries.push(query);
    if (this.hang) await new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('stopped'))));
    if (this.delayMs) await sleep(this.delayMs);
    return { text: this.results.shift() ?? page('54,999') };
  }
}

class Judge implements Brain {
  calls: { note: string | undefined }[] = [];
  script: string[] = [];
  async run(): Promise<BrainReply> {
    return { text: 'ran with tools', model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
  async reply(_history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    this.calls.push({ note: opts.note });
    return { text: this.script.shift() ?? NO(), model: 'fake-judge', inputTokens: 1, outputTokens: 1 };
  }
}

type Step = (call: ToolCall) => Promise<string>;
class FakeHands implements HandsRunner {
  steps: Step[] = [];
  async run(_history: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
    const step = this.steps.shift() ?? (async () => 'ok');
    return { text: await step(opts.call), model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}

/** The text-only brain of the app: it answers the own-words check with YES. */
class CheckBrain extends FakeBrain {
  override async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    if (opts.note?.includes('Answer with one word, YES or NO')) return { text: 'YES', model: 'fake', inputTokens: 1, outputTokens: 1 };
    return super.reply(history, opts);
  }
}

async function setup(o: { google?: boolean; friend?: boolean; path?: string } = {}) {
  const clock = { t: T0 };
  const now = () => clock.t;
  const store = new Store(o.path ?? ':memory:');
  store.setKv('brief_time', 'off');
  const brain = new CheckBrain();
  brain.delayMs = 1;
  const hands = new FakeHands();
  const judge = new Judge();
  const reader = new FakeReader();
  const channel = new FakeChannel();
  const g = new FakeGoogle();
  const google = o.google ? new GoogleAuth(store, 'test-client-id', 'test-client-secret', g.fetch, now) : undefined;
  const opts = { reader, ...(google ? { google } : {}), readerMs: 2000, modelMs: 2000 };
  const watchers = new Watchers(store, TZ, now, judge, opts);
  const friend = o.friend ? new Friend(store, TZ, now) : undefined;
  const app = new App(store, brain, channel, now, { timeZone: TZ, feel: LIVE, hands, earlyCheck: false, reader, watchers, ...(google ? { google } : {}), ...(friend ? { friend, leftOpen: true } : {}) });
  const scheduler = new Scheduler(store, channel, TZ, now, undefined, undefined, {}, friend, watchers);
  await app.start();
  let ids = 7000;
  const say = async (text: string, more: Partial<InboundMessage> = {}) => {
    const before = channel.sent.length;
    await app.enqueue({ ...msg(OWNER, text), at: clock.t, messageId: String(++ids), ...more });
    await app.idle();
    await watchers.idle();
    return channel.sent.slice(before).map((m) => m.text);
  };
  if (!store.getOwner('telegram')) {
    const code = app.gate.newPairingCode();
    await say('/start');
    await say(code);
  }
  if (google) {
    const reply = (await say('/connect google')).at(-1)!;
    const state = new URL(/https:\/\/accounts\.google\.com\S+/.exec(reply)![0]).searchParams.get('state');
    await say(`${REDIRECT}?state=${state}&code=4/FAKE-CODE-abcdef`);
    assert.ok(google.connected());
  }
  /** The scheduler as it runs in life: a tick starts what is due, the checks finish off to the side, the next tick sends what is ready. */
  const tickAt = async (at: Date) => {
    const before = channel.sent.length;
    clock.t = at;
    await scheduler.tick();
    await watchers.idle();
    await scheduler.tick();
    return channel.sent.slice(before).map((m) => m.text);
  };
  /** A watcher made by his own words (the check says YES). Its first check is over. */
  const watch = async (args: Record<string, unknown> = PHONE, text = 'tell me if the phone drops below 50k') => {
    let out = '';
    hands.steps.push(async (call) => {
      out = await call('watch', args).catch((e: unknown) => `REFUSED: ${e instanceof Error ? e.message : ''}`);
      return 'on it';
    });
    await say(text);
    assert.match(out, /^Watching\./, out);
    return store.watchers().at(-1)!;
  };
  return { clock, now, store, judge, reader, channel, g, google, watchers, opts, scheduler, say, tickAt, watch };
}

// ---------- findings ----------

test('WB1 (S5-W6, S5-W4): the hours before the days run out are checked before "Nothing in n days" is said', async () => {
  // Every 24 hours for 1 day, both inside S5-W1's limits. The reply comes at hour 12. A check is due only when
  // now < until, so the one at hour 24 is never made, and he is told "Nothing in 1 day" over a reply nobody read.
  // The same holds for the last every_hours of any watcher, and a web watcher like this one only ever takes its first note.
  const s = await setup({ google: true });
  await s.watch({ ...SHARMA, every_hours: 24, days: 1 }, 'tell me when sharma ji replies about the invoice');
  s.g.mails = [mail('m1', new Date(T0.getTime() + 12 * HOUR))];
  s.judge.script.push(YES(REPLIED, 'replied 17 Dec'));
  const out = [...(await s.tickAt(new Date(T0.getTime() + DAY))), ...(await s.tickAt(new Date(T0.getTime() + DAY + MIN))), ...(await s.tickAt(new Date(T0.getTime() + DAY + 2 * MIN)))];
  assert.ok(s.judge.calls.length >= 1, `the reply that came in on its day was never read; he got ${JSON.stringify(out)}`);
  assert.ok(!out.some((t) => t.startsWith('Stopped watching')), `"Nothing in 1 day" although the reply came: ${JSON.stringify(out)}`);
  assert.deepEqual(out, [REPLIED]);
});

test('WB2 (S5-W5, S5-W6): a check still running when the days run out counts: what it found is told, not "Nothing in n days"', async () => {
  const s = await setup();
  await s.watch({ ...PHONE, days: 1 });
  for (let h = 3; h <= 18; h += 3) assert.deepEqual(await s.tickAt(new Date(T0.getTime() + h * HOUR)), []);
  // The last check starts ten seconds before the day is over and takes a moment (in life up to 220 seconds).
  s.reader.delayMs = 40;
  s.reader.results.push(page('48,999'));
  s.judge.script.push(YES());
  const before = s.channel.sent.length;
  s.clock.t = new Date(T0.getTime() + DAY - 10_000);
  await s.scheduler.tick();
  await sleep(5);
  assert.equal(s.reader.queries.length, 8, 'the last check is in flight');
  s.clock.t = new Date(T0.getTime() + DAY + 10_000);
  await s.scheduler.tick(); // the next tick, 20 seconds on: the day is over while the check still runs
  await s.watchers.idle();
  await s.scheduler.tick();
  s.clock.t = new Date(T0.getTime() + DAY + 30_000);
  await s.scheduler.tick();
  const out = s.channel.sent.slice(before).map((m) => m.text);
  assert.ok(!out.some((t) => t.startsWith('Stopped watching')), `it happened, and he is told nothing happened: ${JSON.stringify(out)}`);
  assert.equal(out[0], 'Phone X dropped to 48,999 at Shop Example.');
});

test('WB3 (S5-W9): a check given up at shutdown is made at the next start, not one whole interval later', async () => {
  // src/main.ts says of watchers.stop(): "it runs again after the next start". The check wrote its start time
  // before it read anything, so after the restart nothing is due for every_hours more (up to a day). /stop does the same.
  const s = await setup();
  await s.watch();
  assert.equal(s.reader.queries.length, 1);
  s.reader.hang = true;
  s.clock.t = new Date(T0.getTime() + 3 * HOUR);
  await s.scheduler.tick();
  await sleep(5);
  assert.equal(s.reader.queries.length, 2, 'the check is in flight');
  s.watchers.stop(); // shutdown, as src/main.ts does it
  await s.watchers.idle();
  assert.equal(s.store.watchers()[0]!.fails, 0);
  // The bot starts again a minute later, on the same file.
  s.reader.hang = false;
  const again = new Watchers(s.store, TZ, s.now, s.judge, s.opts);
  s.clock.t = new Date(T0.getTime() + 3 * HOUR + MIN);
  await again.tick(s.clock.t, async () => undefined);
  await again.idle();
  assert.equal(s.reader.queries.length, 3, 'the check that was given up did not run at the start');
});

test('WB4 (S5-W4): a reply first seen in a check whose judge answer was out of shape is judged again, not lost for good', async () => {
  const s = await setup({ google: true });
  await s.watch(SHARMA, 'tell me when sharma ji replies about the invoice');
  s.g.mails = [mail('m1', new Date(T0.getTime() + HOUR))];
  // One stray line before the shape: read as "not happened" (W4-e). The pointer still moves past the mail.
  s.judge.script.push(`Here is my answer.\n${YES(REPLIED)}`);
  assert.deepEqual(await s.tickAt(new Date(T0.getTime() + 3 * HOUR)), []);
  s.judge.script.push(YES(REPLIED, 'replied 16 Dec'));
  const out = await s.tickAt(new Date(T0.getTime() + 6 * HOUR));
  assert.equal(s.judge.calls.length, 2, 'the mail was never put in front of the judge again');
  assert.deepEqual(out, [REPLIED]);
});

test('WB5 (S5-W4): a mail Google stamped a few minutes before the last check, but did not list then, is still judged', async () => {
  // After a check with no new mail the pointer is this PC's clock minus two minutes. A PC clock a few minutes
  // ahead of Google's, or a mail Gmail lists late, puts a real reply behind the pointer: it is never read.
  // (The same when the check did find another mail: the pointer is that mail's time, with no margin at all.)
  const s = await setup({ google: true });
  await s.watch(SHARMA, 'tell me when sharma ji replies about the invoice');
  assert.deepEqual(await s.tickAt(new Date(T0.getTime() + 3 * HOUR)), []);
  s.g.mails = [mail('m1', new Date(T0.getTime() + 3 * HOUR - 3 * MIN))];
  s.judge.script.push(YES(REPLIED, 'replied 16 Dec'));
  const out = await s.tickAt(new Date(T0.getTime() + 6 * HOUR));
  assert.equal(s.judge.calls.length, 1, 'the mail was never put in front of the judge');
  assert.deepEqual(out, [REPLIED]);
});

test('WB6 (S5-W4): with more than ten new matching mails, the older ones are judged too', async () => {
  // Gmail lists newest first and a check reads ten. The pointer then jumps to the newest, so the rest is never read.
  const s = await setup({ google: true });
  await s.watch({ ...SHARMA, look: ['invoice'] }, 'tell me when sharma ji replies about the invoice');
  const newer = Array.from({ length: 11 }, (_, i) => mail(`n${i}`, new Date(T0.getTime() + 2 * HOUR + (11 - i) * MIN), `Invoice digest ${i}`, 'A list of open invoices.'));
  s.g.mails = [...newer, mail('awaited', new Date(T0.getTime() + HOUR), 'Re: Invoice AWAITED-REPLY')];
  await s.tickAt(new Date(T0.getTime() + 3 * HOUR));
  await s.tickAt(new Date(T0.getTime() + 6 * HOUR));
  assert.ok(s.judge.calls.some((c) => c.note?.includes('AWAITED-REPLY')), 'the reply he waits for was never put in front of the judge');
});

test('WB7 (S5-W7): "last checked" is when the check was made, not the time of a mail it found', async () => {
  const s = await setup({ google: true });
  await s.watch(SHARMA, 'tell me when sharma ji replies about the invoice');
  s.g.mails = [mail('m1', new Date(T0.getTime() + HOUR), 'Invoice reminder', 'Not the reply.')];
  s.judge.script.push(NO('one reminder mail, no reply, 16 Dec'));
  assert.deepEqual(await s.tickAt(new Date(T0.getTime() + 3 * HOUR)), []);
  // Checked at 5:00 pm. The list (and the brain's context, and "I could not check ... since") say 3:00 pm, the mail's time.
  assert.match((await s.say('/watchers'))[0]!, /Last checked: Wed 16 Dec, 5:00 pm IST\./);
  // A check that found no mail is shown two minutes early (7:58 pm).
  assert.deepEqual(await s.tickAt(new Date(T0.getTime() + 6 * HOUR)), []);
  assert.match((await s.say('/watchers'))[0]!, /Last checked: Wed 16 Dec, 8:00 pm IST\./);
});

test('WB8 (S5-W8): no heads-up for an overlap that is already over when the line may go out', async () => {
  // Found at 6:30 am (or the evening before), held for the 09:00 window, sent at 09:00 as it was found: both events ended by 8:30.
  const s = await setup({ google: true });
  s.g.events = [event('e1', 'Early call', '2026-12-17T07:00', '2026-12-17T08:00'), event('e2', 'School run', '2026-12-17T07:30', '2026-12-17T08:30')];
  assert.deepEqual(await s.tickAt(ist(17, '06:30')), [], 'before 09:00 nothing goes out');
  assert.deepEqual(await s.tickAt(ist(17, '09:00')), [], 'the overlap was from 7:30 to 8:00: a heads-up at 9:00 is none');
});

test('WB9 (S5-W8): two repeating events that overlap every day get one heads-up for the pair, not two lines every day', async () => {
  // Google gives each day's instance its own id, so each day is a new "pair": the day's two lines go to the
  // same standing overlap, day after day.
  const s = await setup({ google: true });
  s.g.events = [17, 18, 19, 20, 21].flatMap((d) => [
    event(`lunch_202612${d}T073000Z`, 'Lunch', `2026-12-${d}T13:00`, `2026-12-${d}T14:00`, { recurringEventId: 'lunch' }),
    event(`focus_202612${d}T080000Z`, 'Focus block', `2026-12-${d}T13:30`, `2026-12-${d}T15:00`, { recurringEventId: 'focus' }),
  ]);
  const out = [...(await s.tickAt(T0)), ...(await s.tickAt(ist(17, '10:00'))), ...(await s.tickAt(ist(18, '10:00')))];
  assert.equal(out.filter((t) => t.startsWith('Heads-up')).length, 1, JSON.stringify(out));
});

// ---------- doubts closed (these pass) ----------

test('doubt closed (S5-W5, S5-W9): an alert found before a restart is sent once after it, with no second judge call; a failed send is tried again, and /watchers cancel during a check means no alert', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-probe-b-'));
  const path = join(dir, 'agent.sqlite');
  try {
    const s = await setup({ path });
    await s.watch();
    s.reader.results.push(page('48,999'));
    s.judge.script.push(YES());
    // Found at 23:00: held. The bot is restarted in the night.
    assert.deepEqual(await s.tickAt(ist(16, '23:00')), []);
    assert.equal(s.store.watchers()[0]!.status, 'alert');
    s.store.close();
    const t = await setup({ path });
    assert.deepEqual(await t.tickAt(ist(17, '06:00')), []);
    // 07:00, and the chat app is down for one tick.
    const send = t.channel.send.bind(t.channel);
    t.channel.send = async () => {
      throw new Error('telegram down');
    };
    assert.deepEqual(await t.tickAt(ist(17, '07:00')), []);
    assert.equal(t.store.watchers()[0]!.status, 'alert', 'the line stays');
    t.channel.send = send;
    const out = await t.tickAt(ist(17, '07:01'));
    assert.equal(out[0], 'Phone X dropped to 48,999 at Shop Example.');
    assert.deepEqual(await t.tickAt(ist(17, '07:02')), [], 'once');
    assert.equal(t.judge.calls.length, 0, 'no judge call after the restart');
    assert.equal(t.reader.queries.length, 0, 'and no search');

    // /watchers cancel while that watcher's check runs: what the check finds is dropped.
    const w = await t.watch({ ...PHONE, tell_if: 'another thing happens' }, 'watch another thing');
    t.reader.delayMs = 40;
    t.judge.script.push(YES('Another thing happened.'));
    t.clock.t = new Date(ist(17, '07:02').getTime() + 3 * HOUR);
    await t.scheduler.tick();
    await sleep(5);
    assert.deepEqual(await t.say('/watchers cancel 1'), ['Stopped watching: another thing happens.']);
    assert.deepEqual(await t.tickAt(new Date(t.clock.t.getTime() + MIN)), []);
    assert.equal(t.store.getWatcher(w.id), undefined);
    t.store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('doubt closed (S5-F4 beside S5-W5): /followups off does not silence a watcher he asked for, and an alert goes out even right after his message', async () => {
  const s = await setup({ friend: true });
  await s.watch();
  assert.match((await s.say('/followups off')).join('\n'), /off/i);
  s.reader.results.push(page('48,999'));
  s.judge.script.push(YES());
  s.clock.t = new Date(T0.getTime() + 3 * HOUR - 30_000);
  await s.say('hello'); // 30 seconds before the check: the two-minute rule of follow-ups is not applied to alerts
  const out = await s.tickAt(new Date(T0.getTime() + 3 * HOUR));
  assert.equal(out[0], 'Phone X dropped to 48,999 at Shop Example.');
  assert.equal(s.store.getKv('friend_last_sent'), undefined, 'not counted as a line of the follow-up kind');
});

test('doubt closed (S5-W3): a database file with the earlier proposals table, pending cards in it, is rebuilt once and keeps every row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'watch-probe-db-'));
  const path = join(dir, 'agent.sqlite');
  try {
    const old = new DatabaseSync(path);
    // The table exactly as the version before wrote it.
    old.exec(`CREATE TABLE IF NOT EXISTS proposals (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('mail','event','reminder')),
  payload    TEXT NOT NULL,
  hash       TEXT NOT NULL,
  tainted    INTEGER NOT NULL DEFAULT 0,
  created    TEXT NOT NULL,
  expires    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending','executing','sent','cancelled','expired','replaced','failed','unknown')),
  channel    TEXT NOT NULL,
  chat       TEXT NOT NULL,
  turn       TEXT NOT NULL,
  card       TEXT NOT NULL,
  message_id TEXT
);`);
    const put = old.prepare('INSERT INTO proposals (id, kind, payload, hash, tainted, created, expires, status, channel, chat, turn, card, message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const kinds = ['mail', 'event', 'reminder'] as const;
    const statuses = ['pending', 'executing', 'sent', 'cancelled', 'expired', 'replaced', 'failed', 'unknown'] as const;
    let n = 0;
    for (const kind of kinds) for (const status of statuses) put.run(`card${String(++n).padStart(12, '0')}`, kind, `{"n":${n}}`, `h${n}`, n % 2, T0.toISOString(), new Date(T0.getTime() + HOUR).toISOString(), status, 'telegram', OWNER, `t${n}`, `Card ${n}`, n % 3 === 0 ? null : String(n));
    const before = old.prepare('SELECT * FROM proposals ORDER BY id').all();
    old.close();
    for (let start = 1; start <= 3; start++) {
      const store = new Store(path);
      store.close();
      const db = new DatabaseSync(path);
      assert.deepEqual(db.prepare('SELECT * FROM proposals ORDER BY id').all(), before, `start ${start}: every card as it was`);
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
      assert.ok(!tables.includes('proposals_before_watch'), 'no table left over');
      db.close();
    }
    const store = new Store(path);
    assert.equal(store.proposalsWith('pending').length, 3, 'the pending cards are still pending');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
