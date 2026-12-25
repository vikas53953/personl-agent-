import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sweepTemp, sweepTempOff } from '../../src/temp-sweep.js';

test('TS-1: old working folders of the agent are removed at start; new ones, files and other folders are left alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-test-sweep-'));
  try {
    const old = new Date(Date.now() - 3 * 24 * 60 * 60_000);
    const mk = (name: string, aged: boolean) => {
      const p = join(root, name);
      mkdirSync(p);
      writeFileSync(join(p, 'x.json'), '{}');
      if (aged) utimesSync(p, old, old);
      return p;
    };
    const gone = [mk('agent-brain-Ab12Cd', true), mk('agent-hands-xYz123', true), mk('agent-hands-calls-q1w2e3', true), mk('agent-picture-AAAAAA', true)];
    const kept = [mk('agent-brain-Zz99Yy', false), mk('other-folder-abcdef', true), mk('agent-brain-', true), mk('agent-notours-abcdef', true)];
    const file = join(root, 'agent-brain-File12');
    writeFileSync(file, 'a file, not a folder');
    utimesSync(file, old, old);
    assert.equal(sweepTemp(root), gone.length);
    for (const p of gone) assert.equal(existsSync(p), false, p);
    for (const p of [...kept, file]) assert.equal(existsSync(p), true, p);
    assert.equal(sweepTemp(join(root, 'missing')), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('TS-2: old temp folders are removed beside the bot: it keeps moving while a folder with thousands of files goes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-test-sweep-'));
  try {
    const old = new Date(Date.now() - 3 * 24 * 60 * 60_000);
    for (const name of ['agent-picture-Ab12Cd', 'agent-hands-xYz123']) {
      const p = join(root, name);
      for (let d = 0; d < 20; d++) {
        mkdirSync(join(p, `d${d}`), { recursive: true });
        for (let f = 0; f < 200; f++) writeFileSync(join(p, `d${d}`, `f${f}`), '');
      }
      utimesSync(p, old, old);
    }
    let longest = 0;
    let at = performance.now();
    const t = setInterval(() => {
      longest = Math.max(longest, performance.now() - at);
      at = performance.now();
    }, 1);
    const t0 = performance.now();
    const n = await sweepTempOff(root);
    const took = performance.now() - t0;
    clearInterval(t);
    assert.equal(n, 2);
    assert.equal(existsSync(join(root, 'agent-picture-Ab12Cd')), false);
    assert.ok(longest < took / 2, `stood still for ${longest} of ${took} ms`);
    assert.equal(await sweepTempOff(join(root, 'missing')), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
