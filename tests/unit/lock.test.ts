import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pidAlive, releaseLock, takeLock } from '../../src/lock.js';

function tempLock(): { path: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lock-'));
  return { path: join(dir, 'data', 'agent.lock'), done: () => rmSync(dir, { recursive: true, force: true }) };
}

const longAgo = () => 0; // machine booted at the epoch: every lock is from this boot

test('lock: first agent takes it, writes its pid, and releases it', () => {
  const { path, done } = tempLock();
  const r = takeLock(path, 111, () => true, longAgo);
  assert.equal(r.ok, true);
  assert.equal(readFileSync(path, 'utf8'), '111');
  if (r.ok) r.release();
  assert.equal(existsSync(path), false);
  done();
});

test('lock: a second agent is refused while the first is alive', () => {
  const { path, done } = tempLock();
  assert.equal(takeLock(path, 111, () => true, longAgo).ok, true);
  const second = takeLock(path, 222, (pid) => pid === 111, longAgo);
  assert.deepEqual(second, { ok: false, pid: 111 });
  assert.equal(readFileSync(path, 'utf8'), '111');
  done();
});

test('lock: a dead holder is replaced', () => {
  const { path, done } = tempLock();
  assert.equal(takeLock(path, 111, () => true, longAgo).ok, true);
  const r = takeLock(path, 222, () => false, longAgo);
  assert.equal(r.ok, true);
  assert.equal(readFileSync(path, 'utf8'), '222');
  done();
});

test('lock: a lock left from before a restart is replaced even if its pid is reused', () => {
  const { path, done } = tempLock();
  assert.equal(takeLock(path, 111, () => true, longAgo).ok, true);
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(path, old, old);
  const r = takeLock(path, 222, () => true, () => Date.now() - 60_000);
  assert.equal(r.ok, true);
  assert.equal(readFileSync(path, 'utf8'), '222');
  done();
});

test('lock: release leaves a lock that belongs to someone else', () => {
  const { path, done } = tempLock();
  assert.equal(takeLock(path, 111, () => true, longAgo).ok, true);
  releaseLock(path, 222);
  assert.equal(readFileSync(path, 'utf8'), '111');
  done();
});

test('lock: an old garbage lock file is replaced', () => {
  const { path, done } = tempLock();
  assert.equal(takeLock(path, 1, () => true, longAgo).ok, true);
  writeFileSync(path, 'not a pid');
  const old = new Date(Date.now() - 60_000);
  utimesSync(path, old, old);
  assert.equal(takeLock(path, 222, () => true, longAgo).ok, true);
  done();
});

test('lock: pidAlive knows this process is alive', () => {
  assert.equal(pidAlive(process.pid), true);
});
