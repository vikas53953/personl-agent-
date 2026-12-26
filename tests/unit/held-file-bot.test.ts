import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Store } from '../../src/store.js';

// JIG-117 with the whole bot as it is started for him: its database file is held for 8 s while he writes and a reminder comes due.
// The reminder waits up to 10 s for its mark to be on disk, so here it goes out when the file is let go.
// HELD_ASIDE=0 plays it with the way of before (it then fails: that is the freeze). No model is asked: commands and reminders only.

const MAIN = fileURLToPath(new URL('../../src/main.js', import.meta.url));

test('JIG-117 h: with its file held for 8 s the whole bot answers, reminds on time, and killed then it loses no message', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'held-'));
  const path = join(dir, 'agent.sqlite');
  const began = Date.now();
  const now = (): number => Date.now() - began;
  const sent: { at: number; text: string }[] = [];
  let there: { update_id: number }[] = [];
  let next = 100;
  let onReminder: (() => void) | undefined;
  const write = (text: string): number => {
    const id = next++;
    there.push({ update_id: id, message: { message_id: id, date: Math.floor(Date.now() / 1000), text, chat: { id: 5, type: 'private' }, from: { id: 5 } } } as { update_id: number });
    return now();
  };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const method = req.url!.split('/').pop();
      const body = (raw.startsWith('{') ? JSON.parse(raw) : {}) as { offset?: number; timeout?: number; text?: string };
      const say = (result: unknown): void => void res.end(JSON.stringify({ ok: true, result }));
      if (method === 'sendMessage') {
        if (/^Reminder/.test(body.text ?? '')) onReminder?.();
        sent.push({ at: now(), text: body.text ?? '' });
        return say({ message_id: 1000 + sent.length });
      }
      if (method !== 'getUpdates') return say(true);
      there = there.filter((u) => u.update_id >= (body.offset ?? 0));
      const end = Date.now() + Math.min(body.timeout ?? 0, 25) * 1000;
      const look = (): void => {
        if (there.length > 0 || Date.now() >= end || res.destroyed) return say(there);
        setTimeout(look, 30);
      };
      look();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const store = new Store(path);
  store.setOwner('telegram', '5', new Date());
  store.close();
  let bot: ChildProcess | undefined;
  const start = (): ChildProcess =>
    spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN], {
      cwd: dir,
      env: {
        PATH: '', // no Claude Code is found or started
        HOME: dir,
        TEMP: dir,
        TMPDIR: dir,
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        CLAUDE_BIN: join(dir, 'none'),
        AGENT_BRAIN: 'api',
        ANTHROPIC_API_KEY: 'none',
        TELEGRAM_BOT_TOKEN: '1:held-test',
        AGENT_TELEGRAM_API: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        AGENT_DATA_DIR: dir,
        AGENT_TZ: 'Asia/Kolkata',
        ...(process.env.HELD_ASIDE ? { AGENT_DB_ASIDE: process.env.HELD_ASIDE } : {}),
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  t.after(async () => {
    if (bot && bot.exitCode === null && bot.signalCode === null) {
      const ended = new Promise((r) => bot!.once('exit', r));
      bot.kill('SIGKILL');
      await ended;
    }
    server.closeAllConnections();
    server.close();
    // Windows keeps the folder for a while after the bot is gone. Still kept after 20 s = a real fault.
    for (let i = 0; ; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch (e) {
        if (i >= 100) throw e;
        await sleep(200);
      }
    }
  });
  /** When a line that fits came after `from`, or fails after `ms`. */
  const reply = async (fits: RegExp, from: number, ms: number): Promise<number> => {
    for (const end = now() + ms; now() < end; await sleep(20)) {
      const hit = sent.find((s) => s.at >= from && fits.test(s.text));
      if (hit) return hit.at - from;
    }
    assert.fail(`no line like ${fits} within ${ms} ms; sent: ${JSON.stringify(sent)}`);
  };
  const hold = (): (() => void) => {
    const other = new DatabaseSync(path);
    other.exec('PRAGMA busy_timeout = 5000');
    other.exec('BEGIN EXCLUSIVE');
    return () => (other.exec('ROLLBACK'), other.close());
  };

  // A reminder due 6 s from the start of the hold, set while the bot is not running.
  bot = start();
  // How long a start takes here: on a full PC it was 19 s, and the times below must leave room for that.
  const boot = await reply(/remind/i, write('/reminders'), 60_000);
  bot.kill('SIGKILL');
  await sleep(300);
  const set = new Store(path);
  const due = Date.now() + 9000 + 2 * boot;
  set.addJob(new Date(due), 'none', 'drink water', false);
  set.close();
  bot = start();
  await reply(/drink water/, write('/reminders'), 60_000);
  await sleep(Math.max(0, due - 3000 - Date.now()));

  let release = hold();
  await sleep(500);
  const first = await reply(/drink water/, write('/reminders'), 6000);
  await sleep(Math.max(0, due - Date.now()));
  const dueAt = due - began;
  setTimeout(() => release(), Math.max(0, due + 5000 - Date.now()));
  const reminder = await reply(/^Reminder: drink water/, dueAt - 50, 8000);
  t.diagnostic(`file held 8 s: his line answered after ${first} ms, the reminder ${reminder - 50} ms after its time`);
  assert.ok(first < 4000 && reminder < 7000);
  await sleep(1500);
  assert.equal(sent.filter((s) => /^Reminder/.test(s.text)).length, 1);

  // Killed while the file is held: his line is still with Telegram, and the next start answers it.
  release = hold();
  const at = write('/reminders');
  await reply(/reminder/i, at, 6000);
  bot.kill('SIGKILL');
  await sleep(300);
  release();
  const again = now();
  bot = start();
  await reply(/reminder/i, again, 60_000);
  assert.equal(sent.filter((s) => /^Reminder/.test(s.text)).length, 1, 'the reminder is not sent twice');

  // A plain stop while the file is held (review 3): what he sent last is done once, not again after the start.
  bot.kill('SIGKILL');
  await sleep(300);
  const three = new Store(path);
  for (const x of ['A', 'B', 'C']) three.addJob(new Date(Date.now() + 3_600_000), 'none', `thing ${x}`, false);
  three.close();
  bot = start();
  await reply(/thing C/, write('/reminders'), 60_000);
  await sleep(300);
  release = hold();
  await reply(/thing A/i, write('/reminders cancel 1'), 25_000).catch(() => undefined);
  const ended = new Promise((r) => bot!.once('exit', r));
  bot.kill('SIGTERM');
  await sleep(500);
  release();
  await ended;
  bot = start();
  const list = write('/reminders');
  await reply(/thing C/, list, 60_000);
  await sleep(500);
  const after = new Store(path);
  assert.deepEqual(after.pendingJobs().map((j) => j.text).sort(), ['thing B', 'thing C']);
  after.close();

  // Killed in the moment a reminder went out, with the file held so that "sent" cannot be noted: it comes once more, and says why.
  bot.kill('SIGKILL');
  await sleep(300);
  const more = new Store(path);
  more.addJob(new Date(Date.now() + 2500), 'none', 'call the bank', false);
  more.close();
  const from = now();
  onReminder = () => (release = hold());
  bot = start();
  await reply(/^Reminder: call the bank/, from, 60_000);
  onReminder = undefined;
  await sleep(300);
  bot.kill('SIGKILL');
  await sleep(300);
  release();
  const last = now();
  bot = start();
  await reply(/^Reminder \(.*you may have it already.*\): call the bank/, last, 60_000);
  await sleep(1500);
  assert.equal(sent.filter((s) => s.at >= last && /call the bank/.test(s.text)).length, 1);
});
