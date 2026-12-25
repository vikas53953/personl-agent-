import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import type { BrainReply } from '../../src/types.js';
import { FakeBrain, FakeChannel } from './helpers.js';

// 26 Dec 2026: a check made beside the answer that hangs is not waited for its whole 90 s (one did hang in chat 154, 25 Dec).
const good = (text: string): BrainReply => ({ text, model: 'fake', inputTokens: 1, outputTokens: 1 });
/** Hangs until it is ended, like a process that never speaks. */
const hang = (signal: AbortSignal): Promise<BrainReply> => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('stopped')), { once: true }));

function make() {
  const store = new Store(':memory:');
  const app = new App(store, new FakeBrain(), new FakeChannel(), () => new Date('2026-12-26T06:00:00Z'), { timeZone: 'Asia/Kolkata', checkLateMs: 40 });
  const a = app as unknown as { epoch: number; flights: Set<unknown>; askBeside(epoch: number, call: (s: AbortSignal) => Promise<BrainReply>, signal?: AbortSignal): Promise<BrainReply | undefined> };
  const errors = (): string[] => store.auditRows().filter((r) => r.kind === 'error').map((r) => r.detail);
  return { a, store, errors };
}

test('CB-1: a first call that hangs is asked once more beside it, the good answer counts and the hung one is ended', async () => {
  const { a, store, errors } = make();
  const seen: AbortSignal[] = [];
  const r = await a.askBeside(a.epoch, (s) => (seen.push(s), seen.length === 1 ? hang(s) : Promise.resolve(good('REMIND'))));
  assert.equal(r?.text, 'REMIND');
  assert.equal(seen.length, 2);
  assert.ok(seen[0]!.aborted, 'the hung call is ended');
  await new Promise((x) => setTimeout(x, 5));
  assert.equal(a.flights.size, 0);
  assert.deepEqual(errors(), []);
  assert.ok(store.auditRows().some((x) => x.detail.startsWith('a check beside the answer has said nothing for 40 ms')));
  assert.ok(store.auditRows().some((x) => /the second call answered, \d+ ms after/.test(x.detail)));
});

test('CB-2: the first call may still win, slow as it is; there are never more than two', async () => {
  const { a } = make();
  let n = 0;
  const r = await a.askBeside(a.epoch, (s) => (++n === 1 ? new Promise((ok) => setTimeout(() => ok(good('first')), 90)) : hang(s)));
  assert.equal(r?.text, 'first');
  assert.equal(n, 2);
});

test('CB-3: a call that fails is asked again at once; two failures end it, each one logged', async () => {
  const { a, errors } = make();
  let n = 0;
  assert.equal((await a.askBeside(a.epoch, async () => (++n === 1 ? Promise.reject(new Error('claude -p failed')) : good('ok'))))?.text, 'ok');
  assert.equal(errors().length, 1);
  assert.equal(await a.askBeside(a.epoch, () => Promise.reject(new Error('claude -p failed'))), undefined);
  assert.equal(errors().length, 3);
  // The first hangs and the second fails: the first is still waited for.
  n = 0;
  const r = await a.askBeside(a.epoch, () => (++n === 1 ? new Promise((ok) => setTimeout(() => ok(good('late')), 90)) : Promise.reject(new Error('claude -p failed'))));
  assert.equal(r?.text, 'late');
  assert.equal(n, 2);
});

test('CB-4: nobody waits any more: it ends at once, both calls are ended and nothing is logged as a failure', async () => {
  const { a, errors } = make();
  const ctl = new AbortController();
  const seen: AbortSignal[] = [];
  const p = a.askBeside(a.epoch, (s) => (seen.push(s), hang(s)), ctl.signal);
  await new Promise((x) => setTimeout(x, 60));
  ctl.abort();
  assert.equal(await p, undefined);
  assert.deepEqual(seen.map((s) => s.aborted), [true, true]);
  assert.deepEqual(errors(), []);
  assert.equal(await a.askBeside(a.epoch, () => Promise.resolve(good('x')), ctl.signal), undefined, 'nor is one started');
});
