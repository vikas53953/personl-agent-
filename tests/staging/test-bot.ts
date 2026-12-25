import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { dataPaths } from '../../src/config.js';
import { pidAlive } from '../../src/lock.js';
import { Store } from '../../src/store.js';
import { Relay } from './relay.js';
import { HOME_DIR, KEY_FILE, dataDir, dbFile, readKey, testEnv } from './settings.js';

// The second Telegram bot, for testing a build in real Telegram before it goes live. Guide: docs/test-bot/README.md

const HELP = `The Jigri test bot: this build, in real Telegram, on a bot of its own.
Run it from the folder that holds the live bot's .env (read only, for the model and feel settings).

usage: node dist/tests/staging/test-bot.js check               is the key there and does Telegram know it
       node dist/tests/staging/test-bot.js run [--minutes 40]  start with empty data, end after so many minutes
                                               [--keep]        go on with the data of the run before
       node dist/tests/staging/test-bot.js stop                end a run from another window
`;

const user = homedir();
const home = join(user, HOME_DIR);
const keyPath = join(user, KEY_FILE);
const runFile = join(home, 'run.json');
const stopFile = join(home, 'stop');
const main = fileURLToPath(new URL('../../src/main.js', import.meta.url));
// Only for this tool's own test: Telegram played by a program on this computer.
const upstream = /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(process.env.TEST_BOT_UPSTREAM ?? '') ? process.env.TEST_BOT_UPSTREAM! : 'https://api.telegram.org';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function theKey(): string {
  if (!existsSync(keyPath)) throw new Error(`No key yet: ${KEY_FILE} is not in your user folder.`);
  return readKey(readFileSync(keyPath, 'utf8'));
}

async function telegram(key: string, method: string, body: object): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${upstream}/bot${key}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  } catch {
    // The error of a failed call can hold the address, and the key is part of it.
    throw new Error('Telegram could not be reached.');
  }
  const r = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; error_code?: number };
  if (!r.ok) throw new Error(r.error_code === 401 || r.error_code === 404 ? 'Telegram does not know this key. Copy it again from @BotFather.' : `Telegram refused ${method} (${r.error_code ?? res.status}).`);
  return r.result;
}

/** The live bot's settings file, read and never changed. */
function liveSettings(): NodeJS.ProcessEnv {
  return existsSync('.env') ? (parseEnv(readFileSync('.env', 'utf8')) as NodeJS.ProcessEnv) : {};
}

/** Does this process number still belong to a test bot of this tool, and not to some other program that got the number since? */
function isTestBot(pid: number, program: string): boolean {
  if (!pidAlive(pid)) return false;
  let cmd = '';
  try {
    cmd =
      process.platform === 'win32'
        ? execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').CommandLine`], { encoding: 'utf8' })
        : readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    // it may have ended while it was being looked at: asked again below
  }
  if (cmd.trim() === '') {
    if (!pidAlive(pid)) return false;
    // Never taken for "not running": its data would be removed under it, or it would be left behind.
    throw new Error(`Process ${pid} may be the test bot of an earlier run, but Windows did not say what it is. End it in Task Manager if it is a node program of the test bot, then try again.`);
  }
  return cmd.includes(program);
}

function endTree(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else process.kill(pid, 'SIGINT');
}

interface Run {
  runner: number;
  bot: number;
  program: string;
}

function lastRun(): Run | undefined {
  try {
    return JSON.parse(readFileSync(runFile, 'utf8')) as Run;
  } catch {
    return undefined;
  }
}

async function check(): Promise<string> {
  const key = theKey();
  testEnv(process.env, liveSettings(), { key, api: '', data: '' }); // refuses the live bot's own key
  const me = (await telegram(key, 'getMe', {})) as { username?: string };
  console.log(`The key works. The test bot is @${me.username}.`);
  return key;
}

async function run(minutes: number, keep: boolean): Promise<void> {
  const before = lastRun();
  if (before && isTestBot(before.bot, before.program)) throw new Error('A test bot is already running. End it first: test-bot.js stop');
  const live = liveSettings();
  const data = dataDir(home, [process.cwd(), dataPaths({ ...live, ...process.env }).dataDir]);
  const key = await check();

  const out = join(home, 'runs', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(out, { recursive: true });
  rmSync(stopFile, { force: true });
  if (!keep) {
    // Empty data, but still his: who the bot belongs to is carried over, so he pairs only once.
    let owner: string | undefined;
    if (existsSync(dbFile(data))) {
      const old = new Store(dbFile(data));
      owner = old.getOwner('telegram');
      old.close();
    }
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    mkdirSync(data, { recursive: true });
    if (owner) {
      const fresh = new Store(dbFile(data));
      fresh.setOwner('telegram', owner, new Date());
      fresh.close();
    }
    // What was sent while no test ran is dropped: it belongs to no test.
    const waiting = (await telegram(key, 'getUpdates', { offset: -1, timeout: 0 })) as { update_id: number }[];
    if (waiting[0]) await telegram(key, 'getUpdates', { offset: waiting[0].update_id + 1, timeout: 0 });
  }

  const relay = new Relay(key, join(out, 'telegram.jsonl'), upstream);
  const api = await relay.start();
  // Its working folder is its own, so the bot's own reading of ".env" finds none.
  const bot: ChildProcess = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', main], { cwd: home, env: testEnv(process.env, live, { key, api, data }), stdio: ['ignore', 'pipe', 'pipe'] });
  const say = (d: Buffer): boolean => process.stdout.write(d.toString().split(key).join('<key>'));
  bot.stdout!.on('data', say);
  bot.stderr!.on('data', say);
  writeFileSync(runFile, JSON.stringify({ runner: process.pid, bot: bot.pid ?? 0, program: main } satisfies Run));

  let why = '';
  const ended = new Promise<void>((r) => bot.once('exit', () => r()));
  const end = (reason: string): void => {
    if (why) return;
    why = reason;
    if (bot.pid && bot.exitCode === null) endTree(bot.pid);
    // One that does not go by itself is ended.
    setTimeout(() => bot.kill('SIGKILL'), 25_000).unref();
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => end('it was interrupted'));
  const limit = setTimeout(() => end(`its ${minutes} minutes are over`), minutes * 60_000);
  const asked = setInterval(() => existsSync(stopFile) && end('it was asked to stop'), 500);
  await ended;
  clearTimeout(limit);
  clearInterval(asked);
  relay.stop();
  // The bot's own log: kinds, counts and seconds, never his words.
  if (existsSync(dbFile(data))) {
    const store = new Store(dbFile(data));
    writeFileSync(join(out, 'bot-log.txt'), store.auditRows().map((r) => `${r.at} ${r.kind} ${r.detail}`).join('\n').split(key).join('<key>'));
    store.close();
  }
  rmSync(runFile, { force: true });
  rmSync(stopFile, { force: true });
  console.log(`cleanup done, 1 test bot stopped (${why || 'it ended by itself'}). The record is in ${out}`);
  if (!why) process.exitCode = 1;
}

async function stop(): Promise<void> {
  const r = lastRun();
  if (!r) return console.log('No test bot is running.');
  if (pidAlive(r.runner)) {
    writeFileSync(stopFile, '');
    for (let i = 0; i < 60 && existsSync(runFile); i++) await sleep(500);
    if (!existsSync(runFile)) return console.log('The test bot is stopped.');
  }
  // The window it was started from is gone: the bot alone is ended.
  if (isTestBot(r.bot, r.program)) endTree(r.bot);
  for (let i = 0; i < 60 && isTestBot(r.bot, r.program); i++) await sleep(500);
  if (isTestBot(r.bot, r.program)) throw new Error(`The test bot (process ${r.bot}) did not stop.`);
  rmSync(runFile, { force: true });
  rmSync(stopFile, { force: true });
  console.log('The test bot is stopped.');
}

const args = process.argv.slice(2);
const minutes = args.includes('--minutes') ? Number(args[args.indexOf('--minutes') + 1]) : 40;
try {
  if (args[0] === 'check') await check();
  else if (args[0] === 'run') {
    if (!(minutes > 0 && minutes <= 120)) throw new Error('--minutes must be a number up to 120.');
    await run(minutes, args.includes('--keep'));
  } else if (args[0] === 'stop') await stop();
  else {
    console.log(HELP);
    process.exitCode = args.length === 0 || args.includes('--help') ? 0 : 2;
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : 'It did not work.');
  process.exitCode = 1;
}
