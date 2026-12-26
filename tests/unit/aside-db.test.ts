import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Store } from '../../src/store.js';
import { ApartStops } from '../../src/aside-db.js';
import { Scheduler } from '../../src/scheduler.js';
import { aboutKey } from '../../src/reminder-taps.js';
import { TelegramAdapter } from '../../src/channels/telegram.js';
import { Approvals } from '../../src/actions/approvals.js';
import { Executors, type ExecResult } from '../../src/actions/execute.js';
import { App } from '../../src/app.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import { FakeBrain, FakeChannel, tapMsg } from './helpers.js';
import type { InboundMessage } from '../../src/types.js';

// JIG-117: the owner's bot stood still for 43 s because its database file was held by his PC, once at a plain read.
// The file is held here for real: another connection takes SQLite's exclusive lock, which stops reads and writes alike.

const T0 = new Date('2026-12-25T14:42:30Z');
const later = (s: number): Date => new Date(T0.getTime() + s * 1000);

/** Windows keeps a folder while a file in it is open, and the saving thread closes its file a moment after close(). Still open after 10 s = a real fault. */
async function gone(dir: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      if (i >= 50) throw e;
      await sleep(200);
    }
  }
}

function folder(t: { after(f: () => void | Promise<void>): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'aside-'));
  t.after(() => gone(dir));
  return dir;
}

/** Everything in a database file, row numbers and counters included. */
function dump(path: string): Record<string, unknown> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const out: Record<string, unknown> = { schema: db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() };
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]) out[name] = db.prepare(`SELECT ${name === 'sqlite_sequence' ? '' : 'rowid, '}* FROM ${name} ORDER BY 1`).all();
    return out;
  } finally {
    db.close();
  }
}

function hold(path: string): () => void {
  const other = new DatabaseSync(path);
  other.exec('PRAGMA busy_timeout = 5000');
  other.exec('BEGIN EXCLUSIVE');
  return () => {
    other.exec('ROLLBACK');
    other.close();
  };
}

/** A mix of everything the bot notes. */
function busyDay(s: Store, from: number, to: number): void {
  for (let i = from; i < to; i++) {
    s.addMessage('telegram', { role: i % 2 ? 'assistant' : 'user', text: `line ${i} ਸਤ ਸ੍ਰੀ ਅਕਾਲ` }, later(i));
    s.audit('job', `row ${i}`, later(i));
    s.setKv(`k${i % 7}`, `v${i}`);
    const job = s.addJob(later(3600 + i), i % 3 ? 'none' : 'daily', `thing ${i}`, false);
    if (i % 4 === 0) s.deleteJob(Number(job));
    if (i % 5 === 0) s.deleteKv(`k${i % 7}`);
    if (i % 6 === 0) assert.throws(() => s.together(() => (s.setKv('never', 'kept'), s.addMessage('telegram', { role: 'user', text: 'never kept' }, later(i)), void assert.fail('undone'))));
    if (i % 6 === 1) s.together(() => (s.setKv('both', String(i)), s.setKv('both2', String(i))));
  }
}

test('JIG-117 a: a file from before is taken over whole, and a day of notes leaves the same file as noting straight to disk', async (t) => {
  const dir = folder(t);
  const [a, b] = [join(dir, 'a.sqlite'), join(dir, 'b.sqlite')];
  const before = new Store(a);
  before.setOwner('telegram', '5', T0);
  busyDay(before, 0, 60);
  before.close();
  copyFileSync(a, b);
  const direct = new Store(a);
  const aside = new Store(b, {});
  assert.deepEqual(aside.pendingJobs(), direct.pendingJobs());
  assert.deepEqual(aside.recentMessages(100), direct.recentMessages(100));
  for (const s of [direct, aside]) {
    busyDay(s, 60, 120);
    await sleep(5);
    busyDay(s, 120, 180);
  }
  assert.deepEqual(aside.pendingJobs(), direct.pendingJobs());
  assert.equal(await aside.saved(10_000), true);
  aside.close();
  direct.close();
  assert.deepEqual(dump(b), dump(a));
  // The way back: the way of before opens the file as its own and goes on in it.
  const back = new Store(b);
  assert.equal(back.getOwner('telegram'), '5');
  busyDay(back, 180, 190);
  assert.equal(back.pendingJobs().some((j) => j.text === 'thing 189'), true);
  back.close();
});

test('JIG-117 b: while the file is held for 7 s the bot keeps moving, reads and notes; afterwards everything is on disk once', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const notes: string[] = [];
  const s = new Store(path, { note: (l) => notes.push(l) });
  busyDay(s, 0, 10);
  assert.equal(await s.saved(5000), true);
  const release = hold(path);
  let longest = 0;
  const end = performance.now() + 7000;
  for (let i = 10, last = performance.now(); performance.now() < end; i++) {
    busyDay(s, i, i + 1);
    assert.equal(s.recentMessages(1)[0]!.text, `line ${i} ਸਤ ਸ੍ਰੀ ਅਕਾਲ`);
    assert.ok(s.pendingJobs().length > 0);
    await sleep(20);
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }
  assert.ok(longest < 1000, `the longest the bot stood still: ${longest} ms`);
  assert.equal(await s.saved(100), false); // and it does not claim to be on disk
  release();
  assert.equal(await s.saved(10_000), true);
  t.diagnostic(`longest stand-still ${Math.round(longest)} ms; ${notes.join(' | ')}`);
  // Not asked: the line "cannot be written now". SQLite's own wait of 5 s takes more than these 7 s on Windows.
  assert.ok(notes.some((l) => /a save took \d{4,} ms/.test(l)));
  const seen = s.auditRows();
  s.close();
  const file = new Store(path);
  assert.deepEqual(file.auditRows(), seen);
  assert.equal(new Set(seen.map((r) => r.detail)).size, seen.length);
  file.close();
});

test('JIG-117 c: killed while the file is held, the bot finds the state of the moment before, never half of a change made in one go', async (t) => {
  const dir = folder(t);
  const path = join(dir, 'x.sqlite');
  new Store(path).close();
  const script = join(dir, 'child.mjs');
  writeFileSync(
    script,
    `import { Store } from ${JSON.stringify(new URL('../../src/store.js', import.meta.url).href)};
const s = new Store(process.argv[2], {});
let i = 0;
setInterval(() => { i++; s.together(() => { s.setKv('one', String(i)); s.setKv('two', String(i)); }); if (i === 20) void s.saved().then(() => process.stdout.write('ready')); }, 5);`,
  );
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', pathToFileURL(script).pathname.replace(/^\/(\w:)/, '$1'), path]);
  await new Promise((r, no) => (child.stdout.once('data', r), child.once('exit', () => no(new Error('the bot of this test did not start')))));
  const release = hold(path);
  await sleep(300);
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGKILL');
  await gone;
  release();
  const s = new Store(path);
  assert.ok(Number(s.getKv('one')) > 0);
  assert.equal(s.getKv('one'), s.getKv('two'));
  s.close();
});

test('JIG-117 d: a login saved by the login tool while the bot runs is seen by the bot, without a restart', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const s = new Store(path, {});
  s.audit('job', 'up');
  await s.saved(5000);
  const tool = new Store(path);
  tool.putLogin('example.in', 'u', 'sealed', T0);
  tool.close();
  for (let i = 0; i < 80 && s.logins().length === 0; i++) await sleep(100);
  assert.deepEqual(s.logins().map((l) => l.site), ['example.in']);
  assert.equal(s.deleteLogin('example.in'), true);
  assert.equal(await s.saved(5000), true);
  s.close();
});

test('JIG-117 d2: a start on an old file whose first note writes over an older one, and a login added after the tool changed them, are not taken for a difference', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const old = new Store(path);
  busyDay(old, 0, 20);
  for (const x of ['a.in', 'b.in', 'c.in']) old.putLogin(x, 'u', 'sealed', T0);
  old.close();
  const why: string[] = [];
  const s = new Store(path, { broken: (w) => why.push(w) });
  s.setKv('k1', 'again');
  assert.equal(await s.saved(5000), true);
  const tool = new Store(path);
  tool.deleteLogin('a.in');
  tool.close();
  for (let i = 0; i < 80 && s.logins().length === 3; i++) await sleep(100);
  s.putLogin('d.in', 'u', 'sealed', T0);
  s.putLogin('b.in', 'v', 'sealed', T0);
  assert.equal(await s.saved(5000), true);
  assert.deepEqual(why, []);
  const seen = s.logins();
  s.close();
  const file = new Store(path);
  assert.deepEqual(file.logins(), seen);
  file.close();
});

test('JIG-117 e: when the file and the copy differ the bot is told to stop, and nothing wrong is put in the file', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const why: string[] = [];
  const s = new Store(path, { broken: (w) => why.push(w) });
  s.setKv('a', '1');
  await s.saved(5000);
  const other = new Store(path);
  other.audit('job', 'a row the bot does not know of');
  other.close();
  s.audit('job', 'mine');
  assert.equal(await s.saved(5000), false);
  assert.deepEqual(why, ['the file and the copy in memory differ']);
  s.close();
  const file = new Store(path);
  assert.deepEqual(file.auditRows().map((r) => r.detail), ['a row the bot does not know of']);
  file.close();
});

test('JIG-117 f: Telegram is not told to forget a message before it is on disk; meanwhile new ones are still taken, each once, and answers go out', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const s = new Store(path, {});
  const real = globalThis.fetch;
  t.after(() => void (globalThis.fetch = real));
  const sent: string[] = [];
  const offsets: number[] = [];
  let there = [101];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown; signal?: AbortSignal }) => {
    const method = String(url).split('/').pop();
    const body = JSON.parse(String(init?.body ?? '{}')) as { offset?: number; timeout?: number; text?: string };
    let result: unknown = {};
    if (method === 'sendMessage') sent.push(body.text!);
    if (method === 'getUpdates') {
      offsets.push(body.offset!);
      there = there.filter((id) => id >= body.offset!);
      if (there.length === 0 && body.timeout) await sleep(50);
      result = there.map((id) => ({ update_id: id, message: { message_id: id, date: 1, text: `m${id}`, chat: { id: 5, type: 'private' }, from: { id: 5 } } }));
    }
    return { status: 200, json: async () => ({ ok: true, result }) } as Response;
  }) as typeof fetch;
  const release = hold(path);
  const got: InboundMessage[] = [];
  const tg = new TelegramAdapter('T', undefined, undefined, { saved: (ms) => s.saved(ms) });
  await tg.start(async (m) => {
    got.push(m);
    s.addMessage('telegram', { role: 'user', text: m.text }, m.at);
    await tg.send({ channel: 'telegram', to: '5', text: `answer to ${m.text}` });
  });
  await sleep(1200);
  there.push(102);
  await sleep(2500);
  assert.deepEqual(got.map((m) => m.text), ['m101', 'm102']);
  assert.deepEqual(sent, ['answer to m101', 'answer to m102']);
  assert.ok(Math.max(...offsets) < 102, `asked from ${offsets.join(', ')}`);
  assert.deepEqual(there, [101, 102]); // a bot killed now would get both again
  release();
  await sleep(1500);
  tg.stop();
  assert.equal(Math.max(...offsets), 103);
  assert.equal(got.length, 2);
  assert.equal(await s.saved(5000), true);
  s.close();
});

test('JIG-117 g: what he approved is done only once his tap is on disk, and then once', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const s = new Store(path, {});
  let runs = 0;
  const does = { kind: 'reminder' as const, run: async (): Promise<ExecResult> => (runs++, { ok: true, at: T0 }) };
  const a = new Approvals(s, new FakeChannel(), () => T0, 'Asia/Kolkata', new Executors().register(does));
  await a.proposeTurn('telegram', '5', [{ at: later(7200), repeat: 'none', text: 'pay', urgent: false }], undefined, true);
  assert.equal(await s.saved(5000), true);
  const release = hold(path);
  const tap = a.tap(tapMsg(a.open()[0]!.id, 'approve', '5'), true);
  await sleep(700);
  assert.equal(runs, 0);
  release();
  await tap;
  assert.equal(runs, 1);
  assert.equal(await s.saved(5000), true);
  s.close();
});

/** An approved reminder card with a counting action behind it, on a held file. */
async function heldCard(path: string) {
  const s = new Store(path, {});
  const channel = new FakeChannel();
  const did: string[] = [];
  const does = { kind: 'reminder' as const, run: async (): Promise<ExecResult> => (did.push('done'), s.addJob(later(7200), 'none', 'pay', false), { ok: true, at: T0 }) };
  const a = new Approvals(s, channel, () => T0, 'Asia/Kolkata', new Executors().register(does));
  await a.proposeTurn('telegram', '5', [{ at: later(7200), repeat: 'none', text: 'pay', urgent: false }], undefined, true);
  await s.saved();
  const tap = (): Promise<void> => a.tap(tapMsg(a.open()[0]!.id, 'approve', '5'), true);
  const card = (): string => channel.edits.at(-1)?.text ?? '';
  return { s, a, did, tap, card };
}

test('JIG-117 l (review 1, 2): a tap the disk cannot take is never called "not sent"; it is done when the disk is back, dropped by /stop, or let go when that took too long', async (t) => {
  const dir = folder(t);
  for (const [n, way] of ['back', 'stop', 'late'].entries()) {
    const path = join(dir, `${n}.sqlite`);
    const c = await heldCard(path);
    c.a.waits.noted = 300;
    if (way === 'late') c.a.waits.tooLate = 500;
    const release = hold(path);
    const tap = c.tap();
    await sleep(900);
    assert.match(c.card(), /Not done yet/);
    if (way === 'stop') assert.equal(await c.a.stopAll(), 1);
    release();
    await tap;
    assert.deepEqual(c.did, way === 'back' ? ['done'] : [], way);
    assert.match(c.card(), way === 'back' ? /^Reminder set/ : way === 'stop' ? /[Ss]topped/ : /Not done: my PC could not save/);
    await c.s.saved();
    c.s.close();
  }
});

test('JIG-117 p (checker 1): /stop reaches an approved action while Telegram still answers the tap, also when both come in one go after a kill', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const c = await heldCard(path);
  const slow = new FakeChannel();
  slow.ack = () => sleep(150);
  const did: string[] = [];
  const again = (s: Store): Approvals => new Approvals(s, slow, () => T0, 'Asia/Kolkata', new Executors().register({ kind: 'reminder' as const, run: async (): Promise<ExecResult> => (did.push('done'), { ok: true, at: T0 }) }));
  const id = c.a.open()[0]!.id;
  // The state after a kill in a held save: the card still waits on disk. Tap and /stop are handed over together.
  c.s.close();
  await sleep(100);
  const s = new Store(path, {});
  const a = again(s);
  const tap = a.tap(tapMsg(id, 'approve', '5'), true);
  assert.equal(await a.stopAll(), 1);
  await tap;
  assert.deepEqual(did, []);
  assert.equal(s.getProposal(id)!.status, 'cancelled');
  await s.saved();
  s.close();
});

test('JIG-117 q (checker 3): two stops over a difference within 15 minutes, and the next start saves the way of before', (t) => {
  let now = 1_000_000_000;
  const stops = new ApartStops(join(folder(t), 'db-stops.json'), () => now);
  assert.equal(stops.tooOften(), false);
  stops.note();
  assert.equal(stops.tooOften(), false);
  now += 6 * 60_000;
  stops.note();
  assert.equal(stops.tooOften(), true);
  now += 16 * 60_000;
  assert.equal(stops.tooOften(), false);
});

test('JIG-117 m (review 6): a card says "set" with a word more when that is not on disk yet', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const c = await heldCard(path);
  c.a.waits.kept = 300;
  let release = (): void => undefined;
  const add = c.s.addJob.bind(c.s);
  c.s.addJob = (...x) => ((release = hold(path)), add(...x));
  await c.tap();
  assert.match(c.card(), /^Reminder set.*slow to save this/s);
  release();
  await c.s.saved();
  c.s.close();
});

test('JIG-117 n (review 5, 7): held past the wait, a reminder goes out and says it may come once more; one he cancelled during the wait does not', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const s = new Store(path, {});
  s.setOwner('telegram', '5', T0);
  s.addJob(T0, 'none', 'pay rent', false);
  const off = s.addJob(T0, 'none', 'call bank', false);
  await s.saved();
  const release = hold(path);
  const channel = new FakeChannel();
  const tick = new Scheduler(s, channel, 'Asia/Kolkata', () => later(1)).tick();
  await sleep(1000);
  assert.equal(channel.sent.length, 0);
  s.deleteJob(Number(off));
  await tick;
  release();
  assert.deepEqual(channel.sent.map((m) => m.text), ['Reminder: pay rent\n(My PC is slow to save right now. If it restarts, this may come once more.)']);
  await s.saved();
  s.close();
});

test('JIG-117 n2 (checker, 26 Dec): a reminder set with a photo, going out while the file is held, goes once, answers its photo and leaves no key', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const s = new Store(path, {});
  s.setOwner('telegram', '5', T0);
  const id = Number(s.addJob(T0, 'none', 'claim the thing from the photo', false));
  s.setKv(aboutKey(id), '77');
  await s.saved();
  const release = hold(path);
  const channel = new FakeChannel();
  const sched = new Scheduler(s, channel, 'Asia/Kolkata', () => later(1));
  const tick = sched.tick();
  await sleep(1000);
  assert.equal(channel.sent.length, 0, 'it waits for its mark');
  await tick;
  await sched.tick();
  release();
  assert.equal(await s.saved(), true);
  await sched.tick();
  assert.equal(channel.sent.length, 1);
  assert.match(channel.sent[0]!.text, /^Reminder: claim the thing from the photo/);
  assert.equal(channel.sent[0]!.replyTo, '77');
  s.close();
  const disk = new Store(path);
  assert.equal(disk.getKv(aboutKey(id)), undefined);
  assert.equal(disk.getKv(`going:${id}`), undefined);
  assert.equal(disk.pendingJobs().length, 0);
  disk.close();
});

test('JIG-117 o (review 8, 9): the tool and the bot removing the same login do not stop the bot, and a login the tool saved while the file was reopened is seen', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const seed = new Store(path);
  seed.putLogin('a.in', 'u', 'sealed', T0);
  seed.close();
  const why: string[] = [];
  const s = new Store(path, { broken: (w) => why.push(w) });
  s.setKv('up', '1');
  await s.saved();
  const tool = new Store(path);
  tool.deleteLogin('a.in');
  assert.equal(s.deleteLogin('a.in'), true);
  assert.equal(await s.saved(5000), true);
  const release = hold(path);
  s.setKv('up', '2');
  await sleep(6500); // past one try: the file is opened afresh
  release();
  tool.putLogin('b.in', 'u', 'sealed', T0);
  tool.close();
  for (let i = 0; i < 80 && s.logins().length === 0; i++) await sleep(100);
  assert.deepEqual(s.logins().map((l) => l.site), ['b.in']);
  assert.deepEqual(why, []);
  s.close();
});

test('JIG-117 i: killed after his Approve tap with the file held, nothing was done, and the card still waits for him after the restart', async (t) => {
  const dir = folder(t);
  const path = join(dir, 'x.sqlite');
  const at = (f: string): string => JSON.stringify(new URL(`../../src/${f}`, import.meta.url).href);
  const script = join(dir, 'child.mjs');
  writeFileSync(
    script,
    `import { Store } from ${at('store.js')}; import { Approvals } from ${at('actions/approvals.js')}; import { Executors } from ${at('actions/execute.js')};
const s = new Store(process.argv[2], {}); const now = () => new Date('${T0.toISOString()}'); const say = (x) => process.stdout.write(x);
const ch = { channel: 'telegram', send: async () => '1', edit: async () => {}, ack: async () => {} };
const a = new Approvals(s, ch, now, 'Asia/Kolkata', new Executors().register({ kind: 'reminder', run: async () => (say('DONE'), { ok: true, at: now() }) }));
await a.proposeTurn('telegram', '5', [{ at: new Date('${later(7200).toISOString()}'), repeat: 'none', text: 'pay', urgent: false }], undefined, true);
await s.saved(); say('ready');
process.stdin.once('data', () => { void a.tap({ channel: 'telegram', senderId: '5', chatId: '5', text: '', at: now(), tap: { proposalId: a.open()[0].id, choice: 'approve', ackId: 'x' } }, true); say('tapped'); });
setInterval(() => {}, 1000);`,
  );
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, path]);
  let out = '';
  child.stdout.on('data', (d) => (out += String(d)));
  for (let i = 0; i < 200 && !out.includes('ready'); i++) await sleep(50);
  const release = hold(path);
  child.stdin.write('go');
  await sleep(800);
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGKILL');
  await gone;
  release();
  assert.equal(out, 'readytapped');
  const s = new Store(path);
  assert.equal(s.proposalsWith('pending').length, 1);
  s.close();
});

test('JIG-117 j: held for long, he is told once, and once when it is over; a short step stops waiting, a firm one does not', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const told: string[] = [];
  const s = new Store(path, { stuckMs: 1500, stuck: (since) => told.push(`stuck ${since instanceof Date}`), back: () => told.push('back') });
  const release = hold(path);
  s.setKv('a', '1');
  const began = performance.now();
  assert.equal(await s.savedSoon(1000), false);
  assert.ok(performance.now() - began > 900);
  assert.equal(await s.savedSoon(1000), false);
  assert.ok(performance.now() - began < 1400, 'the second step does not wait as long again');
  const firm = s.saved();
  await sleep(2500);
  assert.deepEqual(told, ['stuck true']);
  release();
  assert.equal(await firm, true);
  assert.deepEqual(told, ['stuck true', 'back']);
  s.close();
});

test('JIG-117 k: "set" is answered to the model, and said to him, only once it is on disk', async (t) => {
  const path = join(folder(t), 'x.sqlite');
  const s = new Store(path, {});
  const brain = new FakeBrain();
  const channel = new FakeChannel();
  s.setOwner('telegram', '5', T0);
  let answered = '';
  const steps: HandsRunner['run'][] = [
    async (_h, o) => (((answered = String(await o.call!('set_reminder', { at: '2026-12-26T19:00', text: 'pay rent' }))), { text: 'done, 7pm tomorrow', model: 'x', inputTokens: 0, outputTokens: 0 })),
  ];
  const hands = { run: (h, o) => steps.shift()!(h, o) } as HandsRunner;
  brain.script.push('[[REMIND {"at":"2026-12-26T19:00","text":"pay rent"}]]');
  const app = new App(s, brain, channel, () => T0, { timeZone: 'Asia/Kolkata', hands, earlyCheck: false });
  await s.saved();
  const release = hold(path);
  const one = app.enqueue({ channel: 'telegram', senderId: '5', chatId: '5', messageId: '1', at: T0, text: 'remind me tomorrow 7pm to pay rent' });
  await sleep(1000);
  assert.equal(s.pendingJobs().length, 1);
  assert.equal(answered, '');
  assert.deepEqual(channel.sent.filter((m) => /done/.test(m.text)), []);
  release();
  await one;
  await app.idle();
  assert.match(answered, /Reminder set|Done/);
  assert.doesNotMatch(answered, /not on disk/);
  await s.saved();
  s.close();
});
