import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { HandsHost } from '../../src/agent/hands-host.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { AgentBrain } from '../../src/agent/agent-brain.js';
import { ClaudeProc, STREAM_ARGS } from '../../src/agent/claude-proc.js';
import { cliArgs, sdkOptions, type ClaudeOptions } from '../../src/agent/claude-options.js';
import { unlessStopped, type MayUse } from '../../src/agent/sdk-child.js';
import type { OffChild } from '../../src/agent/off-thread.js';
import { onlyFromPages, webRead } from '../../src/agent/web-pages.js';
import { tmpdir } from 'node:os';

// The Agent SDK way (docs/feel/M12-split.md, step 3): the tools are served inside the bot, under the rule of the folder.

test('SDK-1: a tool call is carried out only for the process that serves the open run, and never once the run is over', async () => {
  const host = new HandsHost();
  const [mine, old] = [randomBytes(24).toString('hex'), randomBytes(24).toString('hex')];
  const done: string[] = [];
  try {
    assert.equal((await host.callFrom(mine, 'recall', {})).isError, true, 'before the run');
    host.begin(async (name) => (done.push(name), 'ok'), mine);
    assert.deepEqual(await host.callFrom(mine, 'recall', {}), { text: 'ok', isError: false });
    assert.equal((await host.callFrom(old, 'set_reminder', {})).isError, true, 'a process of an earlier run');
    assert.equal((await host.callFrom(mine, 'send_file', { content: 'x'.repeat(8_000_001) })).isError, true, 'too big, as from the folder');
    host.end();
    assert.equal((await host.callFrom(mine, 'recall', {})).isError, true, 'after the run');
    assert.deepEqual(done, ['recall']);
  } finally {
    host.stop();
  }
});

test('SDK-2: it is off unless AGENT_SDK=1', () => {
  const had = process.env.AGENT_SDK;
  const is = (v?: string): boolean => {
    if (v === undefined) delete process.env.AGENT_SDK;
    else process.env.AGENT_SDK = v;
    const b = new AgentBrain(undefined, 'low', 'nothing');
    b.close();
    return b.sdk;
  };
  try {
    assert.deepEqual([is(), is('0'), is('yes'), is('1')], [false, false, false, true]);
  } finally {
    if (had === undefined) delete process.env.AGENT_SDK;
    else process.env.AGENT_SDK = had;
  }
});

/** A process as sdk-child.ts gives one, that says it stopped when `free` is called. */
function slowToStop(): { child: OffChild; free: () => void; asked: () => boolean } {
  let free = (): void => undefined;
  let asked = false;
  const child: OffChild = {
    pid: 1, gone: false, code: null, onData: undefined, onEnd: undefined, onSpawned: undefined, onSlow: undefined,
    end: () => undefined,
    kill: () => undefined,
    killNow: () => undefined,
    stop: () => ((asked = true), new Promise((go) => (free = () => go('said so')))),
  };
  return { child, free: () => free(), asked: () => asked };
}

test('SDK-3: a stopped request is over only once the model has stopped, and nothing it still writes is passed on', async () => {
  const p = slowToStop();
  const proc = new ClaudeProc('nothing', () => ({ args: [], open: () => p.child }), tmpdir(), 'a test');
  const lines: string[] = [];
  const ctl = new AbortController();
  let over: string | undefined;
  const run = proc.run('hi', ctl.signal, 5000, [], (l) => lines.push(l)).then(() => (over = 'answered'), (e: Error) => (over = e.message));
  p.child.onData?.('{"type":"one"}\n');
  ctl.abort();
  assert.equal(p.asked(), true, 'the model is asked at once');
  p.child.onData?.('{"type":"two"}\n{"type":"result","result":"late"}\n');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(over, undefined, 'not over while it still works');
  p.free();
  await run;
  assert.equal(over, 'stopped');
  assert.deepEqual(lines, ['{"type":"one"}']);
  proc.close();
});

test('SDK-4: both ways are made from the same limits, and no process gets tools of Claude Code beside the reader', () => {
  const o: ClaudeOptions = { tools: [], disallowedTools: ['mcp__*'], strictMcpConfig: true, settingSources: ['project'], permissionPrompts: 'none', maxTurns: 1, effort: 'low', systemPrompt: 'p', model: undefined };
  assert.deepEqual(cliArgs(o), ['-p', '--tools', '', '--disallowedTools', 'mcp__*', '--strict-mcp-config', '--setting-sources', 'project', '--disable-slash-commands', '--no-session-persistence', '--permission-prompts', 'none', '--max-turns', '1', '--effort', 'low', '--system-prompt', 'p', ...STREAM_ARGS]);
  assert.deepEqual(sdkOptions(o), { tools: [], disallowedTools: ['mcp__*'], strictMcpConfig: true, settingSources: ['project'], permissionPrompts: 'none', maxTurns: 1, effort: 'low', systemPrompt: 'p', extraArgs: { 'disable-slash-commands': null }, persistSession: false, title: 'chat' });
});

test('SDK-5: a yes that comes after his stop is a no, and after a stop the gate is not asked at all', async () => {
  let stopped = false;
  let asked = 0;
  let answer = (_: MayUse): void => undefined;
  const ask = unlessStopped(() => (asked++, new Promise((go) => (answer = go))), () => stopped);
  const yes: MayUse = { behavior: 'allow', updatedInput: { title: 'tea' } };
  const first = ask('mcp__app__create', {}, { toolUseID: '1' });
  answer(yes);
  assert.deepEqual(await first, yes);
  const second = ask('mcp__app__create', {}, { toolUseID: '2' });
  stopped = true;
  answer(yes);
  assert.equal((await second).behavior, 'deny');
  assert.equal((await ask('mcp__app__create', {}, { toolUseID: '3' })).behavior, 'deny');
  assert.equal(asked, 2);
});

// Without these lines the link check has nothing to look in and lets every link pass. The real SDK is shown by sdk-users-probe.js ("a fact beside the wrong page").
test('SDK-6: the pages the web reader opened reach the link check, and a fact beside the wrong page gets the page that says it', async () => {
  const p = slowToStop();
  const proc = new ClaudeProc('nothing', () => ({ args: [], open: () => p.child }), tmpdir(), 'a test');
  const said = 'Tea is 4,321 a chest.\nFacts:\n- Tea costs 4,321 rupees a chest | as of today | https://wrong.example/tea';
  const from = { parent_tool_use_id: null, session_id: 's', uuid: 'u' };
  const run = proc.run('hi', undefined, 5000);
  for (const m of [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'WebFetch', input: { url: 'https://right.example/tea', prompt: 'price' } }] }, ...from },
    { type: 'user', message: { role: 'user', content: [{ tool_use_id: 't1', type: 'tool_result', content: 'Tea costs 4,321 rupees a chest today.' }] }, ...from, tool_use_result: { code: 200 } },
    { type: 'result', subtype: 'success', is_error: false, result: said, ...from },
  ])
    p.child.onData?.(`${JSON.stringify(m)}\n`);
  p.child.onEnd?.();
  const read = webRead(await run);
  assert.deepEqual(read.pages.map((x) => x.url), ['https://right.example/tea']);
  const kept = onlyFromPages(said, read);
  assert.equal(kept.moved, 1);
  assert.ok(kept.text.includes('https://right.example/tea') && !kept.text.includes('wrong.example'));
  proc.close();
});

// The real SDK is shown by sdk-users-probe.js ("a yes or no question of the app's own").
test("SDK-7: one question of the app's own ends with that question when the process is the SDK's, and a turn for him does not", async () => {
  for (const check of [true, false]) {
    const p = slowToStop();
    let given = '';
    p.child.end = (input) => {
      given = input;
      p.child.onData?.('{"type":"result","subtype":"success","is_error":false,"result":"YES"}\n');
      p.child.onEnd?.();
    };
    const brain = new ClaudeCodeBrain(undefined, 'low', 'nothing');
    brain.close();
    const proc = new ClaudeProc('nothing', () => ({ args: [], open: () => p.child }), tmpdir(), 'a test');
    Object.assign(brain, { proc });
    assert.equal((await brain.reply([{ role: 'user', text: 'fill in the form' }], { note: 'YES or NO?', check })).text, 'YES');
    assert.equal(given.includes("Now answer the app's check in <context>"), check);
    assert.equal(given.includes('Write your next message to the owner'), !check);
    proc.close();
  }
});
