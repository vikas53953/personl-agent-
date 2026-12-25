import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentBrain } from '../../src/agent/agent-brain.js';

// LP-2 follow-up: each process of a lane has a token of its own, and a lane's folder takes calls
// only from the process that serves the run open on it. A small script stands in for Claude Code.

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Stands in for Claude Code. It reads its own settings file (folder and token) as the real tool server would.
 * While it works on a message it does not end on SIGTERM, as a busy process does not; it only goes when it is killed.
 * - LATE-<ms>: still finishing a step when it is told to end, it sends one more tool call <ms> after its message, with its own token.
 * - CALL-<word>: makes the tool call echo {word}, then answers with what came back (after WAIT-<ms>, if given).
 */
const fakeClaude = (marks: string) => `
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const args = process.argv.slice(2);
const file = args[args.indexOf('--mcp-config') + 1];
const env = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.hands.env;
let busy = false;
process.on('SIGTERM', () => { if (!busy) process.exit(0); });
const call = (name, a) => {
  const id = crypto.randomBytes(12).toString('hex');
  fs.writeFileSync(path.join(env.HANDS_DIR, id + '.tmp'), JSON.stringify({ name, args: a, token: env.HANDS_TOKEN }));
  fs.renameSync(path.join(env.HANDS_DIR, id + '.tmp'), path.join(env.HANDS_DIR, id + '.req'));
  return id;
};
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', async () => {
  busy = true;
  const text = JSON.parse(input.trim()).message.content[0].text;
  console.log(JSON.stringify({ type: 'system', subtype: 'init' }));
  const late = /LATE-(\\d+)/.exec(text);
  if (late) {
    fs.appendFileSync(${JSON.stringify(marks)}, 'busy ');
    await new Promise((r) => setTimeout(r, Number(late[1])));
    call('send_picture', { html: '<b>from the stopped run</b>' });
    fs.appendFileSync(${JSON.stringify(marks)}, 'late ');
    await new Promise((r) => setTimeout(r, 900));
    process.exit(0);
  }
  const word = /CALL-(\\w+)/.exec(text)[1];
  const id = call('echo', { word });
  let answer = 'no answer';
  for (let i = 0; i < 300; i++) {
    await new Promise((r) => setTimeout(r, 20));
    if (!fs.existsSync(path.join(env.HANDS_DIR, id + '.res'))) continue;
    answer = JSON.parse(fs.readFileSync(path.join(env.HANDS_DIR, id + '.res'), 'utf8')).text;
    break;
  }
  await new Promise((r) => setTimeout(r, Number(/WAIT-(\\d+)/.exec(text)?.[1] ?? 0)));
  console.log(JSON.stringify({ type: 'result', is_error: false, result: word + ' got ' + answer + ' via ' + path.basename(file), usage: { input_tokens: 1, output_tokens: 1 } }));
});
`;

function kit(warm = false, lanes = 1) {
  const scripts = mkdtempSync(join(tmpdir(), 'hands-token-'));
  const marks = join(scripts, 'marks');
  writeFileSync(marks, '');
  const script = join(scripts, 'fake-claude.cjs');
  writeFileSync(script, fakeClaude(marks));
  const brain = new AgentBrain(undefined, 'low', process.execPath, warm, undefined, 'high', [script], lanes);
  const inside = brain as unknown as { cwd: string; lanes: { host: { dir: string } }[] };
  const said = () => readFileSync(marks, 'utf8');
  return { brain, scripts, marks, cwd: inside.cwd, dirs: inside.lanes.map((l) => l.host.dir), said, done: () => rmSync(scripts, { recursive: true, force: true }) };
}
const settingsFiles = (cwd: string) => (existsSync(cwd) ? readdirSync(cwd).filter((f) => f.endsWith('.json')) : []);

async function until(ok: () => boolean, ms = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (ok()) return true;
  return ok();
}

test('HT-1: a tool call the process of a stopped run sends late, with its own token, is dropped; the next run on the same lane is served its own calls', { skip: process.platform === 'win32' ? 'needs a process that ignores the stop signal; Windows ends it at once' : false, timeout: 20_000 }, async () => {
  const k = kit();
  try {
    await k.brain.start();
    const ctl = new AbortController();
    const oldCalls: string[] = [];
    const old = k.brain.run([{ role: 'user', text: 'LATE-300' }], { call: async (n) => (oldCalls.push(n), 'ok'), signal: ctl.signal });
    assert.ok(await until(() => k.said() === 'busy '), 'the old process is at work');
    ctl.abort();
    await assert.rejects(old, /stopped/);
    const newCalls: string[] = [];
    // The new run is still open when the old process sends its call.
    const fresh = await k.brain.run([{ role: 'user', text: 'CALL-new WAIT-1500' }], { call: async (n, a) => (newCalls.push(`${n}:${String(a.word ?? a.html)}`), 'handler-new') });
    assert.equal(k.said(), 'busy late ', 'the old process did send its call while the new run was open');
    assert.match(fresh.text, /^new got handler-new via hands-0-\d+\.json$/);
    assert.deepEqual(newCalls, ['echo:new'], 'only the new run\'s own call reached its handler');
    assert.deepEqual(oldCalls, [], 'and the stopped run\'s handler got nothing after it was stopped');
    // Each process's settings file goes with it.
    assert.ok(await until(() => settingsFiles(k.cwd).length === 0), `settings files left: ${settingsFiles(k.cwd).join(', ')}`);
  } finally {
    k.brain.close();
    k.done();
  }
});

test('HT-2: a run started again to think harder, on the same lane, never gets the call its first process sends late', { skip: process.platform === 'win32' ? 'needs a process that ignores the stop signal; Windows ends it at once' : false, timeout: 20_000 }, async () => {
  const k = kit();
  try {
    await k.brain.start();
    const calls: string[] = [];
    // The same handler for both, as the app gives: the first process's late call must still not be carried out twice or late.
    const call = async (n: string, a: Record<string, unknown>) => (calls.push(`${n}:${String(a.word ?? a.html)}`), `handler-${n}`);
    const ctl = new AbortController();
    const first = k.brain.run([{ role: 'user', text: 'LATE-250' }], { call, signal: ctl.signal });
    assert.ok(await until(() => k.said() === 'busy '));
    ctl.abort(); // think_deeper seen in the step stream: the run is ended and started again
    await assert.rejects(first, /stopped/);
    const deep = await k.brain.run([{ role: 'user', text: 'CALL-deep WAIT-1500' }], { call, deep: true });
    assert.equal(k.said(), 'busy late ');
    assert.match(deep.text, /^deep got handler-echo via /);
    assert.deepEqual(calls, ['echo:deep']);
  } finally {
    k.brain.close();
    k.done();
  }
});

test('HT-3: a warm process replaced after its waiting time (10 minutes), and the spare started when a run takes one, each answer to their own token', { timeout: 20_000 }, async () => {
  // The number kept ready is lower on Windows by default (SP-3): this test is about the full number.
  const spares = process.env.AGENT_SPARES;
  process.env.AGENT_SPARES = '2,2,2,2';
  const k = kit(true);
  try {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    await k.brain.start();
    k.brain.warmUp();
    await sleep0();
    const before = settingsFiles(k.cwd);
    assert.equal(before.length, 2, `one ready process and one thinking harder: ${before.join(', ')}`);
    // Ten minutes on (21 Dec: was four): the waiting processes are replaced by new ones, each with a new settings file and token.
    mock.timers.tick(10 * 60_000 + 1);
    mock.timers.reset();
    assert.ok(await until(() => settingsFiles(k.cwd).length === 2 && !settingsFiles(k.cwd).some((f) => before.includes(f))), `the old files go with their processes: ${settingsFiles(k.cwd).join(', ')} (was ${before.join(', ')})`);
    const after = settingsFiles(k.cwd);
    const calls: string[] = [];
    const call = async (n: string, a: Record<string, unknown>) => (calls.push(String(a.word)), 'handler');
    const a = await k.brain.run([{ role: 'user', text: 'CALL-a' }], { call });
    const used = /via (\S+)$/.exec(a.text)![1]!;
    assert.ok(after.includes(used), `the run took the replacement process (${used}), and its call was answered: ${a.text}`);
    assert.match(a.text, /^a got handler via /);
    // When that run was over the next one was started, with another token. That one serves the next run.
    const b = await k.brain.run([{ role: 'user', text: 'CALL-b' }], { call });
    assert.match(b.text, /^b got handler via /);
    assert.notEqual(/via (\S+)$/.exec(b.text)![1], used);
    assert.deepEqual(calls, ['a', 'b']);
  } finally {
    if (spares === undefined) delete process.env.AGENT_SPARES;
    else process.env.AGENT_SPARES = spares;
    mock.timers.reset();
    k.brain.close();
    k.done();
  }
});

/** Lets the processes started on setImmediate begin. */
const sleep0 = () => new Promise<void>((r) => setImmediate(r));

test('HT-4: close() leaves no folder behind, even with a stopped run\'s process still going', { timeout: 20_000 }, async () => {
  const k = kit(true, 3);
  await k.brain.start();
  k.brain.warmUp();
  const ctl = new AbortController();
  const old = k.brain.run([{ role: 'user', text: 'LATE-200' }], { call: async () => 'ok', signal: ctl.signal });
  assert.ok(await until(() => k.said() === 'busy '));
  ctl.abort();
  await assert.rejects(old, /stopped/);
  const fresh = await k.brain.run([{ role: 'user', text: 'CALL-x' }], { call: async () => 'fine' });
  assert.match(fresh.text, /^x got fine/);
  k.brain.close();
  try {
    assert.ok(await until(() => !existsSync(k.cwd)), 'the settings folder is gone');
    for (const dir of k.dirs) assert.ok(await until(() => !existsSync(dir)), 'and every lane\'s folder');
    // The stopped process sends its late call after close: it finds no folder, and none is made again.
    await until(() => k.said().includes('late'), 1500);
    await sleep(100);
    assert.ok(!existsSync(k.cwd) && k.dirs.every((d) => !existsSync(d)), 'nothing came back');
  } finally {
    k.done();
  }
});

test('HT-5: the tool server ends when its input closes (Claude Code ended or was killed), a call still waiting included', { timeout: 20_000 }, async () => {
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'hands-token-server-'));
  try {
    const file = fileURLToPath(new URL('../../src/agent/hands-mcp.js', import.meta.url));
    const child = spawn(process.execPath, [file], { env: { ...process.env, HANDS_DIR: dir, HANDS_TOKEN: 'c3'.repeat(24) } });
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'react', arguments: {} } })}\n`);
    // The call is written with the server's token, and nobody answers it.
    assert.ok(await until(() => readdirSync(dir).some((f) => f.endsWith('.req'))));
    const req = readdirSync(dir).find((f) => f.endsWith('.req'))!;
    assert.equal((JSON.parse(readFileSync(join(dir, req), 'utf8')) as { token: string }).token, 'c3'.repeat(24));
    child.stdin.end();
    const code = await Promise.race([exited, sleep(3000).then(() => 'still running' as const)]);
    assert.equal(code, 0, 'the server stayed behind after its input closed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
