import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allGone, spawnOff } from '../../src/agent/off-thread.js';

// 21 Dec 2026: on the owner's PC starting or ending a process held the whole bot for up to 10 s a time.
// A child is now started, fed and ended on a thread of its own. Pre-check only; what counts is the real bot on his PC.

const dir = mkdtempSync(join(tmpdir(), 'off-thread-'));
const echo = join(dir, 'echo.mjs');
writeFileSync(echo, `let s=''; process.stdin.setEncoding('utf8'); process.stdin.on('data', d => s+=d); process.stdin.on('end', () => { console.log('got ' + s.trim() + ' é'); });`);
const hang = join(dir, 'hang.mjs');
writeFileSync(hang, `console.log('up'); setInterval(() => {}, 1000);`);

test('OT-1: input goes in, output comes back whole, and the end is told once', async () => {
  const c = spawnOff(process.execPath, [echo], { cwd: dir, env: process.env });
  let out = '';
  let ends = 0;
  c.onData = (d) => (out += d);
  const done = new Promise<Error | undefined>((r) => (c.onEnd = (e) => (ends++, r(e))));
  c.end('hello\n'); // before the process has started: kept for it
  assert.equal(await done, undefined);
  assert.equal(out.trim(), 'got hello é');
  assert.equal(ends, 1);
  assert.equal(c.gone, true);
  assert.equal(typeof c.pid, 'number');
});

test('OT-2: a program that is not there ends with an error, it does not throw', async () => {
  const c = spawnOff(join(dir, 'no-such-program'), [], { cwd: dir, env: process.env });
  const e = await new Promise<Error | undefined>((r) => (c.onEnd = r));
  assert.ok(e instanceof Error);
});

test('OT-3: kill ends a process that would never end by itself', async () => {
  const c = spawnOff(process.execPath, [hang], { cwd: dir, env: process.env, killWaitMs: 200 });
  await new Promise<void>((r) => (c.onData = () => r()));
  const done = new Promise<void>((r) => (c.onEnd = () => r()));
  c.kill();
  await done;
  assert.equal(c.gone, true);
});

test('OT-4: the caller is not held while a process starts: spawnOff returns before the process has an id', () => {
  const c = spawnOff(process.execPath, [hang], { cwd: dir, env: process.env, killWaitMs: 200 });
  assert.equal(c.pid, undefined);
  c.onEnd = () => undefined;
  c.kill();
});

test('OT-5 (review, 21 Dec): leaving waits until every process is gone, also one whose start was still under way', async () => {
  const a = spawnOff(process.execPath, [hang], { cwd: dir, env: process.env, killWaitMs: 200 });
  const b = spawnOff(process.execPath, [hang], { cwd: dir, env: process.env, killWaitMs: 200 });
  a.onEnd = () => undefined;
  b.onEnd = () => undefined;
  await allGone(5000);
  assert.equal(a.gone && b.gone, true);
});

test('OT-6 (28 Dec): asked to end several times over, it is ended once', async () => {
  // Each ask started taskkill again, and on his PC each start of it took up to 10 s. Through the Agent SDK two asks came at once.
  const c = spawnOff(process.execPath, [hang], { cwd: dir, env: process.env, killWaitMs: 200 });
  let endings = 0;
  c.onSlow = (what) => void (what === 'end' && endings++);
  await new Promise<void>((r) => (c.onData = () => r()));
  const done = new Promise<void>((r) => (c.onEnd = () => r()));
  c.kill();
  c.kill();
  c.kill();
  await done;
  assert.equal(endings, 1);
});
