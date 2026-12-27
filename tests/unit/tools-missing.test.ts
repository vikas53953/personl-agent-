import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentBrain, LOST_CALL, LOST_CALL_NOTE, NO_TOOLS, toolCalled, toolsMissing, type HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { App } from '../../src/app.js';
import { FEEL_ON } from '../../src/feel.js';
import { Store } from '../../src/store.js';
import type { BrainOptions, BrainReply, ChatTurn } from '../../src/types.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// 27 Dec, golden chat 194 on his PC: a news question got "my lookup's down" and no search was made. Claude Code can go on without
// the app's tool server, which it says only in its first line (TM-1, TM-2). In that chat the server was connected, and the
// model's call never reached the app (TM-3). The lines here are those of 2.1.358.
const init = (status: string, tools: string[]): string => JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: [{ name: 'hands', status, source: 'dynamic' }] });
const FAILED = init('failed', []);
const READY = init('connected', ['mcp__hands__web_search']);

test('TM-1: only a first line that names the tool server and holds none of its tools counts', () => {
  assert.equal(toolsMissing(FAILED), true);
  assert.equal(toolsMissing(init('connected', [])), true, 'the Agent SDK way: the server is inside the bot, and gave no tools');
  assert.equal(toolsMissing(READY), false);
  assert.equal(toolsMissing(init('pending', ['mcp__hands__web_search'])), false, 'its tools are there');
  assert.equal(toolsMissing(init('pending', [])), false, 'its tools may still come');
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

test('TM-3: a call to a tool that is not there never reaches the app: that answer is not taken, and the log names the tool', async () => {
  const start = (name: string): string => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name, input: {} } }, parent_tool_use_id: null });
  assert.equal(toolCalled(start('web_search')), 'web_search');
  assert.equal(toolCalled(READY), undefined);
  assert.equal(toolCalled('{"type":"user","message":{"content":"\\"content_block_start\\" \\"tool_use\\""}}'), undefined);
  const dir = mkdtempSync(join(tmpdir(), 'tools-missing-'));
  const script = join(dir, 'fake-claude.cjs');
  const lines = [READY, start('web_search\nx'), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: "my lookup's down" })];
  writeFileSync(script, `process.stdin.resume().once('data', () => console.log(${JSON.stringify(lines.join('\n'))}));`);
  const brain = new AgentBrain(undefined, 'low', process.execPath, false, undefined, 'high', [script], 1);
  const said: string[] = [];
  brain.timing = (l) => said.push(l);
  try {
    await assert.rejects(brain.run([{ role: 'user', text: 'bitcoin news today?' }], { call: async () => 'ok' }), (e: unknown) => e instanceof Error && e.message === LOST_CALL);
    assert.ok(said.includes('a tool that is not there was called: web_searchx'), said.join(' | '));
  } finally {
    brain.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TM-4: the try after a lost call is told the full names, a try after another failure is not', async () => {
  for (const [why, told] of [[LOST_CALL, true], ['claude -p failed', false]] as const) {
    const notes: string[] = [];
    const hands: HandsRunner = {
      async run(_h: ChatTurn[], opts: BrainOptions & { call: ToolCall }): Promise<BrainReply> {
        notes.push(opts.note ?? '');
        if (notes.length === 1) throw new Error(why);
        return { text: 'here you go', model: 'fake', inputTokens: 1, outputTokens: 1 };
      },
    };
    const channel = new FakeChannel();
    const app = new App(new Store(':memory:'), new FakeBrain(), channel, () => new Date('2026-12-27T01:00:00Z'), { timeZone: 'Asia/Kolkata', hands, feel: { ...FEEL_ON, burstMs: 0, bubbleMs: 0 } });
    const code = app.gate.newPairingCode();
    await app.enqueue(msg('1001', '/start'));
    await app.enqueue(msg('1001', code));
    await app.enqueue({ ...msg('1001', 'bitcoin news today?'), messageId: '101' });
    assert.equal(channel.sent.at(-1)?.text, 'here you go');
    assert.deepEqual(notes.map((n) => n.includes(LOST_CALL_NOTE)), [false, told], why);
  }
});
