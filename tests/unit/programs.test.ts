import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Family, lookNow, parse, type Program } from '../golden/programs.js';

const p = (pid: number, ppid: number, born: number, name = 'x.exe'): Program => ({ pid, ppid, born, name });
const base = [p(1, 0, 0), p(50, 1, 10, 'explorer.exe'), p(100, 50, 1000, 'node.exe'), p(60, 50, 20, 'bun.exe')];

test('PR-1: a helper whose parent has gone is still traced to the run', () => {
  const f = new Family(100, { at: 1000, list: base });
  f.note({ at: 6000, list: [...base, p(200, 100, 2000), p(300, 200, 3000, 'claude.exe')] });
  // The cmd came while the claude process was seen; by the next look the claude has gone.
  f.note({ at: 8000, list: [...base, p(200, 100, 2000), p(300, 200, 3000, 'claude.exe'), p(400, 300, 7000, 'cmd.exe')] });
  const left = f.left({ at: 13_000, list: [...base, p(200, 100, 2000), p(400, 300, 7000, 'cmd.exe'), p(401, 400, 9000, 'bun.exe')] });
  assert.deepEqual(left.map((x) => x.pid).sort(), [200, 400, 401]);
});

test('PR-1b: a parent seen later than the child started is proof enough, also when the child was missed', () => {
  const f = new Family(100, { at: 1000, list: base });
  f.note({ at: 6000, list: [...base, p(300, 100, 2000, 'claude.exe')] });
  assert.deepEqual(f.left({ at: 11_000, list: [...base, p(400, 300, 5000, 'bun.exe')] }).map((x) => x.pid), [400]);
});

test('PR-2: programs that were there before, or belong to others, are never the run\'s', () => {
  const f = new Family(100, { at: 1000, list: base });
  const look = { at: 6000, list: [...base, p(500, 50, 2000, 'claude.exe'), p(501, 500, 2100, 'bun.exe')] };
  assert.deepEqual(f.left(look), []);
  assert.deepEqual(f.strays(look), { likely: [], others: [] }, 'their parents are alive');
});

test('PR-3: a number given out again is another program', () => {
  const f = new Family(100, { at: 1000, list: base });
  f.note({ at: 6000, list: [...base, p(300, 100, 2000, 'claude.exe')] });
  // 300 ended and its number went to a program of his, much later; what that one starts is his too.
  const look = { at: 90_000, list: [...base, p(300, 50, 80_000, 'chrome.exe'), p(301, 300, 81_000, 'chrome.exe')] };
  assert.deepEqual(f.left(look), []);
});

test('PR-3b: a number given out again within seconds: his program is told at most, never taken', () => {
  for (const reuser of [[p(300, 50, 8000, 'his.exe')], []]) {
    const f = new Family(100, { at: 1000, list: base });
    f.note({ at: 6000, list: [...base, p(300, 100, 2000, 'claude.exe')] });
    const look = { at: 11_000, list: [...base, ...reuser, p(301, 300, 8500, 'bun.exe')] };
    assert.deepEqual(f.left(look), []);
    assert.deepEqual(f.strays(look).likely.map((x) => x.pid), reuser.length ? [] : [301]);
  }
});

test('PR-3c: an old list that is read late does not make a gone parent look alive', () => {
  const f = new Family(100, { at: 1000, list: base });
  f.note({ at: 9000, list: [...base, p(300, 100, 2000, 'claude.exe')] });
  f.note({ at: 6000, list: [...base, p(300, 100, 2000, 'claude.exe')] });
  assert.deepEqual(f.left({ at: 12_000, list: [...base, p(301, 300, 9500)] }), []);
  assert.deepEqual(f.left({ at: 12_000, list: [...base, p(302, 300, 8500)] }).map((x) => x.pid), [302]);
});

test('PR-4: a new helper without a parent that cannot be traced is told, not taken', () => {
  const f = new Family(100, { at: 1000, list: base });
  const look = { at: 60_000, list: [...base, p(700, 699, 30_000, 'bun.exe'), p(701, 699, 30_000, 'notepad.exe')] };
  assert.deepEqual(f.left(look), []);
  assert.deepEqual(f.strays(look).others.map((x) => x.pid), [700]);
});

test('PR-4b: the readers of the list are not counted as programs of the run', () => {
  const f = new Family(100, { at: 1000, list: base });
  f.note({ at: 6000, list: [...base, p(800, 100, 5000, 'powershell.exe'), p(801, 100, 5000, 'node.exe')] });
  f.reader(800);
  assert.equal(f.started, 1);
});

test('PR-5: the list is read line by line, names with spaces too', () => {
  assert.deepEqual(parse('@ 1700000000005\r\n12 4 1700000000000 My App.exe\r\nnoise\n'), { at: 1700000000005, list: [p(12, 4, 1700000000000, 'My App.exe')] });
  assert.equal(parse('@ 1700000000005\r\n'), undefined, 'an empty list is no list');
});

const tool = fileURLToPath(new URL('../golden/programs.js', import.meta.url));
const run = (script: string): { code: number | null; out: string } => {
  const r = spawnSync(process.execPath, [tool, '--', 'node', '-e', script], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: r.stdout + r.stderr };
};
/** Starts a child that outlives it (its parent goes first), prints its number, then ends the way asked. */
const leaver = (end: string): string =>
  `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { detached: true, stdio: 'ignore' }); c.unref(); console.log('pid ' + c.pid); setTimeout(() => { ${end} }, 6500);`;
/** By the same list the tool reads; an ended program its parent has not collected yet does not count. */
const alive = (pid: number): boolean => lookNow().list.some((x) => x.pid === pid);

for (const [name, end, code] of [['ends well', 'process.exit(0)', 0], ['fails', 'process.exit(4)', 4]] as const)
  test(`PR-6: with real programs: a run that ${name} has its leftover ended, and a program of someone else stays`, () => {
    const his = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
    try {
      const r = run(leaver(end));
      const pid = Number(/pid (\d+)/.exec(r.out)![1]);
      assert.equal(alive(pid), false, r.out);
      assert.equal(alive(his.pid!), true);
      assert.equal(r.code, code, r.out);
      assert.match(r.out, /programs before the run: [\s\S]*1 still there at the end, 0 left after clean-up[\s\S]*CLEAN: /);
    } finally {
      his.kill('SIGKILL');
    }
  });
