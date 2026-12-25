import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { ErrandBrowser, ErrandBusy, NoStart, startFault } from '../../src/errand/session.js';
import { Errand } from '../../src/errand/errand.js';
import { CdpTimeout } from '../../src/errand/driver.js';
import { dataPaths } from '../../src/config.js';
import { findBrowser } from '../../src/picture.js';

// 25 Dec: on the live bot every errand ended with "the browser did not start". The live bot names no data folder, so its
// is "./data", and the browser was handed a path relative to the BOT's folder. Edge on Windows works from a folder of its
// own. Every test copy had named a whole path, so none of them could see it.

const UNIX = process.platform === 'win32' ? 'the stand-in browser is a shell script' : false;

test('LS-1: with the live data folder (./data) the browser is given whole paths only: its profile and its temp folder', { skip: UNIX }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ls-'));
  const seen = join(dir, 'seen.txt');
  const bin = join(dir, 'browser.sh');
  writeFileSync(bin, `#!/bin/sh\n{ for a in "$@"; do echo "$a"; done; echo "TMP=$TMP"; echo "TEMP=$TEMP"; echo "TMPDIR=$TMPDIR"; } > '${seen}'\n`);
  chmodSync(bin, 0o755);
  const live = relative(process.cwd(), join(dir, dataPaths({}).dataDir, 'errand-profile'));
  assert.ok(!isAbsolute(live));
  try {
    await assert.rejects(ErrandBrowser.start({ profileDir: live, bin }));
    const lines = readFileSync(seen, 'utf8').split('\n');
    for (const name of ['--user-data-dir=', 'TMP=', 'TEMP=', 'TMPDIR=']) {
      const value = lines.find((l) => l.startsWith(name))!.slice(name.length);
      assert.ok(isAbsolute(value), `${name}${value}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LS-2: the log says what failed at the start and how the process stood, in fixed words and with no path', { skip: UNIX }, async () => {
  assert.equal(startFault(new CdpTimeout('Browser.getVersion')), 'no answer in time to Browser.getVersion');
  assert.equal(startFault(Object.assign(new Error('spawn C:\\Users\\someone\\x.exe ENOENT'), { code: 'ENOENT' })), 'ENOENT');
  assert.equal(startFault(new Error('EPERM at C:\\Users\\someone')), 'Error');
  const dir = mkdtempSync(join(tmpdir(), 'ls-'));
  const script = (name: string, body: string): string => {
    const f = join(dir, name);
    writeFileSync(f, `#!/bin/sh\n${body}\n`);
    chmodSync(f, 0o755);
    return f;
  };
  const fault = async (bin: string, startMs?: number): Promise<string> => {
    const e = await ErrandBrowser.start({ profileDir: dir, bin, ...(startMs ? { startMs } : {}) }).then(() => undefined, (x: unknown) => x);
    assert.ok(e instanceof NoStart, String(e));
    return e.fault;
  };
  try {
    assert.equal(await fault(script('quits', 'exit 21')), 'ended before it answered Browser.getVersion, exit code 21');
    assert.equal(await fault(script('silent', 'exec sleep 20'), 200), 'no answer in time to Browser.getVersion, process still running');
    assert.match(await fault(join(dir, 'not-there')), /^ended before it answered Browser\.getVersion, never ran$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** One errand whose browser start answers as `starts` says; gives his lines, the status lines and the log. */
async function run(starts: Array<'fails' | 'works' | 'busy'>, stopAt?: number) {
  const sent: string[] = [];
  const status: string[] = [];
  const log: string[] = [];
  let tried = 0;
  const io = {
    send: async (t: string) => void sent.push(t), photo: async () => undefined, card: async () => 'm1', edit: async () => {}, keep: () => {},
    status: (t: string) => void status.push(t), statusEnd: async () => {}, write: async () => 'done', audit: (l: string) => void log.push(l), save: () => {},
  };
  const session = { over: false, workedMs: () => 0, currentAddress: async () => '', see: async () => undefined, end: async () => {}, signIns: [] };
  const e: Errand = new Errand({
    task: 'Find a price', outside: false, tz: 'UTC', io: io as never,
    runner: { run: async (_t: string, _s: unknown, call: (n: string, a: Record<string, unknown>) => Promise<unknown>) => void (await call('finish', { done: true, report: 'It is 5.' })) } as never,
    browser: async () => {
      const how = starts[tried++]!;
      if (tried === stopAt) void e.stop('you sent /stop', { fast: true });
      if (how === 'fails') throw new NoStart('no answer in time to Browser.getVersion, process still running');
      if (how === 'busy') throw new ErrandBusy();
      return session as never;
    },
  });
  await e.start();
  return { sent, status, log, tried };
}

test('LS-5: a start that fails once is tried once more, he sees that it is a second try, and the errand goes on', async () => {
  const r = await run(['fails', 'works']);
  assert.equal(r.tried, 2);
  assert.ok(r.status.includes('Starting the browser a second time'));
  assert.ok(!r.sent.some((t) => /did not start/.test(t)), JSON.stringify(r.sent));
  assert.ok(r.log.some((l) => /^errand: the browser did not start, try 1, after \d+ ms \(no answer in time to Browser\.getVersion, process still running\)$/.test(l)), JSON.stringify(r.log));
});

test('LS-6: two failed starts end it honestly; never a third; a stop between them starts nothing more; a browser still closing is not retried', async () => {
  const twice = await run(['fails', 'fails', 'works']);
  assert.equal(twice.tried, 2);
  assert.match(twice.sent.join('\n'), /The errand stopped: the browser on the PC did not start, and a second try did not work either\.\nNothing was sent\./);
  const stopped = await run(['fails', 'works'], 1);
  assert.equal(stopped.tried, 1);
  assert.match(stopped.sent.join('\n'), /you sent \/stop/);
  assert.equal((await run(['busy', 'works'])).tried, 1);
});

test('LS-3: the start check says yes from a folder set up like the live one, leaves nothing behind, and says no (exit 1) when the browser cannot start', { skip: findBrowser() ? UNIX : 'no browser on this machine', timeout: 90_000 }, () => {
  const live = mkdtempSync(join(tmpdir(), 'agent-live-check-'));
  const check = join(process.cwd(), 'dist', 'src', 'errand', 'start-check.js');
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.AGENT_DATA_DIR;
  try {
    const ok = spawnSync(process.execPath, [check], { cwd: live, env, encoding: 'utf8', timeout: 45_000 });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /^errand browser: started and answered in \d+ ms/);
    assert.ok(!existsSync(join(live, 'data', 'errand-profile')) || readdirSync(join(live, 'data', 'errand-profile')).length === 0);
    const no = spawnSync(process.execPath, [check], { cwd: live, env: { ...env, AGENT_BROWSER: '/bin/false' }, encoding: 'utf8', timeout: 45_000 });
    assert.equal(no.status, 1);
    assert.match(no.stdout, /^errand browser: DID NOT START after \d+ ms \(ended before it answered Browser\.getVersion, exit code 1\)/);
  } finally {
    rmSync(live, { recursive: true, force: true });
  }
});

test('LS-4: the test player gives the bot a data folder written as the live one is, not a whole path', () => {
  assert.match(readFileSync(join(process.cwd(), 'tests', 'golden', 'play.ts'), 'utf8'), /AGENT_DATA_DIR: relative\(process\.cwd\(\), data\)/);
});
