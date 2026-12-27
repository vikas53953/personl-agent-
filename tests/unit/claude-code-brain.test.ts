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

// 27 Dec 2026, on the PC: "do his own lines ask for this errand, YES or NO" ended with "Write your next message to the owner", and an errand he had asked for got a no.
test("one question of the app's own ends with that question; a turn for him still asks for a message with a REACT line", () => {
  const turns = [{ role: 'user' as const, text: 'fill in the form at example.com' }];
  const check = renderConversation(turns, 'Answer with one word, YES or NO: do his lines ask for this errand?', true);
  assert.ok(!/next message to the owner|directive lines/.test(check), check);
  assert.match(check, /answer the app's check in <context>, in exactly the form it asks for, and nothing else/);
  assert.match(renderConversation(turns, 'note'), /Write your next message to the owner, with any directive lines, ending with your REACT line, and nothing else\.$/);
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

// Found on the owner's PC, 11 Dec 2026: an old copy left in a dot-folder by an npm update was picked, and it was 3x slower.
test('Windows: the copy the launcher names wins, and leftover dot-folders are never picked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'npm-bin2-'));
  const ai = join(dir, 'node_modules', '@anthropic-ai');
  const old = join(ai, '.claude-code-AbCd', 'node_modules', '@anthropic-ai', 'claude-code-win32-x64');
  const cur = join(ai, 'claude-code', 'node_modules', '@anthropic-ai', 'claude-code-win32-x64');
  for (const d of [old, cur]) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'claude.exe'), '');
  }
  writeFileSync(join(dir, 'claude.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\node_modules\\@anthropic-ai\\claude-code-win32-x64\\claude.exe" %*\r\n');
  const env = { PATH: dir };
  // The launcher line uses backslashes, which only resolve on Windows; the folder search must agree on any system.
  writeFileSync(join(dir, 'claude.cmd'), process.platform === 'win32' ? '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\node_modules\\@anthropic-ai\\claude-code-win32-x64\\claude.exe" %*' : '"%dp0%/node_modules/@anthropic-ai/claude-code/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe" %*');
  assert.equal(findClaude(env, 'win32'), join(cur, 'claude.exe'));
  writeFileSync(join(dir, 'claude.cmd'), 'node cli.js'); // a launcher that names no exe: fall back to the search
  assert.equal(findClaude(env, 'win32'), join(cur, 'claude.exe'));
});

test('Claude Code output: the result line is found among the stream lines', async () => {
  const { resultOf, userLine } = await import('../../src/agent/claude-proc.js');
  const out = '{"type":"system","subtype":"init"}\n{"type":"assistant"}\n{"type":"result","result":"ready","is_error":false,"total_cost_usd":0.01}\n';
  assert.equal(resultOf(out)?.result, 'ready');
  assert.equal(resultOf('Warning: something\n'), undefined);
  assert.equal(JSON.parse(userLine('a "b"\nc')).message.content[0].text, 'a "b"\nc');
});
