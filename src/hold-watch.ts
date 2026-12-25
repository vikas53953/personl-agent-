import child from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { cpus, freemem } from 'node:os';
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
  if (ms < STEP_MS) return;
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
  syncBuiltinESMExports();
  for (const [what, proto, names] of [
    ['database', DatabaseSync.prototype, ['exec', 'prepare']],
    ['database', StatementSync.prototype, ['run', 'get', 'all']],
  ] as const) {
    const o = proto as unknown as Record<string, Step>;
    for (const k of names) o[k] = timed(`${what} ${k}`, o[k]!);
  }
}

/** Time this thread was busy, in ms; the whole program's where this Node cannot tell them apart. */
function busyMs(): number {
  const p = process as unknown as { threadCpuUsage?: () => { user: number; system: number } };
  const u = p.threadCpuUsage ? p.threadCpuUsage() : process.cpuUsage();
  return (u.user + u.system) / 1000;
}

/** The time all processors of the PC were busy, and all of their time, in ms since it was started. */
function pcMs(): { busy: number; all: number } {
  let busy = 0;
  let all = 0;
  for (const { times: t } of cpus()) {
    const b = t.user + t.nice + t.sys + t.irq;
    busy += b;
    all += b + t.idle;
  }
  return { busy, all };
}

export interface Hold {
  ms: number;
  busy: number;
  other: number | undefined;
  steps: ReadonlyMap<string, Total>;
  working: number;
  /** How busy the PC was, in percent. */
  pc: number | undefined;
  freeMb: number;
}

export function holdLine(h: Hold): string {
  const r = Math.round;
  const steps = [...h.steps]
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 3)
    .map(([name, t]) => `${name} ${r(t.ms)} ms${t.times > 1 ? ` (${t.times} times)` : ''}`);
  return `held: the bot itself could not move for ${r(h.ms)} ms (own work ${r(h.busy)} ms, another thread stood still ${h.other === undefined ? 'not known' : `${r(h.other)} ms`}, slowest steps: ${steps.join(', ') || 'none'}; the PC was ${h.pc === undefined ? 'not known to be' : `${r(h.pc)} %`} busy, ${r(h.freeMb)} MB of memory free; requests being worked on: ${h.working})`;
}

const BEAT_MS = 500;
const TICKER = `const { workerData } = require('node:worker_threads');
const gap = new Int32Array(workerData);
let at = Date.now();
setInterval(() => { const now = Date.now(); const late = now - at - ${BEAT_MS}; at = now; if (late > Atomics.load(gap, 0)) Atomics.store(gap, 0, late); }, ${BEAT_MS});`;

/** Starts the watch. `note` gets one line per hold longer than `overMs`; `working` is asked when it is over. Returns a stop. */
export function watchHolds(note: (line: string) => void, overMs = 2000, working: () => number = () => 0): () => void {
  timeSteps();
  const shared = new SharedArrayBuffer(4);
  const gap = new Int32Array(shared);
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
  let pcAt = pcMs();
  let beats = 0;
  /** Lines still waiting for the other thread's number. */
  let asked = 0;
  const beat = setInterval(() => {
    const now = Date.now();
    const busy = busyMs();
    const late = now - beatAt - BEAT_MS;
    const over = late > overMs;
    let pc: number | undefined;
    // Asked for every tenth beat, not every one: listing the processors is a slow question on Windows.
    if (over || ++beats % 10 === 0) {
      const p = pcMs();
      if (over && p.all > pcAt.all) pc = (100 * (p.busy - pcAt.busy)) / (p.all - pcAt.all);
      pcAt = p;
    }
    const h = { pc, freeMb: over ? freemem() / 1_048_576 : 0, ms: late, busy: busy - busyAt, steps: slow, working: over ? working() : 0 };
    beatAt = now;
    busyAt = busy;
    slow = new Map();
    // The other thread writes its own gap at its next tick, so it is read a moment later. The beats until then leave it alone.
    if (over) {
      asked++;
      setTimeout(() => {
        asked--;
        note(holdLine({ ...h, other: other ? Atomics.exchange(gap, 0, 0) : undefined }));
      }, 2 * BEAT_MS).unref();
    } else if (asked === 0 && late < BEAT_MS) Atomics.store(gap, 0, 0);
  }, BEAT_MS);
  beat.unref();
  return () => {
    clearInterval(beat);
    void ticker?.terminate();
  };
}
