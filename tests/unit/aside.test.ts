import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store } from '../../src/store.js';

const TOOL = fileURLToPath(new URL('../../src/tools/put-aside.js', import.meta.url));
const at = new Date('2026-12-25T10:00:00Z');

/** What a build without the marks reads: every row of the two tables. */
function oldReads(file: string): string {
  const db = new DatabaseSync(file, { readOnly: true });
  const all = JSON.stringify([db.prepare('SELECT fact, said FROM memory').all(), db.prepare('SELECT text FROM messages').all()]);
  db.close();
  return all;
}

function made(): { dir: string; file: string; plan: number } {
  const dir = mkdtempSync(join(tmpdir(), 'aside-'));
  const file = join(dir, 'agent.sqlite');
  const s = new Store(file);
  s.addMessage('telegram', { role: 'user', text: 'my plan is to move to pune in march' }, at);
  s.addMessage('telegram', { role: 'assistant', text: 'pune in march, nice' }, at);
  s.addMessage('telegram', { role: 'user', text: 'i park at B-204' }, at);
  s.addFact('Plans to move to Pune in March.', at, 'my plan is to move to pune in march');
  s.addFact('Parks at B-204.', at, 'i park at B-204');
  const plan = s.facts()[0]!;
  s.putAwayFact(plan.id, at);
  s.hideLinesOf(plan.id, plan.said!);
  s.close();
  return { dir, file, plan: plan.id };
}

const run = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', TOOL, ...args], { encoding: 'utf8' });

test('ASIDE-1: put-away things are out of an older build\'s sight, and back as they were on the next start of this one', () => {
  const { dir, file, plan } = made();
  try {
    assert.match(oldReads(file), /pune/i, 'the fault: without the step an older build reads it');
    assert.equal(run('check', file).status, 2);
    const r = run('aside', file);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /pune/i);
    assert.doesNotMatch(oldReads(file), /pune/i);
    assert.match(oldReads(file), /B-204/);
    assert.equal(run('check', file).status, 0);
    // The older build saves something meanwhile: it does not get the number of a row set aside.
    const old = new DatabaseSync(file);
    old.prepare('INSERT INTO memory (fact, learned_at, said) VALUES (?, ?, ?)').run('Likes tea.', at.toISOString(), null);
    old.prepare('INSERT INTO messages (channel, role, text, at, tainted) VALUES (?, ?, ?, ?, 0)').run('telegram', 'user', 'i like tea', at.toISOString());
    old.close();
    assert.equal(run('aside', file).status, 0, 'a second run does no harm');

    const s = new Store(file);
    assert.deepEqual(s.facts().map((f) => f.fact), ['Parks at B-204.', 'Likes tea.']);
    assert.deepEqual(s.awayFacts().map((f) => [f.id, f.fact]), [[plan, 'Plans to move to Pune in March.']]);
    assert.doesNotMatch(JSON.stringify(s.recentMessages(20)), /pune/i);
    s.restoreFact(plan);
    s.showLinesOf(plan);
    assert.match(JSON.stringify(s.recentMessages(20)), /pune in march, nice/);
    s.close();
    const db = new DatabaseSync(file, { readOnly: true });
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'aside_%'").all(), []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ASIDE-2: a backup is made first, and nothing is touched while a bot runs on the file', () => {
  const { dir, file } = made();
  try {
    writeFileSync(join(dir, 'agent.lock'), String(process.pid));
    const refused = run('aside', file);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /is running/);
    assert.match(oldReads(file), /pune/i);
    assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith('before-aside-')), []);
    rmSync(join(dir, 'agent.lock'));
    assert.equal(run('aside', file).status, 0);
    const [backup] = readdirSync(dir).filter((f) => f.startsWith('before-aside-'));
    assert.match(oldReads(join(dir, backup!)), /pune/i);
    assert.ok(!readdirSync(dir).includes('agent.lock'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ASIDE-3: a file from before the marks has nothing to set aside', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aside-'));
  try {
    const file = join(dir, 'agent.sqlite');
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE memory (id INTEGER PRIMARY KEY, fact TEXT); CREATE TABLE messages (id INTEGER PRIMARY KEY, text TEXT); INSERT INTO memory (fact) VALUES ('x')");
    db.close();
    assert.match(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', TOOL, 'aside', file], { encoding: 'utf8' }), /DONE: 0 /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
