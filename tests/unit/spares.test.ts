import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeProc, SPARE_FREE_BYTES, memory } from '../../src/agent/claude-proc.js';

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
  assert.deepEqual(spareCounts(undefined, 'win32'), { lanes: 2, deep: 0, text: 1, reader: 1 });
  assert.deepEqual(spareCounts(undefined, 'linux'), { lanes: 2, deep: 2, text: 2, reader: 2 });
  assert.deepEqual(spareCounts('2,2,2,2', 'win32'), { lanes: 2, deep: 2, text: 2, reader: 2 });
  assert.deepEqual(spareCounts('1, 0, 1, 0', 'linux'), { lanes: 1, deep: 0, text: 1, reader: 0 });
  assert.deepEqual(spareCounts('9,9', 'win32'), { lanes: 2, deep: 0, text: 1, reader: 1 }, 'not understood: the default');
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
