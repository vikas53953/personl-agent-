import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
