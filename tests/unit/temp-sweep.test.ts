import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, statSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { folderNotes, removeDir, sweepTemp, sweepTempOff, touchOpen, workDir } from '../../src/temp-sweep.js';
import { HandsHost } from '../../src/agent/hands-host.js';
import { fileForward } from '../../src/agent/hands-mcp.js';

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

test('TS-3: the folder for tool calls is deleted while the bot runs: the next message has working tools again, and the log says so', async () => {
  const notes: string[] = [];
  folderNotes.note = (l) => notes.push(l);
  const host = new HandsHost();
  try {
    const call = () => fileForward(host.dir, 't0ken', 5, 3000)('make_file', { name: 'osi.csv' });
    host.begin(async () => 'sent', 't0ken');
    assert.deepEqual(await call(), { text: 'sent', isError: false });
    host.end();
    // Between two messages, as on 26 Dec 2026 on his PC.
    rmSync(host.dir, { recursive: true });
    host.begin(async () => 'sent again', 't0ken');
    assert.deepEqual(await call(), { text: 'sent again', isError: false });
    // In the middle of a turn: the call after it gets through.
    rmSync(host.dir, { recursive: true });
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(await call(), { text: 'sent again', isError: false });
    assert.equal(notes.length, 2);
    for (const n of notes) assert.match(n, /^temp: the folder agent-hands-calls of the running bot was gone and was made again$/);
  } finally {
    folderNotes.note = undefined;
    host.stop();
  }
  assert.equal(existsSync(host.dir), false, 'a closed bot leaves nothing, and nothing makes it again');
  touchOpen();
  assert.equal(existsSync(host.dir), false);
});

test('TS-4: a folder of a bot that has run for days is not swept by another bot that starts; after it closed, it is', () => {
  const dir = workDir('agent-hands-');
  const old = new Date(Date.now() - 3 * 24 * 60 * 60_000);
  try {
    utimesSync(dir, old, old);
    touchOpen();
    // The sweep itself is not run here: on his PC the real temp folder also holds the live bot's folders.
    assert.ok(Date.now() - statSync(dir).mtimeMs < 60_000, 'marked as in use, so too new for any sweep');
    rmSync(dir, { recursive: true });
    touchOpen();
    assert.equal(existsSync(dir), true, 'made again within the hour, also with no message');
  } finally {
    removeDir(dir);
  }
  assert.equal(existsSync(dir), false);
});
