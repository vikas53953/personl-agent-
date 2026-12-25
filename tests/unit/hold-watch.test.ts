import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { watchHolds } from '../../src/hold-watch.js';

const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nums = (line: string) => /for (\d+) ms \(own work (\d+) ms, another thread stood still (\d+) ms, slowest steps: (.+); the PC was \d+ % busy, \d+ MB of memory free, \d+ ms clearing up memory, \d+ pieces of memory fetched; requests being worked on: 3\)$/.exec(line)!;

test('HW-1: a wait, own work and a slow database step are told apart, and files and database still work', async () => {
  const lines: string[] = [];
  const stop = watchHolds((l) => lines.push(l), 700, () => 3);
  const held = async (f: () => void): Promise<RegExpExecArray> => {
    lines.length = 0;
    await rest(1200);
    assert.deepEqual(lines, [], 'nothing is said while it moves');
    f();
    await rest(1800);
    assert.equal(lines.length, 1);
    return nums(lines[0]!);
  };
  try {
    const waits = await held(() => void execFileSync(process.execPath, ['-e', 'setTimeout(() => undefined, 2000)']));
    assert.ok(Number(waits[1]) > 1200 && Number(waits[2]) < 700 && Number(waits[3]) < 700, waits[0]);

    assert.match(waits[4]!, /^start of a program at hold-watch\.test\.js:\d+ \d+ ms$/, 'the step and its place, and nothing of the command');

    const works = await held(() => {
      // Until it has really worked that long: with other tests on the same processors, 2 s by the clock can be 1 s of work.
      const from = process.cpuUsage();
      while (process.cpuUsage(from).user < 1_500_000);
    });
    assert.ok(Number(works[2]) > 1000, works[0]);

    const db = new DatabaseSync(':memory:');
    const slow = await held(() => {
      db.function('wait', () => (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000), 1));
      assert.deepEqual({ ...db.prepare('select wait() as n').get() }, { n: 1 });
    });
    assert.match(slow[4]!, /^database get at hold-watch\.test\.js:\d+ (19|2\d)\d\d ms$/);

    const many = await held(() => {
      db.function('wait2', () => (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300), 1));
      const each = db.prepare('select wait2()');
      for (let i = 0; i < 6; i++) each.get();
    });
    assert.match(many[4]!, /^database get at hold-watch\.test\.js:\d+ (18|19|2\d)\d\d ms \(6 times\)$/, 'many short steps count together');

    const short = await held(() => {
      db.function('wait3', () => (Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20), 1));
      const each = db.prepare('select wait3()');
      for (let i = 0; i < 80; i++) each.get();
    });
    assert.match(short[4]!, /\d+ short steps together 1\d\d\d ms$/, 'a wait made of steps too short to be named is still seen');

    const thread = new Worker('', { eval: true });
    assert.ok(thread instanceof Worker);
    await new Promise((r) => thread.once('exit', r));

    const file = join(tmpdir(), `hold-${process.pid}`);
    writeFileSync(file, 'x');
    rmSync(file);
    assert.throws(() => rmSync(file), /ENOENT/);
  } finally {
    stop();
  }
});

test('HW-2: when the whole program is stopped from outside, the other thread is said to have stood still as long', { skip: process.platform === 'win32' }, async () => {
  const code = `import('${new URL('../../src/hold-watch.js', import.meta.url).href}').then(({ watchHolds }) => {
    watchHolds((l) => (console.log(l), process.exit(0)), 700);
    setInterval(() => undefined, 1000);
    console.log('up');
  })`;
  const bot = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  bot.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
  const ended = new Promise((r) => bot.once('exit', r));
  while (!out.includes('up')) await rest(50);
  await rest(1500);
  bot.kill('SIGSTOP');
  await rest(2500);
  bot.kill('SIGCONT');
  await ended;
  const other = Number(/another thread stood still (\d+) ms/.exec(out)?.[1]);
  assert.ok(other > 1700, out);
});
