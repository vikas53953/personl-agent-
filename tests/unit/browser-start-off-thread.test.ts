import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrandBrowser } from '../../src/errand/session.js';
import { browserOnce, findBrowser } from '../../src/picture.js';
import { WarmBrowser } from '../../src/warm-browser.js';
import { startBrowser } from '../../src/browser-proc.js';
import { allGone } from '../../src/agent/off-thread.js';

// 25 Dec (card JIG-117): in a test on his PC the whole bot stood still for 10.1 s from the moment an errand started. Starting
// a program is done in one go by the thread that asks for it, and his virus scanner looks at the program first. Here every
// start asked for on the bot's own thread takes 1.5 s, as on his PC; one on another thread is not slowed by this.

const bin = findBrowser();
const SKIP = { skip: bin ? false : 'no browser on this machine', timeout: 60_000 };
const SLOW_MS = 1500;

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
    assert.deepEqual(readdirSync(dir), []);
    assert.match(log[0]!, /^errand: the browser is ready after \d+ ms \(system start \d+ ms, first answer \d+ ms\)$/, 'the log says where the time of a start went');
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
  const copy = await slowCopy(7_000);
  const dir = mkdtempSync(join(tmpdir(), 'ot-'));
  try {
    const { ErrandBrowser: Slow, errandOpen, ErrandBusy } = await copy.load('errand/session.js');
    const ctl = new AbortController();
    const at = Date.now();
    setTimeout(() => ctl.abort(), 300);
    await assert.rejects(Slow.start({ profileDir: dir, bin, signal: ctl.signal }), /did not start/);
    assert.ok(Date.now() - at < 6_900, `${Date.now() - at} ms`);
    assert.equal(errandOpen(), true, 'the place is still taken');
    await assert.rejects(Slow.start({ profileDir: dir, bin }), (e: unknown) => e instanceof ErrandBusy);
    for (let i = 0; i < 100 && (errandOpen() || readdirSync(dir).length); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(errandOpen(), false);
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(readdirSync(dir), [], 'nothing comes back');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(copy.dir, { recursive: true, force: true });
  }
});

/** The app's own code where the end of a browser takes as on a busy Windows PC: it does not go when asked, and the program that ends its tree needs `ms`. */
async function slowEndCopy(ms: number): Promise<{ dir: string; load: (file: string) => Promise<any> }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const copy = await slowCopy(0);
  for (const [file, from, to] of [
    ['browser-proc.js', 'child.kill();', `setTimeout(() => child.kill('SIGKILL'), ${ms}); return;`],
    ['errand/driver.js', "this.send('Browser.close'", "this.send('Browser.getVersion'"],
  ] as const) {
    const was = readFileSync(join(copy.dir, file), 'utf8');
    const now = was.replace(from, to);
    assert.notEqual(now, was, file);
    writeFileSync(join(copy.dir, file), now);
  }
  return copy;
}

test('OT-11: the browser of an errand that is over takes 9 s to go, as on his PC: the next errand waits for it and starts, it is not refused; his stop ends the wait; one still at work is not waited for', { ...SKIP, skip: SKIP.skip || (process.platform === 'win32' ? 'the slow end is made on Linux' : false), timeout: 120_000 }, async () => {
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
    for (let i = 0; i < 200 && (errandOpen() || readdirSync(dir).length); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(errandOpen(), false);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(copy.dir, { recursive: true, force: true });
  }
});

test('OT-6: a drawing stopped while the system still starts its browser leaves no folder behind', SKIP, async () => {
  const copy = await slowCopy(7_000);
  const temp = mkdtempSync(join(tmpdir(), 'ot-'));
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temp;
  try {
    const { browserOnce: slowOnce } = await copy.load('picture.js');
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 300);
    await assert.rejects(slowOnce(bin, { name: 'page.html', text: 'x' }, 'page.pdf', (_p: string, _m: string, profile: string) => ['--headless=new', '--no-sandbox', `--user-data-dir=${profile}`, 'about:blank'], ctl.signal), /stopped/);
    assert.ok(readdirSync(temp).some((n) => n.startsWith('agent-picture-')), 'its folder waits for it');
    const mine = (): string[] => readdirSync(temp).filter((n) => n.startsWith('agent-picture-'));
    for (let i = 0; i < 100 && mine().length; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(mine(), []);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(temp, { recursive: true, force: true });
    rmSync(copy.dir, { recursive: true, force: true });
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
    rmSync(dir, { recursive: true, force: true });
    rmSync(copy.dir, { recursive: true, force: true });
  }
});

test('OT-9: a picture stopped while the system still starts its browser: the caller goes on at once, and no folder comes back', SKIP, async () => {
  const copy = await slowCopy(3_000);
  const temp = mkdtempSync(join(tmpdir(), 'ot-'));
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temp;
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
    for (let i = 0; i < 120 && mine().length; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(mine(), []);
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    rmSync(temp, { recursive: true, force: true });
    rmSync(copy.dir, { recursive: true, force: true });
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
    const child = warm.child as { whenGone: () => Promise<unknown>; pid: number | undefined };
    const gone = await Promise.race([child.whenGone().then(() => true), new Promise((r) => setTimeout(() => r(false), 12_000).unref())]);
    warm.close();
    assert.equal(gone, true, 'the browser stayed open');
  } finally {
    rmSync(copy.dir, { recursive: true, force: true });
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
    rmSync(copy.dir, { recursive: true, force: true });
  }
});
