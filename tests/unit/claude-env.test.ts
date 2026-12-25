import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeProc, claudeEnv } from '../../src/agent/claude-proc.js';

// Found on the owner's PC on 16 Dec: the brain was given his private CLAUDE.md, because its
// working folder is in the temp folder inside his user folder. Every Claude Code process the
// agent starts must be told not to read instruction files.

test('CE-1: the environment of a Claude Code process switches instruction files off and keeps the rest', () => {
  const env = claudeEnv({ PATH: '/x', HOME: '/h' });
  assert.equal(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, '1');
  assert.equal(env.PATH, '/x');
  assert.equal(env.HOME, '/h');
});

test('CE-2: a process started by ClaudeProc really has it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-test-env-'));
  const script = join(dir, 'fake.mjs');
  writeFileSync(script, `process.stdin.resume();process.stdin.on('end',()=>{console.log(JSON.stringify({type:'result',result:String(process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS)}))});`);
  const proc = new ClaudeProc(process.execPath, () => [script], dir, 'fake');
  try {
    const out = await proc.run('hi', undefined, 10_000);
    assert.match(out, /"result":"1"/);
  } finally {
    proc.close();
    // On Windows the folder can go only once the ended process has let go of it.
    for (let i = 0; ; i++) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch (e) {
        if (i >= 100) throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }
});
