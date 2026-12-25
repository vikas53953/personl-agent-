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
import { TelegramAdapter } from '../../src/channels/telegram.js';
import { Approvals } from '../../src/actions/approvals.js';
import { Executors, type ExecResult } from '../../src/actions/execute.js';
import { FakeChannel, tapMsg } from './helpers.js';
import type { InboundMessage } from '../../src/types.js';

// JIG-117: the owner's bot stood still for 43 s because its database file was held by his PC, once at a plain read.
// The file is held here for real: another connection takes SQLite's exclusive lock, which stops reads and writes alike.

const T0 = new Date('2026-12-25T14:42:30Z');
const later = (s: number): Date => new Date(T0.getTime() + s * 1000);

function folder(t: { after(f: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'aside-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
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
  assert.ok(notes.some((l) => /cannot be written now/.test(l)) && notes.some((l) => /a save took \d{4,} ms/.test(l)));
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
setInterval(() => { i++; s.together(() => { s.setKv('one', String(i)); s.setKv('two', String(i)); }); if (i === 20) process.stdout.write('ready'); }, 5);`,
  );
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', pathToFileURL(script).pathname.replace(/^\/(\w:)/, '$1'), path]);
  await new Promise((r) => child.stdout.once('data', r));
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
