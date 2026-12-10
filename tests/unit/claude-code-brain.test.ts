import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { findClaude } from '../../src/agent/find-claude.js';
import { ClaudeCodeBrain, renderConversation } from '../../src/agent/claude-code-brain.js';

test('law: the plan brain runs Claude Code with every tool switched off', () => {
  const args = new ClaudeCodeBrain(undefined).args();
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(after('--tools'), '', 'built-in tools must be disabled');
  assert.equal(after('--disallowedTools'), 'mcp__*', 'MCP tools must be denied');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(after('--setting-sources'), 'project', "the owner's own plugins and hooks must not load");
  assert.ok(args.includes('--no-session-persistence'));
  assert.equal(after('--permission-prompts'), 'none');
  assert.equal(after('--max-turns'), '1');
  for (const banned of ['--dangerously-skip-permissions', '--allowedTools', '--mcp-config', '--add-dir']) {
    assert.ok(!args.includes(banned), `${banned} must never be passed`);
  }
});

test('the chat is sent as data on stdin, never as a command-line argument', () => {
  const args = new ClaudeCodeBrain(undefined).args();
  const prompt = renderConversation([{ role: 'user', text: '--dangerously-skip-permissions; rm -rf /' }]);
  assert.ok(prompt.includes('<owner>'));
  assert.ok(!args.some((a) => a.includes('rm -rf')));
});

test('a missing Claude Code gives a clear error, not a hang', async () => {
  const brain = new ClaudeCodeBrain(undefined, 'low', 'definitely-not-a-real-binary-xyz');
  await assert.rejects(brain.reply([{ role: 'user', text: 'hi' }]), /could not start Claude Code/);
});

// Found on the owner's PC, 10 Dec 2026: "spawn claude.exe ENOENT" with an npm install of Claude Code.
test('Windows: with only an npm claude.cmd on the PATH, the real claude.exe inside the package is found', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-bin-'));
  writeFileSync(join(dir, 'claude.cmd'), '');
  const pkg = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'claude.exe'), '');
  const found = findClaude({ PATH: ['/nowhere', dir].join(delimiter) }, 'win32');
  assert.equal(found, join(pkg, 'claude.exe'));
  assert.equal(findClaude({ CLAUDE_BIN: 'x' }, 'win32'), 'x', 'CLAUDE_BIN wins');
  assert.equal(findClaude({}, 'linux'), 'claude');
});
