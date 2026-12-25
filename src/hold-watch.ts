import { createHook, executionAsyncResource } from 'node:async_hooks';
import child from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { freemem } from 'node:os';
import { PerformanceObserver } from 'node:perf_hooks';
import threads, { Worker } from 'node:worker_threads';

/**
 * Says in the log when the bot could not move, and what held it.
 *
 * Why (25 Dec 2026): the bot stood still for 53 s after a restart and for 35 s after an answer on the owner's PC, in two
 * different builds, and the log gave only the length. Three numbers tell the causes apart:
 * - own work: the time its thread was really busy. High = the bot's own code. Low = it was made to wait.
 * - another thread of the same program that does nothing but tick. Also late = the whole program, or the PC, was held.
 * - the slowest steps in that time, by name and place in our code, added up per place: fifty folders removed one after the
 *   other hold the bot as long as one big one. Long = a file was held (a scanner, a slow disk).
 * - how busy the PC's processors were in that time, and how much memory was free at its end.
 * - steps too short to be named, added up, when they come to something.
 * - clearing up its own memory, and how often a piece of memory had to be fetched: on 26 Dec it stood still for 28 s while drawing a
 *   picture with 0.4 GB free, hardly working and with no slow step. Many thousands = its memory had been put on the disk.
 * And how many requests of his were being worked on. Never a path, a command, an SQL text or anything of the chat.
 */
type Step = (...a: unknown[]) => unknown;

/** A step shorter than this is not kept. */
const STEP_MS = 50;

interface Total {
  ms: number;
  times: number;
}
let slow = new Map<string, Total>();
/** The steps shorter than STEP_MS, together. */
let short: Total = { ms: 0, times: 0 };
let patched = false;

/** The place in our own code that took the step, as "file.js:12". Asked for only after a slow step: it costs something. */
function place(): string {
  for (const line of (new Error().stack ?? '').split('\n').slice(1)) {
    if (line.includes('node_modules') || line.includes('node:') || /[\\/]hold-watch\.js/.test(line)) continue;
    const hit = /([\w.-]+\.js):(\d+):\d+\)?\s*$/.exec(line);
    if (hit) return `${hit[1]}:${hit[2]}`;
  }
  return 'an unknown place';
}

function took(name: string, ms: number): void {
  if (ms < STEP_MS) return void (short = { ms: short.ms + ms, times: short.times + 1 });
  const key = `${name} at ${place()}`;
  const t = slow.get(key) ?? { ms: 0, times: 0 };
  slow.set(key, { ms: t.ms + ms, times: t.times + 1 });
}

function timed(name: string, f: Step): Step {
  const g = function (this: unknown, ...a: unknown[]): unknown {
    const began = performance.now();
    try {
      return f.apply(this, a);
    } finally {
      took(name, performance.now() - began);
    }
  };
  return Object.assign(g, f);
}

/** The app's own file and database steps and program starts, on this thread, are timed from here on. What they do does not change. */
function timeSteps(): void {
  if (patched) return;
  patched = true;
  const files = fs as unknown as Record<string, Step>;
  for (const k of Object.keys(files)) if (k.endsWith('Sync') && typeof files[k] === 'function') files[k] = timed(k, files[k]!);
  const starts = child as unknown as Record<string, Step>;
  for (const k of ['spawn', 'spawnSync', 'execFileSync', 'execSync']) starts[k] = timed('start of a program', starts[k]!);
  // Every program is started from a small thread of its own (off-thread.ts): making that thread is still done here.
  threads.Worker = class extends Worker {
    constructor(...a: ConstructorParameters<typeof Worker>) {
      const began = performance.now();
      super(...a);
      took('start of a thread', performance.now() - began);
    }
  };
  // Ending a program or a thread, and handing work to a thread, can wait for the system too (25 Dec: 2.5 s with no step named).
  const own = process as unknown as { kill: Step };
  own.kill = timed('end of a program', own.kill);
  for (const [what, proto, k] of [
    ['end of a program', child.ChildProcess.prototype, 'kill'],
    ['end of a thread', Worker.prototype, 'terminate'],
    ['message to a thread', Worker.prototype, 'postMessage'],
  ] as const) {
    const o = proto as unknown as Record<string, Step>;
    o[k] = timed(what, o[k]!);
  }
  syncBuiltinESMExports();
  for (const [what, proto, names] of [
    ['database', DatabaseSync.prototype, ['exec', 'prepare']],
    ['database', StatementSync.prototype, ['run', 'get', 'all']],
  ] as const) {
    const o = proto as unknown as Record<string, Step>;
    for (const k of names) o[k] = timed(`${what} ${k}`, o[k]!);
  }
}

/**
 * Only for a trial (AGENT_HOLD_DEEP=1; it slows everything a little): the kind of call-back that took long, such as "Timeout" or
 * "MessagePort", also when no step in it can be named. A hold with none at all was outside our code: in Node itself.
 */
function timeCallbacks(): void {
  let began = 0;
  let kind = '';
  createHook({
    before() {
      began = performance.now();
      kind = (executionAsyncResource() as object | undefined)?.constructor?.name ?? 'unknown';
    },
    after() {
      const ms = performance.now() - began;
      if (began > 0 && ms >= CALLBACK_MS) slow.set(`a ${kind} call-back`, { ms: ms + (slow.get(`a ${kind} call-back`)?.ms ?? 0), times: 1 + (slow.get(`a ${kind} call-back`)?.times ?? 0) });
      began = 0;
    },
  }).enable();
}
const CALLBACK_MS = 300;

/** How often the program touched memory that was not at hand (Windows counts them all here). */
const faultsNow = (): number => process.resourceUsage().majorPageFault;

/** Time this thread was busy, in ms; the whole program's where this Node cannot tell them apart. */
function busyMs(): number {
  const p = process as unknown as { threadCpuUsage?: () => { user: number; system: number } };
  const u = p.threadCpuUsage ? p.threadCpuUsage() : process.cpuUsage();
  return (u.user + u.system) / 1000;
}

export interface Hold {
  ms: number;
  busy: number;
  other: number | undefined;
  steps: ReadonlyMap<string, Total>;
  short: Total;
  working: number;
  /** How busy the PC was, in percent. */
  pc: number | undefined;
  freeMb: number;
  /** Clearing up its own memory in that time, in ms. */
  gc?: number;
  /** Pieces of memory fetched in that time. */
  faults?: number;
}

export function holdLine(h: Hold): string {
  const r = Math.round;
  const steps = [...h.steps]
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 3)
    .map(([name, t]) => `${name} ${r(t.ms)} ms${t.times > 1 ? ` (${t.times} times)` : ''}`);
  if (h.short.ms >= SHORT_SAID_MS) steps.push(`${h.short.times} short steps together ${r(h.short.ms)} ms`);
  return `held: the bot itself could not move for ${r(h.ms)} ms (own work ${r(h.busy)} ms, another thread stood still ${h.other === undefined ? 'not known' : `${r(h.other)} ms`}, slowest steps: ${steps.join(', ') || 'none'}; the PC was ${h.pc === undefined ? 'not known to be' : `${r(h.pc)} %`} busy, ${r(h.freeMb)} MB of memory free${h.gc === undefined ? '' : `, ${r(h.gc)} ms clearing up memory`}${h.faults === undefined ? '' : `, ${h.faults} pieces of memory fetched`}; requests being worked on: ${h.working})`;
}

const SHORT_SAID_MS = 200;
const BEAT_MS = 500;
/**
 * The second thread. shared[0]: the longest it stood still. [1]: asked to look at the processors (1 = from here on, 2 = and say how
 * busy they were since the last look). [2]: that answer in percent, or -1. The bot's own thread never asks the system itself:
 * listing the processors is a slow question on Windows, and a wait in it would be one more hold.
 */
const TICKER = `const { workerData } = require('node:worker_threads');
const { cpus } = require('node:os');
const s = new Int32Array(workerData);
const look = () => { let busy = 0, all = 0; for (const { times: t } of cpus()) { const b = t.user + t.nice + t.sys + t.irq; busy += b; all += b + t.idle; } return { busy, all }; };
let last = look();
let at = Date.now();
setInterval(() => {
  const late = Date.now() - at - ${BEAT_MS};
  if (late > Atomics.load(s, 0)) Atomics.store(s, 0, late);
  const ask = Atomics.exchange(s, 1, 0);
  if (ask > 0) {
    const p = look();
    if (ask === 2) Atomics.store(s, 2, p.all > last.all ? Math.round((100 * (p.busy - last.busy)) / (p.all - last.all)) : -1);
    last = p;
  }
  at = Date.now();
}, ${BEAT_MS});`;

/** Starts the watch. `note` gets one line per hold longer than `overMs`; `working` is asked when it is over. Returns a stop. */
export function watchHolds(note: (line: string) => void, overMs = 2000, working: () => number = () => 0): () => void {
  timeSteps();
  if (process.env.AGENT_HOLD_DEEP?.trim() === '1') timeCallbacks();
  const cleared: { at: number; ms: number }[] = [];
  const gc = new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (e.duration >= 20) cleared.push({ at: e.startTime, ms: e.duration });
    cleared.splice(0, Math.max(0, cleared.length - 200));
  });
  gc.observe({ entryTypes: ['gc'] });
  const shared = new SharedArrayBuffer(12);
  const gap = new Int32Array(shared);
  Atomics.store(gap, 2, -1);
  let other = true;
  let ticker: Worker | undefined;
  try {
    ticker = new Worker(TICKER, { eval: true, workerData: shared, execArgv: [] });
    ticker.on('error', () => (other = false));
    ticker.unref();
  } catch {
    other = false;
  }
  let beatAt = Date.now();
  let busyAt = busyMs();
  let faultsAt = faultsNow();
  let beats = 0;
  /** Lines still waiting for the other thread's number. */
  let asked = 0;
  const beat = setInterval(() => {
    const now = Date.now();
    const busy = busyMs();
    const late = now - beatAt - BEAT_MS;
    const over = late > overMs;
    // How busy the PC was is counted from a look every tenth beat.
    if (over) Atomics.store(gap, 1, 2);
    else if (++beats % 10 === 0) Atomics.compareExchange(gap, 1, 0, 1);
    const h = { freeMb: over ? freemem() / 1_048_576 : 0, ms: late, busy: busy - busyAt, steps: slow, short, working: over ? working() : 0 };
    const from = performance.now() - (now - beatAt);
    const faults = faultsNow();
    const fetched = faults - faultsAt;
    beatAt = now;
    busyAt = busy;
    faultsAt = faults;
    slow = new Map();
    short = { ms: 0, times: 0 };
    // The other thread writes its own gap at its next tick, so it is read a moment later. The beats until then leave it alone.
    if (over) {
      asked++;
      setTimeout(() => {
        asked--;
        const pc = other ? Atomics.exchange(gap, 2, -1) : -1;
        note(holdLine({ ...h, faults: fetched, gc: cleared.filter((c) => c.at >= from && c.at <= from + h.ms + BEAT_MS).reduce((n, c) => n + c.ms, 0), pc: pc < 0 ? undefined : pc, other: other ? Atomics.exchange(gap, 0, 0) : undefined }));
      }, 2 * BEAT_MS).unref();
    } else if (asked === 0 && late < BEAT_MS) Atomics.store(gap, 0, 0);
  }, BEAT_MS);
  beat.unref();
  return () => {
    clearInterval(beat);
    gc.disconnect();
    void ticker?.terminate();
  };
}
