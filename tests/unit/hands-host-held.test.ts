import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { HandsHost } from '../../src/agent/hands-host.js';

const req = (name: string): string => JSON.stringify({ name, args: {}, token: 'tok' });

// A pipe nobody writes to is a file whose reading does not come back: what the PC did for 44 s on 25 Dec.
test('JIG-117 s: a tool request the PC does not hand over holds that request, not the bot', { skip: process.platform === 'win32' }, async () => {
  const h = new HandsHost();
  const did: string[] = [];
  h.begin(async (n) => (did.push(n), 'ok'), 'tok');
  await sleep(20);
  const path = join(h.dir, 'aaaaaaaa01.req');
  execFileSync('mkfifo', [path]);
  let longest = 0;
  for (let i = 0, last = performance.now(); i < 50; i++) {
    await sleep(20);
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }
  assert.ok(longest < 500, `stood still ${longest} ms`);
  assert.deepEqual(did, []);
  const w = await open(path, 'w');
  await w.writeFile(req('late'));
  await w.close();
  await sleep(200);
  assert.deepEqual(did, ['late']);
  assert.equal((JSON.parse(readFileSync(join(h.dir, 'aaaaaaaa01.res'), 'utf8')) as { text: string }).text, 'ok');
  h.stop();
});

test('JIG-117 t: a request held until its turn is over is not done in the next one, and one left from before is thrown away', { skip: process.platform === 'win32' }, async () => {
  const h = new HandsHost();
  const did: string[] = [];
  h.begin(async (n) => (did.push(`one ${n}`), 'ok'), 'tok');
  await sleep(20);
  const path = join(h.dir, 'aaaaaaaa02.req');
  execFileSync('mkfifo', [path]);
  await sleep(100); // it is being read
  const left = join(h.dir, 'aaaaaaaa03.req');
  writeFileSync(left, req('left'));
  utimesSync(left, new Date(Date.now() - 1000), new Date(Date.now() - 1000));
  h.end();
  h.begin(async (n) => (did.push(`two ${n}`), 'ok'), 'tok'); // the same process serves both turns
  const w = await open(path, 'w');
  await w.writeFile(req('late'));
  await w.close();
  await sleep(200);
  writeFileSync(join(h.dir, 'aaaaaaaa04.req'), req('new'));
  await sleep(200);
  assert.deepEqual(did, ['two new']);
  assert.equal(existsSync(left), false);
  h.stop();
});
