import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OffChild } from '../../src/agent/off-thread.js';
import { ClaudeProc, SPARE_FREE_BYTES, memory, procNotes } from '../../src/agent/claude-proc.js';

const plenty = (): number => 8 * 1024 ** 3;
memory.free = plenty;

// A stand-in for Claude Code: prints its own process id in a result line once it has read its input.
const dir = mkdtempSync(join(tmpdir(), 'spares-'));
const script = join(dir, 'fake.mjs');
writeFileSync(script, `process.stdin.resume(); process.stdin.on('end', () => { console.log(JSON.stringify({ type: 'result', result: String(process.pid) })); });`);
// A process is started on a thread of its own (src/agent/off-thread.ts), so its id is known a moment after it is asked for.
const started = async (proc: ClaudeProc): Promise<{ child: { pid: number }; startedAt: number }[]> => {
  const spares = (proc as unknown as { spares: { child: { pid: number | undefined }; startedAt: number }[] }).spares;
  for (let i = 0; i < 200 && spares.some((r) => r.child.pid === undefined); i++) await new Promise((r) => setTimeout(r, 25));
  return spares as { child: { pid: number }; startedAt: number }[];
};
const pidOf = (out: string): number => Number((JSON.parse(out.trim().split('\n').pop()!) as { result: string }).result);

test('SP-1: with two kept, two requests in a row are both served by a process that was already waiting', async () => {
  const proc = new ClaudeProc(process.execPath, () => [script], dir, 'fake', true, 2);
  try {
    proc.warmUp();
    const waiting = new Set((await started(proc)).map((r) => r.child.pid));
    assert.equal(waiting.size, 2);
    const [a, b] = await Promise.all([proc.run('x', undefined, 10_000), proc.run('y', undefined, 10_000)]);
    assert.ok(waiting.has(pidOf(a)) && waiting.has(pidOf(b)) && pidOf(a) !== pidOf(b));
  } finally {
    proc.close();
  }
});

test('SP-2 (review, 20 Dec): a spare that waited too long is passed over for the ready one behind it, not for a cold start', async () => {
  const proc = new ClaudeProc(process.execPath, () => [script], dir, 'fake', true, 2);
  try {
    proc.warmUp();
    const spares = await started(proc);
    const fresh = spares[1]!.child.pid;
    spares[0]!.startedAt = Date.now() - 30 * 60_000; // as after a sleep of the PC
    assert.equal(pidOf(await proc.run('x', undefined, 10_000)), fresh);
  } finally {
    proc.close();
  }
});

test('SP-3 (21 Dec): how many processes wait ready: fewer on Windows by default, and AGENT_SPARES sets it', async () => {
  const { spareCounts } = await import('../../src/agent/claude-proc.js');
  assert.deepEqual(spareCounts(undefined, 'win32'), { lanes: 2, deep: 0, text: 2, reader: 1 });
  assert.deepEqual(spareCounts(undefined, 'linux'), { lanes: 2, deep: 2, text: 2, reader: 2 });
  assert.deepEqual(spareCounts('2,2,2,2', 'win32'), { lanes: 2, deep: 2, text: 2, reader: 2 });
  assert.deepEqual(spareCounts('1, 0, 1, 0', 'linux'), { lanes: 1, deep: 0, text: 1, reader: 0 });
  assert.deepEqual(spareCounts('9,9', 'win32'), { lanes: 2, deep: 0, text: 2, reader: 1 }, 'not understood: the default');
  assert.deepEqual(spareCounts(',,,', 'linux'), { lanes: 2, deep: 2, text: 2, reader: 2 }, 'empty fields are not zeros');
});

test('SP-4 (25 Dec): with little memory free only one answer process waits, and two again once there is room', async () => {
  const { AgentBrain } = await import('../../src/agent/agent-brain.js');
  const was = process.env.AGENT_SPARES;
  process.env.AGENT_SPARES = '2,0,1,1';
  const brain = new AgentBrain(undefined, 'low', process.execPath, true, script, 'high', [script]);
  const notes: string[] = [];
  brain.timing = (l) => notes.push(l);
  const waiting = (): number => (brain as unknown as { lanes: { proc: ClaudeProc }[] }).lanes.filter((l) => l.proc.hasSpare()).length;
  try {
    await brain.start();
    memory.free = () => SPARE_FREE_BYTES - 1;
    brain.warmUp();
    assert.equal(waiting(), 1);
    assert.ok(notes.includes('lane 1: 0 waiting processes kept, 2.5 GB of memory free'), notes.join('|'));
    memory.free = plenty;
    brain.warmUp();
    assert.equal(waiting(), 2);
  } finally {
    memory.free = plenty;
    if (was === undefined) delete process.env.AGENT_SPARES;
    else process.env.AGENT_SPARES = was;
    brain.close();
  }
});

test('SP-5 (26 Dec): a request whose model does not start in time ends early; one that has started is left alone', async () => {
  const file = join(dir, 'slow.mjs');
  // Prints its first line when the message is in, the model's start after START ms, the answer 150 ms after that.
  writeFileSync(file, `let t = ''; process.stdin.on('data', (d) => (t += d)); process.stdin.on('end', async () => { const wait = (n) => new Promise((r) => setTimeout(r, n));
    const [line, start] = /T(\\d+)-(\\d+)/.exec(t).slice(1).map(Number); await wait(line); console.log(JSON.stringify({ type: 'system' })); await wait(start);
    console.log(JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } })); await wait(600); console.log(JSON.stringify({ type: 'result', result: 'answer' })); });`);
  const proc = new ClaudeProc(process.execPath, () => [file], dir, 'fake', false);
  const run = (text: string, stall?: { lineMs: number; modelMs: number }): Promise<string> => proc.run(text, undefined, 10_000, [], undefined, undefined, undefined, stall);
  try {
    await assert.rejects(run('T0-5000', { lineMs: 3000, modelMs: 200 }), /the model had not started \d+ ms after/);
    await assert.rejects(run('T5000-0', { lineMs: 300, modelMs: 5000 }), /the model had not started/);
    assert.match(await run('T0-50', { lineMs: 3000, modelMs: 500 }), /answer/, 'started in time, and then as long as it takes');
    assert.match(await run('T0-900'), /answer/, 'no limit when none is given');
  } finally {
    proc.close();
  }
});

test('SP-6 (26 Dec): a process that never speaks is given up after 12 s when another lane has a ready one, after 35 s when none has', async () => {
  const { AgentBrain } = await import('../../src/agent/agent-brain.js');
  const brain = new AgentBrain(undefined, 'low', process.execPath, false, script);
  type P = { run: (...a: unknown[]) => Promise<string>; spareAge: () => number | undefined };
  const lanes = (brain as unknown as { lanes: { proc: P }[] }).lanes;
  const seen: unknown[] = [];
  for (const l of lanes) l.proc.run = async (...a) => (seen.push(a[7]), JSON.stringify({ type: 'result', is_error: false, result: 'ok', usage: {} }));
  const ask = (stall: boolean) => brain.run([{ role: 'user', text: 'good night' }], { call: async () => '', stall });
  try {
    await ask(true);
    lanes[0]!.proc.spareAge = () => 30_000;
    lanes[1]!.proc.spareAge = () => 4_000;
    await ask(true);
    lanes[1]!.proc.spareAge = () => 15_000;
    await ask(true);
    await ask(false);
    assert.deepEqual(seen, [{ lineMs: 35_000, modelMs: 25_000 }, { lineMs: 35_000, modelMs: 25_000 }, { lineMs: 12_000, modelMs: 25_000 }, undefined]);
  } finally {
    brain.close();
  }
});

test('SP-7 (28 Dec): the log also says which process served a check, how old it was and when it first spoke', async () => {
  const notes: string[] = [];
  procNotes.note = (l) => void notes.push(l);
  const proc = new ClaudeProc(process.execPath, () => [script], dir, 'the check', true, 1);
  try {
    proc.warmUp();
    await started(proc);
    await proc.run('x', undefined, 10_000);
    const said = notes.filter((l) => /first line/.test(l));
    assert.equal(said.length, 1, notes.join('\n'));
    assert.match(said[0]!, /^the check: a ready process, \d+ ms old; its first line \d+ ms/);
  } finally {
    proc.close();
    delete procNotes.note;
  }
});

test('SP-8 (28 Dec): one ended because its answer was no longer wanted is not logged as an error; one that ran out of time is', async () => {
  const notes: string[] = [];
  procNotes.note = (l) => void notes.push(l);
  const silent = join(dir, 'silent.mjs');
  writeFileSync(silent, 'process.stdin.resume(); setInterval(() => undefined, 1000);');
  const proc = new ClaudeProc(process.execPath, () => [silent], dir, 'the reaction picker', false, 1);
  try {
    const stop = new AbortController();
    const run = proc.run('x', stop.signal, 10_000);
    setTimeout(() => stop.abort(), 200);
    await assert.rejects(run, /stopped/);
    await assert.rejects(proc.run('x', undefined, 300), /timed out/);
    const said = notes.filter((l) => /first line/.test(l));
    assert.equal(said.length, 2, notes.join('\n'));
    assert.match(said[0]!, /; stopped, its answer was no longer wanted$/);
    assert.doesNotMatch(said[0]!, /error/);
    assert.match(said[1]!, /; ended with an error: Error: the reaction picker timed out$/);
  } finally {
    proc.close();
    delete procNotes.note;
  }
});

test('SP-9 (28 Dec): what an error itself says never reaches the log, it can hold chat text or a path', async () => {
  const notes: string[] = [];
  procNotes.note = (l) => void notes.push(l);
  const child: OffChild = { pid: 1, gone: false, code: null, onData: undefined, onEnd: undefined, onSpawned: undefined, onSlow: undefined, kill: () => undefined, killNow: () => undefined, end: () => void setImmediate(() => child.onEnd?.(new Error('bad input: "gym with Asha at 6"'))) };
  const proc = new ClaudeProc('/home/someone/claude', () => ({ args: [], open: () => child }), dir, 'the reaction picker', false, 1);
  try {
    await assert.rejects(proc.run('x', undefined, 10_000), /Asha/, 'the caller still gets it whole');
    const said = notes.filter((l) => /first line/.test(l));
    assert.equal(said.length, 1, notes.join('\n'));
    assert.match(said[0]!, /; ended with an error: Error: could not start the reaction picker$/);
    assert.doesNotMatch(notes.join('\n'), /Asha|gym|someone/);
  } finally {
    proc.close();
    delete procNotes.note;
  }
});
