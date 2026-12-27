import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrandBrowser } from '../../src/errand/session.js';
import { browserOnce, findBrowser } from '../../src/picture.js';
import { WarmBrowser } from '../../src/warm-browser.js';
import { startBrowser } from '../../src/browser-proc.js';
import { allGone } from '../../src/agent/off-thread.js';
import { removeDir } from '../../src/temp-sweep.js';

// 25 Dec (card JIG-117): in a test on his PC the whole bot stood still for 10.1 s from the moment an errand started. Starting
// a program is done in one go by the thread that asks for it, and his virus scanner looks at the program first. Here every
// start asked for on the bot's own thread takes 1.5 s, as on his PC; one on another thread is not slowed by this.

const bin = findBrowser();
const WIN = process.platform === 'win32';
const SKIP = { skip: bin ? false : 'no browser on this machine', timeout: WIN ? 240_000 : 60_000 };
/** Time for a browser and its folder to go. On Windows a program of its own ends it, which took up to a minute on his PC (27 Dec); one that never goes still fails. */
const GONE_WAIT_MS = WIN ? 90_000 : 12_000;
const SLOW_MS = 1500;

async function until(ok: () => boolean, ms = GONE_WAIT_MS): Promise<void> {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
}

/** The temp folder is `temp` until the returned call: Windows reads TEMP, the others TMPDIR. */
function tempIs(temp: string): () => void {
  const names = ['TMPDIR', 'TEMP', 'TMP'];
  const before = names.map((n) => process.env[n]);
  for (const n of names) process.env[n] = temp;
  return () => names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i])));
}

/** Runs `work` with slow starts on this thread; gives the longest time this thread could do nothing else. */
async function longestHold(work: () => Promise<unknown>): Promise<number> {
  const real = childProcess.spawn;
  childProcess.spawn = ((...a: unknown[]) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOW_MS);
    return (real as (...x: unknown[]) => unknown)(...a);
  }) as typeof real;
  syncBuiltinESMExports();
  let last = performance.now();
  let worst = 0;
  const beat = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 10);
  try {
    await work();
    await new Promise((r) => setTimeout(r, 30));
    return worst;
  } finally {
    clearInterval(beat);
    childProcess.spawn = real;
    syncBuiltinESMExports();
  }
}

test('OT-1: the bot keeps moving while an errand\'s browser starts and ends', SKIP, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ot-'));
  const log: string[] = [];
  try {
    const held = await longestHold(async () => {
      const b = await ErrandBrowser.start({ profileDir: dir, bin: bin!, audit: (l) => log.push(l) });
      await b.end('done');
    });
    assert.ok(held < 700, `held for ${Math.round(held)} ms`);
    if (WIN) await until(() => readdirSync(dir).length === 0);
    assert.deepEqual(readdirSync(dir), []);
    assert.match(log[0]!, /^errand: the browser is ready after \d+ ms \(system start \d+ ms, first answer \d+ ms\)$/, 'the log says where the time of a start went');
  } finally {
    removeDir(dir);
  }
});

test('OT-2: the bot keeps moving while the kept picture browser starts, draws and ends', SKIP, async () => {
  const held = await longestHold(async () => {
    const w = new WarmBrowser(bin!);
    const png = await w.shot('data:text/html,<p>hello', { width: 200, height: 100 });
    assert.ok(png.length > 100);
    w.close();
  });
  assert.ok(held < 700, `held for ${Math.round(held)} ms`);
});

test('OT-3: the bot keeps moving while a browser is started for one page, and while that one is stopped', SKIP, async () => {
  const args = (page: string, made: string, profile: string): string[] => ['--headless=new', '--no-sandbox', '--disable-gpu', `--user-data-dir=${profile}`, `--print-to-pdf=${made}`, page];
  const held = await longestHold(async () => {
    const pdf = await browserOnce(bin!, { name: 'page.html', text: '<p>hello' }, 'page.pdf', args);
    assert.ok(pdf && pdf.length > 100);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 100);
    await assert.rejects(browserOnce(bin!, { name: 'page.html', text: '<p>hello' }, 'page.pdf', args, ctl.signal), /stopped/);
  });
  assert.ok(held < 700, `held for ${Math.round(held)} ms`);
});

test('OT-4: leaving the bot ends a browser too, also one asked for a moment before', { skip: process.platform === 'win32' ? 'the stand-in is a system program' : false, timeout: 30_000 }, async () => {
  const running = startBrowser('/bin/sleep', ['50'], { pipes: false });
  for (let i = 0; i < 100 && running.pid === undefined; i++) await new Promise((r) => setTimeout(r, 20));
  const fresh = startBrowser('/bin/sleep', ['51'], { pipes: false });
  assert.equal(fresh.pid, undefined, 'its start is still under way');
  await allGone();
  for (const p of [running, fresh]) {
    assert.equal(p.gone, true);
    assert.throws(() => process.kill(p.pid!, 0));
  }
});

/** The app's own code with one change: the system takes `ms` to start a browser. Kept beside the build, so its packages are found. */
async function slowCopy(ms: number): Promise<{ dir: string; load: (file: string) => Promise<any> }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const dir = mkdtempSync(join(process.cwd(), 'dist', 'slow-'));
  cpSync(join(process.cwd(), 'dist', 'src'), dir, { recursive: true });
  const f = join(dir, 'browser-proc.js');
  const was = readFileSync(f, 'utf8');
  const now = was.replace('child = spawn(start.bin', `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms}); child = spawn(start.bin`);
  assert.notEqual(now, was);
  writeFileSync(f, now);
  return { dir, load: (file) => import(pathToFileURL(join(dir, file)).href) };
}

test('OT-5: an errand stopped while the system still starts its browser: he waits no longer, and its place and folder are kept until that browser is gone', SKIP, async () => {
  // An end he waits for takes 6.5 s at most (Driver.close); the start takes longer, so the two can be told apart.
  const copy = await slowCopy(12_000);
  const dir = mkdtempSync(join(tmpdir(), 'ot-'));
  try {
    const { ErrandBrowser: Slow, errandOpen, ErrandBusy } = await copy.load('errand/session.js');
    const ctl = new AbortController();
    const at = Date.now();
    setTimeout(() => ctl.abort(), 300);
    await assert.rejects(Slow.start({ profileDir: dir, bin, signal: ctl.signal }), /did not start/);
    assert.ok(Date.now() - at < 10_000, `${Date.now() - at} ms`);
    assert.equal(errandOpen(), true, 'the place is still taken');
    await assert.rejects(Slow.start({ profileDir: dir, bin }), (e: unknown) => e instanceof ErrandBusy);
    await until(() => !errandOpen() && readdirSync(dir).length === 0, 12_000 + GONE_WAIT_MS);
    assert.equal(errandOpen(), false);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(readdirSync(dir), [], 'nothing comes back');
  } finally {
    removeDir(dir);
    removeDir(copy.dir);
  }
});

/** The app's own code where the end of a browser takes as on a busy Windows PC: it does not go when asked, and the program that ends its tree needs `ms`. */
async function slowEndCopy(ms: number): Promise<{ dir: string; load: (file: string) => Promise<any> }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const copy = await slowCopy(0);
  for (const [file, from, to] of [
    // On Windows the program that ends the tree is started late, and the thread that starts it stands still meanwhile, as with a virus scanner.
    WIN ? ['browser-proc.js', 'treeUnderWay = true;', `treeUnderWay = true; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${ms});`] : ['browser-proc.js', 'child.kill();', `setTimeout(() => child.kill('SIGKILL'), ${ms}); return;`],
    ['errand/driver.js', "this.send('Browser.close'", "this.send('Browser.getVersion'"],
  ] as const) {
    const was = readFileSync(join(copy.dir, file), 'utf8');
    const now = was.replace(from, to);
    assert.notEqual(now, was, file);
    writeFileSync(join(copy.dir, file), now);
  }
  return copy;
}

test('OT-11: the browser of an errand that is over takes 9 s to go, as on his PC: the next errand waits for it and starts, it is not refused; his stop ends the wait; one still at work is not waited for', { ...SKIP, timeout: WIN ? 300_000 : 120_000 }, async () => {
  const copy = await slowEndCopy(9_000);
  const dir = mkdtempSync(join(tmpdir(), 'ot-'));
  const log: string[] = [];
  try {
    const { errandOpen, ErrandBusy } = await copy.load('errand/session.js');
    const { errandBrowser } = await copy.load('errand/errand.js');
    const open = errandBrowser({ profileDir: dir, bin });
    const first = await open((l: string) => log.push(l));
    const at = Date.now();
    await assert.rejects(open(() => undefined), (e: unknown) => e instanceof ErrandBusy);
    assert.ok(Date.now() - at < 2_000, 'the first is at work: refused at once');
    await first.end('done');
    assert.equal(errandOpen(), true, 'the errand is over, its browser is not gone yet');
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 200);
    const stopAt = Date.now();
    await assert.rejects(open(() => undefined, ctl.signal));
    assert.ok(Date.now() - stopAt < 1_500, 'his stop ends the wait');
    assert.equal(errandOpen(), true);
    const second = await open((l: string) => log.push(l));
    assert.throws(() => process.kill(first.pid, 0), 'never two at once');
    assert.ok(log.some((l) => /^errand: its browser was gone after \d+ ms$/.test(l)), JSON.stringify(log));
    await second.end('done');
    await until(() => !errandOpen() && readdirSync(dir).length === 0, 9_000 + GONE_WAIT_MS);
    assert.equal(errandOpen(), false);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    removeDir(dir);
    removeDir(copy.dir);
  }
});

test('OT-12: the program that ends a browser on Windows hangs: the browser is ended all the same, and that program too', SKIP, async () => {
  const copy = await slowCopy(0);
  const temp = mkdtempSync(join(tmpdir(), 'ot-'));
  try {
    const f = join(copy.dir, 'browser-proc.js');
    const was = readFileSync(f, 'utf8');
    const note = join(temp, 'its-pid');
    const hangs = `require('fs').writeFileSync(${JSON.stringify(note)}, String(process.pid)); setTimeout(() => {}, 300000)`;
    const now = was.replace("process.platform !== 'win32'", 'false').replace("spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']", () => `spawn(process.execPath, ['-e', ${JSON.stringify(hangs)}]`);
    assert.ok(now.includes('its-pid') && !now.includes("process.platform !== 'win32'"));
    writeFileSync(f, now);
    const { startBrowser: start } = await copy.load('browser-proc.js');
    const b = start(bin, ['--headless=new', ...(process.platform === 'linux' ? ['--no-sandbox'] : []), '--disable-gpu', '--remote-debugging-pipe', `--user-data-dir=${join(temp, 'profile')}`, 'about:blank'], { pipes: true });
    await b.started;
    const at = Date.now();
    assert.equal(await b.end(), false, 'nobody waits for it longer than before');
    await b.whenGone();
    assert.equal(b.gone, true, 'the browser stayed open');
    assert.ok(Date.now() - at < 20_000, `gone after ${Date.now() - at} ms`);
    const gone = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    await until(() => gone(b.pid) && gone(Number(readFileSync(note, 'utf8'))));
    assert.ok(gone(b.pid));
    assert.ok(gone(Number(readFileSync(note, 'utf8'))), 'the program that hangs is ended too');
  } finally {
    removeDir(temp);
    removeDir(copy.dir);
  }
});

test('OT-6: a drawing stopped while the system still starts its browser leaves no folder behind', SKIP, async () => {
  const copy = await slowCopy(7_000);
  const temp = mkdtempSync(join(tmpdir(), 'ot-'));
  const tempBack = tempIs(temp);
  try {
    const { browserOnce: slowOnce } = await copy.load('picture.js');
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 300);
    await assert.rejects(slowOnce(bin, { name: 'page.html', text: 'x' }, 'page.pdf', (_p: string, _m: string, profile: string) => ['--headless=new', '--no-sandbox', `--user-data-dir=${profile}`, 'about:blank'], ctl.signal), /stopped/);
    assert.ok(readdirSync(temp).some((n) => n.startsWith('agent-picture-')), 'its folder waits for it');
    const mine = (): string[] => readdirSync(temp).filter((n) => n.startsWith('agent-picture-'));
    await until(() => mine().length === 0, 7_000 + GONE_WAIT_MS);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(mine(), []);
  } finally {
    tempBack();
    removeDir(temp);
    removeDir(copy.dir);
  }
});

test('OT-8: the second try of an errand waits until the first browser is gone, and then starts', SKIP, async () => {
  const copy = await slowCopy(7_000);
  const dir = mkdtempSync(join(tmpdir(), 'ot-'));
  try {
    // Only the first start is slow: the stuck one, as on a busy PC.
    const f = join(copy.dir, 'browser-proc.js');
    writeFileSync(f, readFileSync(f, 'utf8').replace(/Atomics\.wait\((.*?), 0, 0, 7000\)/, "if (start.args.at(-1) === 'slow') Atomics.wait($1, 0, 0, 7000)"));
    const { Errand } = await copy.load('errand/errand.js');
    const { ErrandBrowser: Slow } = await copy.load('errand/session.js');
    const { Driver } = await copy.load('errand/driver.js');
    const real = Driver.start;
    let tries = 0;
    Driver.start = (b: string, args: string[], env: NodeJS.ProcessEnv) => real(b, ++tries === 1 ? [...args, 'slow'] : args, env);
    const log: string[] = [];
    let ran = false;
    const io = { send: async () => {}, photo: async () => undefined, card: async () => 'm', edit: async () => {}, keep: () => {}, status: () => {}, statusEnd: async () => {}, write: async () => '', audit: (l: string) => log.push(l), save: () => {} };
    const e = new Errand({
      task: 'Find a price', outside: false, tz: 'UTC', io,
      runner: { run: async () => void (ran = true) },
      browser: (audit: (l: string) => void, signal?: AbortSignal) => Slow.start({ profileDir: dir, bin, audit, signal, startMs: tries === 0 ? 300 : 20_000 }),
    });
    await e.start();
    assert.equal(tries, 2, JSON.stringify(log));
    assert.equal(ran, true, 'the errand went on with the second browser');
  } finally {
    removeDir(dir);
    removeDir(copy.dir);
  }
});

test('OT-9: a picture stopped while the system still starts its browser: the caller goes on at once, and no folder comes back', SKIP, async () => {
  const copy = await slowCopy(3_000);
  const temp = mkdtempSync(join(tmpdir(), 'ot-'));
  const tempBack = tempIs(temp);
  try {
    const { browserRenderer } = await copy.load('picture.js');
    const { WarmBrowser: Warm } = await copy.load('warm-browser.js');
    const mine = (): string[] => readdirSync(temp).filter((n) => n.startsWith('agent-picture-'));
    const warm = new Warm(bin);
    for (const shoot of [(s: AbortSignal) => browserRenderer(bin)('<p>hello', 300, 300, s), (s: AbortSignal) => warm.shot('data:text/html,x', { width: 200, height: 100 }, s)]) {
      const ctl = new AbortController();
      const at = Date.now();
      setTimeout(() => ctl.abort(), 300);
      await assert.rejects(shoot(ctl.signal) as Promise<unknown>, /stopped/);
      assert.ok(Date.now() - at < 2_000, `${Date.now() - at} ms`);
    }
    assert.ok(mine().length >= 2, 'the folders wait for their browsers');
    warm.close();
    await until(() => mine().length === 0);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(mine(), []);
  } finally {
    tempBack();
    removeDir(temp);
    removeDir(copy.dir);
  }
});

test('OT-10: a kept browser whose first picture was stopped while it was starting still closes after the idle time', SKIP, async () => {
  const copy = await slowCopy(1_500);
  try {
    const f = join(copy.dir, 'warm-browser.js');
    const was = readFileSync(f, 'utf8');
    writeFileSync(f, was.replace(/const IDLE_MS = [^;]+;/, 'const IDLE_MS = 500;'));
    assert.notEqual(readFileSync(f, 'utf8'), was);
    const { WarmBrowser: Warm } = await copy.load('warm-browser.js');
    const warm = new Warm(bin);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 200);
    await assert.rejects(warm.shot('data:text/html,x', { width: 200, height: 100 }, ctl.signal), /stopped/);
    const child = warm.child as { gone: boolean };
    await until(() => child.gone);
    const gone = child.gone;
    warm.close();
    assert.equal(gone, true, 'the browser stayed open');
  } finally {
    removeDir(copy.dir);
  }
});

test('OT-7: leaving the bot is not held by a thread stuck inside the system\'s own start of a browser', { skip: process.platform === 'win32' ? 'the stand-in is a system program' : false, timeout: 40_000 }, async () => {
  const copy = await slowCopy(0);
  try {
    // A wait inside the system, which Node cannot interrupt, as a stuck start is.
    const f = join(copy.dir, 'browser-proc.js');
    writeFileSync(f, readFileSync(f, 'utf8').replace(/Atomics\.wait\(.*?, 0, 0, 0\);/, "spawnSync('/bin/sleep', ['12']);").replace('import { spawn }', 'import { spawn, spawnSync }'));
    const script = `const { startBrowser } = await import(${JSON.stringify(pathToFileURL(f).href)});
      const { allGone, leave } = await import(${JSON.stringify(pathToFileURL(join(copy.dir, 'agent', 'off-thread.js')).href)});
      process.on('exit', () => console.log('exit steps done'));
      startBrowser('/bin/sleep', ['50'], { pipes: false });
      await new Promise((r) => setTimeout(r, 500));
      await allGone(100, 500);
      leave();`;
    const at = Date.now();
    const r = childProcess.spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000 });
    assert.ok(Date.now() - at < 6_000, `left after ${Date.now() - at} ms`);
    assert.match(r.stdout, /exit steps done/);
  } finally {
    removeDir(copy.dir);
  }
});
