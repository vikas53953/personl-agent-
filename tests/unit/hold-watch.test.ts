import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { watchHolds } from '../../src/hold-watch.js';

const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nums = (line: string) => /for (\d+) ms \(own work (\d+) ms, another thread stood still (\d+) ms, slowest steps: (.+); requests being worked on: 3\)$/.exec(line)!;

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
      const end = Date.now() + 2000;
      while (Date.now() < end);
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

    const file = join(tmpdir(), `hold-${process.pid}`);
    writeFileSync(file, 'x');
    rmSync(file);
    assert.throws(() => rmSync(file), /ENOENT/);
  } finally {
    stop();
  }
});
