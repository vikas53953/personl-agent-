import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentBrain, NO_TOOLS, toolsMissing } from '../../src/agent/agent-brain.js';

// 27 Dec, golden chat 194 on his PC under load: a news question got "my lookup's down" and no search was made. Claude Code
// had gone on without the app's tool server, which it says only in its first line. The lines here are those of 2.1.358.
const init = (status: string, tools: string[]): string => JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: [{ name: 'hands', status, source: 'dynamic' }] });
const FAILED = init('failed', []);
const READY = init('connected', ['mcp__hands__web_search']);

test('TM-1: only a first line that names the tool server and holds none of its tools counts', () => {
  assert.equal(toolsMissing(FAILED), true);
  assert.equal(toolsMissing(READY), false);
  assert.equal(toolsMissing(init('pending', ['mcp__hands__web_search'])), false, 'its tools are there');
  assert.equal(toolsMissing(JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [] })), false, 'a process that was given no tool server');
  assert.equal(toolsMissing('{"type":"assistant","message":{"content":[{"type":"text","text":"\\"mcp_servers\\""}]}}'), false);
  assert.equal(toolsMissing('"mcp_servers" not JSON'), false);
});

test('TM-2: such a process is ended before its answer, and the next one answers; the tool server gets 90 s to connect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tools-missing-'));
  const script = join(dir, 'fake-claude.cjs');
  const once = join(dir, 'once');
  const say = (text: string): string => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text });
  writeFileSync(
    script,
    `const fs = require('node:fs');
process.stdin.resume().once('data', () => {
  const first = !fs.existsSync(${JSON.stringify(once)});
  fs.writeFileSync(${JSON.stringify(once)}, '');
  console.log(first ? ${JSON.stringify(FAILED)} : ${JSON.stringify(READY)});
  if (first) setTimeout(() => console.log(${JSON.stringify(say("my lookup's down"))}), 300);
  else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'waits ' + process.env.MCP_TIMEOUT }));
});`,
  );
  for (const early of [false, true]) {
    rmSync(once, { force: true });
    const brain = new AgentBrain(undefined, 'low', process.execPath, false, undefined, 'high', [script], 1);
    brain.earlyEnd = early;
    try {
      const ask = () => brain.run([{ role: 'user', text: 'bitcoin news today?' }], { call: async () => 'ok' });
      await assert.rejects(ask(), (e: unknown) => e instanceof Error && e.message === NO_TOOLS);
      assert.equal((await ask()).text, 'waits 90000');
    } finally {
      brain.close();
    }
  }
  rmSync(dir, { recursive: true, force: true });
});
