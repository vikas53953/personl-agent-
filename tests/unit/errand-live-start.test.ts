import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { ErrandBrowser, ErrandBusy, NoStart, START_MS, errandOpen, startFault } from '../../src/errand/session.js';
import { Errand, errandBrowser } from '../../src/errand/errand.js';
import { removeSurely, tryRemove } from '../../src/temp-sweep.js';
import { CdpTimeout, Driver } from '../../src/errand/driver.js';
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
    assert.match(await fault(script('quits', 'exit 21')), /^ended before it answered Browser\.getVersion, exit code 21, system start \d+ ms, first answer none$/);
    assert.match(await fault(script('silent', 'exec sleep 20'), 500), /^no answer in time to Browser\.getVersion, process still running, system start \d+ ms, first answer none$/);
    assert.match(await fault(join(dir, 'not-there')), /^ended before it answered Browser\.getVersion, never ran \(ENOENT\), system start none, first answer none$/);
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
  mkdirSync(join(live, 'data', 'errand-profile', 'errand-run'), { recursive: true });
  writeFileSync(join(live, 'data', 'errand-profile', 'errand-run', 'page'), 'x');
  try {
    const ok = spawnSync(process.execPath, [check], { cwd: live, env, encoding: 'utf8', timeout: 45_000 });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /^errand browser: started and answered in \d+ ms/);
    assert.deepEqual(readdirSync(join(live, 'data')), ['errand-profile']);
    assert.deepEqual(readdirSync(join(live, 'data', 'errand-profile', 'errand-run')), ['page'], 'a running errand keeps its folder');
    const no = spawnSync(process.execPath, [check], { cwd: live, env: { ...env, AGENT_BROWSER: '/bin/false' }, encoding: 'utf8', timeout: 45_000 });
    assert.equal(no.status, 1);
    assert.match(no.stdout, /^errand browser: DID NOT START after \d+ ms \(ended before it answered Browser\.getVersion, exit code 1, /);
  } finally {
    rmSync(live, { recursive: true, force: true });
  }
});

test('LS-4: the test player gives the bot a data folder written as the live one is, not a whole path', () => {
  assert.match(readFileSync(join(process.cwd(), 'tests', 'golden', 'play.ts'), 'utf8'), /AGENT_DATA_DIR: relative\(process\.cwd\(\), data\)/);
});

/** A stand-in browser that answers the first `answers` commands and then nothing; its process id is written to `pid`. */
function mute(dir: string, answers: number): string {
  const f = join(dir, `mute-${answers}`);
  writeFileSync(f, `#!${process.execPath}
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(join(dir, 'pid'))}, String(process.pid));
let left = ${answers};
fs.createReadStream(null, { fd: 3 }).on('data', (d) => {
  for (const t of d.toString().split('\0').filter(Boolean)) if (left-- > 0) fs.writeSync(4, JSON.stringify({ id: JSON.parse(t).id, result: { userAgent: 'x' } }) + '\0');
});
setInterval(() => {}, 1000);
`);
  chmodSync(f, 0o755);
  return f;
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

for (const answers of [0, 1]) {
  test(`LS-7: /stop and a shutdown reach a start that hangs (mute after ${answers} answers): over in seconds, no process, folder or lock left`, { skip: UNIX }, async () => {
    for (const how of [{ fast: true }, { quiet: true }]) {
      const dir = mkdtempSync(join(tmpdir(), 'ls-'));
      const profiles = join(dir, 'p');
      const sent: string[] = [];
      const io = { send: async (t: string) => void sent.push(t), photo: async () => undefined, card: async () => 'm', edit: async () => {}, keep: () => {}, status: () => {}, statusEnd: async () => {}, write: async () => '', audit: () => {}, save: () => {} };
      const e = new Errand({ task: 'Find a price', outside: false, tz: 'UTC', io: io as never, runner: { run: async () => assert.fail('the runner started') } as never, browser: errandBrowser({ profileDir: profiles, bin: mute(dir, answers) }) });
      try {
        const done = e.start();
        for (let i = 0; i < 100 && !existsSync(join(dir, 'pid')); i++) await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, 200));
        const at = Date.now();
        await e.stop('you sent /stop', how);
        await done;
        assert.ok(Date.now() - at < 9_000, `took ${Date.now() - at} ms`);
        assert.equal(alive(Number(readFileSync(join(dir, 'pid'), 'utf8'))), false, 'the browser still runs');
        assert.deepEqual(readdirSync(profiles), []);
        assert.equal(errandOpen(), false);
        if ('fast' in how) assert.match(sent.join('\n'), /you sent \/stop/);
        else assert.deepEqual(sent, []);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
}

test('LS-8: one limit holds for the whole start, also when the browser goes mute after its first answer, and the log names the step', { skip: UNIX }, async () => {
  assert.ok(START_MS >= 30_000, 'a busy PC took up to 26 s');
  const dir = mkdtempSync(join(tmpdir(), 'ls-'));
  try {
    const at = Date.now();
    const e = await ErrandBrowser.start({ profileDir: join(dir, 'p'), bin: mute(dir, 1), startMs: 1000 }).then(() => undefined, (x: unknown) => x);
    assert.ok(e instanceof NoStart);
    assert.match(e.fault, /^no answer in time to Browser\.setDownloadBehavior, process still running, system start \d+ ms, first answer \d+ ms$/);
    assert.ok(Date.now() - at < 9_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LS-9: a browser folder still held after the browser has ended is tried again later until it is gone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ls-'));
  let tries = 0;
  const held = async (path: string): Promise<boolean> => ++tries >= 3 && tryRemove(path); // as Windows, twice busy
  assert.equal(await removeSurely(dir, [20, 20, 20], held), false, 'the errand is not held up by it');
  for (let i = 0; i < 40 && existsSync(dir); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(existsSync(dir), false);
  assert.equal(tries, 3);
});

test('LS-11: a folder whose removal hangs holds nobody up for more than about a second', async () => {
  const at = Date.now();
  assert.equal(await removeSurely('/nowhere', [], () => new Promise<boolean>(() => undefined)), false);
  assert.ok(Date.now() - at < 2_000, `${Date.now() - at} ms`);
});

test('LS-12: the bot clears browser folders left by an errand before when it starts', () => {
  assert.match(readFileSync(join(process.cwd(), 'src', 'main.ts'), 'utf8'), /void sweepFolders\(join\(config\.dataDir, 'errand-profile'\), PROFILE_PREFIX\)/);
});

test('LS-10: the next errand removes a browser folder left by an errand before', { skip: UNIX }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ls-'));
  mkdirSync(join(dir, 'errand-old'));
  writeFileSync(join(dir, 'errand-old', 'page'), 'x');
  try {
    await ErrandBrowser.start({ profileDir: dir, bin: '/bin/false' }).catch(() => undefined);
    for (let i = 0; i < 40 && readdirSync(dir).length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LS-15: a browser that ends while its first page is made ready did not start: never handed on as a running one', { skip: findBrowser() ? UNIX : 'no browser on this machine', timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ls-'));
  const send = Driver.prototype.send;
  Driver.prototype.send = function (this: Driver, method: string, ...rest: unknown[]) {
    if (JSON.stringify(rest).includes('getHighEntropyValues')) process.kill(this.pid!, 'SIGKILL');
    return (send as (...a: unknown[]) => Promise<never>).call(this, method, ...rest);
  } as typeof send;
  try {
    const e = await ErrandBrowser.start({ profileDir: dir }).then(() => undefined, (x: unknown) => x);
    assert.ok(e instanceof NoStart, 'handed on as started');
    assert.match(e.fault, /^ended before its page was ready, ended by SIGKILL, system start \d+ ms, first answer \d+ ms$/);
    assert.equal(errandOpen(), false);
  } finally {
    Driver.prototype.send = send;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
