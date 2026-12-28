import { freemem } from 'node:os';
import { errText } from '../errors.js';
import { sayLimits } from '../plan-limit.js';
import { back } from '../temp-sweep.js';
import { spawnOff, type OffChild } from './off-thread.js';

/**
 * How long a started process may wait before it is replaced. Was 4 minutes. On the owner's PC every new process is read
 * by his virus scanner for a minute or more, which slows every program start meanwhile (21 Dec), so a waiting process is
 * kept as long as it is known to stay good: one that had waited 12 minutes still answered at once (run 19).
 * AGENT_WARM_MAX_MS sets another time.
 */
/** Read at each use, not when this file loads: the settings file is read after the imports. */
const maxWarmMs = (): number => ((n) => (Number.isFinite(n) && n >= 30_000 ? Math.min(n, 24 * 3600_000) : 10 * 60_000))(Number(process.env.AGENT_WARM_MAX_MS));

/**
 * How many started processes wait ready, as "answer lanes, thinking-harder lanes, own-words checks, web readers".
 * AGENT_SPARES sets it, e.g. AGENT_SPARES=2,2,2,2 (what it was until 21 Dec, and still is off Windows).
 * On Windows the default is 2,0,2,1. Not more: measured on the owner's PC, his virus scanner works on every waiting Claude Code
 * process the whole time it waits (8 waiting: 50 to 200% of a core and 25 to 270 MB of disk reading a second, without
 * end), and every program start and every answer is slow meanwhile; with 2 waiting it calmed down within a minute.
 * A kind with no waiting process pays for a start when it is needed.
 * Two answer lanes, not one, since 25 Dec: when he writes line after line, the one that waits was started only 2 to 6 seconds
 * ago and is still loading. Same chat, two builds: its first line came after 1.8 and 2.9 s with one waiting, 0.3 and 0.2 s with two.
 * Two for the checks beside the answer since 26 Dec: a second check found none ready and paid 8 s for a start (chat 58).
 */
export function spareCounts(raw: string | undefined = process.env.AGENT_SPARES, platform: string = process.platform): { lanes: number; deep: number; text: number; reader: number } {
  const parts = (raw ?? '').split(',').map((x) => x.trim());
  const n = parts.map(Number);
  const ok = n.length === 4 && parts.every((x) => /^\d$/.test(x)) && n.every((x) => x <= 4);
  const [lanes, deep, text, reader] = ok ? (n as [number, number, number, number]) : platform === 'win32' ? [2, 0, 2, 1] : [2, 2, 2, 2];
  return { lanes, deep, text, reader };
}

/** Below this much free memory only one process of a kind waits: his PC ran down to about 1 GB on 25 Dec, and each one holds about 180 MB. */
export const SPARE_FREE_BYTES = 2.5 * 1024 ** 3;
const SHORT_AGAIN_MS = 60_000;
/** The PC's free memory, read each time processes are started ahead. A test sets its own. */
export const memory = { free: (): number => freemem() };

let leaving = false;
/** For leaving: from here no process is started ahead of time any more (one would be left behind half started). */
export function stopWarming(): void {
  leaving = true;
}

/** Where notes about slow process starts go when a process has no listener of its own (the text brain, the web reader). Numbers only. */
export const procNotes: { note?: (line: string) => void } = {};
const KILL_WAIT_MS = 2_000;
const RESULT_MARK = '"type":"result"';

/**
 * With plain text input Claude Code gives up after 3 seconds without input
 * (measured on the owner's PC), so a spare cannot wait that way. With JSON-line
 * input it waits for as long as its input stays open.
 */
export const STREAM_ARGS = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];

export interface ClaudeResult {
  is_error?: boolean;
  result?: string;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number };
  modelUsage?: Record<string, unknown>;
  subtype?: unknown;
  api_error_status?: unknown;
  stop_reason?: unknown;
  terminal_reason?: unknown;
}

const KNOWN_ENDS = new Set(['error_max_turns', 'error_during_execution', 'api_error', 'refusal', 'max_tokens', 'stop_sequence', 'end_turn', 'tool_use', 'max_turns', 'completed', 'aborted_streaming', 'aborted_tools', 'prompt_too_long', 'model_error']);
/** What Claude Code's own error lines are about. Only the name on the left goes in the log. */
const KINDS: [string, RegExp][] = [
  ['plan limit', /\b(usage|session|weekly|5-hour|hourly|rate) limit|hit your limit|limit reached/i],
  ['not signed in', /authenticat|not logged in|\/login|invalid api key|oauth/i],
  ['usage policy', /usage policy|unable to respond to this request/i],
  ['overloaded', /overloaded|server error|temporarily/i],
  ['bad request', /invalid_request|tool_use|tools?\.\d|schema/i],
  ['too long', /too long|context (window|limit)/i],
  ['connection', /connection|network|socket|timed? ?out|fetch failed/i],
];

/**
 * Why a run ended in an error, for the log: " [status 400, end api_error, kind bad request]". The result's text can be the
 * model's, so none of it is passed on: only a number and names from the lists above.
 */
export function whyFailed(r: ClaudeResult): string {
  const said: string[] = [];
  if (Number.isInteger(r.api_error_status)) said.push(`status ${Number(r.api_error_status)}`);
  const ends = [r.subtype, r.terminal_reason, r.stop_reason].filter((x) => x !== undefined && x !== null && x !== 'success').map((x) => (typeof x === 'string' && KNOWN_ENDS.has(x) ? x : 'other'));
  for (const e of new Set(ends)) said.push(`end ${e}`);
  said.push(`kind ${KINDS.find(([, re]) => re.test((r.result ?? '').slice(0, 400)))?.[0] ?? 'not known'}`);
  return ` [${said.join(', ')}]`;
}

/** The one input line a process gets. Photos and files go as extra content blocks after the text (S2, section P). */
export function userLine(text: string, blocks: object[] = []): string {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }, ...blocks] } })}\n`;
}

/** The final result line from the output, or undefined when there is none. */
export function resultOf(stdout: string): ClaudeResult | undefined {
  const lines = stdout.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith('{')) continue;
    try {
      const o = JSON.parse(line) as { type?: string } & ClaudeResult;
      if (o.type === 'result') return o;
    } catch {
      // not a JSON line; keep looking
    }
  }
  return undefined;
}

/**
 * How one process is started: its arguments, or its arguments with a tag. A tag names that one
 * process (the hands brain gives each process a token of its own); the request that takes the
 * process is told it. `ended` is called once the process is gone.
 */
export type Spawn = string[] | { args: string[]; tag?: string | undefined; ended?: () => void; /** M12: started this way in place of `bin` with `args` (sdk-child.ts). */ open?: (how: { cwd: string; env: NodeJS.ProcessEnv; killWaitMs: number }) => OffChild };

/**
 * The environment every Claude Code process of the agent gets. Claude Code reads instruction
 * files (CLAUDE.md) from the folders above its working folder and from the user's own settings
 * folder; the working folder is in the temp folder, inside his user folder, so without this the
 * brain was given his private instructions for coding sessions (found on his PC, 16 Dec).
 * `--setting-sources project` does not stop that. This variable does.
 * M13: a bot started from inside a Claude Code session can inherit CLAUDE_CODE_RETRY_WATCHDOG. With it a run refused by the
 * plan's limit says nothing and waits for hours until the limit ends (seen 26 Dec 2026), so it is not passed on.
 */
export function claudeEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' };
  if (sayLimits()) delete env.CLAUDE_CODE_RETRY_WATCHDOG;
  return env;
}

interface Running {
  child: OffChild;
  /** The tag it was started with, if any. */
  tag: string | undefined;
  stdout: string;
  startedAt: number;
  /** True once the output may hold the final result line. */
  marked: boolean;
  /** True once the final result line is in: the answer is complete even if the process lingers. */
  hasResult: boolean;
  /** Set when the process ended or could not start. */
  ended: Error | 'closed' | undefined;
  onEnd: (() => void) | undefined;
  /** Gets each complete output line while a request is in flight. */
  onLine: ((line: string) => void) | undefined;
  /** Asked for each line: a result line when the answer is complete at that line. */
  endOf?: (line: string) => string | undefined;
  /** A result line made by the listener: the answer is complete before Claude Code says so itself. */
  early?: string;
  /** Where the next line not yet given to onLine starts in stdout. */
  fed: number;
}

/** Gives every complete line not yet given out. A line still being written waits for its newline. */
function feed(r: Running): void {
  while (r.onLine) {
    const nl = r.stdout.indexOf('\n', r.fed);
    if (nl < 0) return;
    const line = r.stdout.slice(r.fed, nl).replace(/\r$/, '');
    r.fed = nl + 1;
    if (line.trim() === '') continue;
    try {
      r.onLine(line);
      const early = r.endOf?.(line);
      if (typeof early === 'string' && !r.hasResult) {
        // The listener saw the end of the answer: its result line closes the output, nothing after it is read.
        r.stdout = `${r.stdout.slice(0, r.fed)}${early}\n`;
        r.fed = r.stdout.length;
        r.early = early;
        r.hasResult = true;
        r.onLine = undefined;
        r.onEnd?.();
        return;
      }
    } catch {
      // A listener that throws must not break the run.
    }
  }
}

/** How long a request waits for the process's first line, and from that line for the model's start, before it is given up. Only for output with partial messages. */
export interface Stall {
  lineMs: number;
  modelMs: number;
}

/**
 * Runs one headless Claude Code process per request. Claude Code takes many
 * seconds to start, most of it before it reads its input. With `warm` on, the
 * next process is started ahead of time and waits with its input open, so a
 * message only pays for the answer (0.2 s instead of many seconds, measured). Each process still serves exactly one
 * request and holds no chat, so nothing carries over between turns.
 */
export class ClaudeProc {
  /** Started processes waiting for a request, oldest first. */
  private spares: Running[] = [];
  private recycle: NodeJS.Timeout | undefined;
  private closed = false;
  /** Memory was short the last time processes were started ahead. */
  private short = false;
  private again: NodeJS.Timeout | undefined;
  /** The process waiting here is a second one of its kind (another lane has the first): none is kept while memory is short. */
  extra = false;
  private live = new Set<OffChild>();

  constructor(
    private bin: string,
    /** Called once for each process started, a spare too. */
    private args: () => Spawn,
    private cwd: string,
    private label: string,
    private warm = false,
    /** How many started processes wait at once. Two serve two requests that come within a start time of each other. */
    private keep = 1,
    /** More environment for every process started (the errand's runner sets its tool wait). The CLAUDE.md switch is always on. */
    private extraEnv: NodeJS.ProcessEnv = {},
    /** The environment to start from in place of the app's whole one (the errand's runner gets a short allow-list). */
    private baseEnv?: () => NodeJS.ProcessEnv,
  ) {}

  /** Start the spare now, so even the first message is fast. A spare that went stale (a sleep of the PC) is replaced. */
  warmUp(): void {
    if (!this.warm || this.closed || leaving) return;
    // One left over from before a sleep of the PC, or one that ended, is not counted and not kept.
    for (const old of this.spares.filter((r) => r.ended || !this.fresh(r))) if (!old.ended) this.kill(old.child);
    this.spares = this.spares.filter((r) => !r.ended && this.fresh(r));
    let started = false;
    const free = this.keep > 1 || this.extra ? memory.free() : Infinity;
    const short = free < SPARE_FREE_BYTES;
    // Those already waiting are not ended here: they serve, or go at the next renewal.
    const keep = !short ? this.keep : this.extra ? 0 : 1;
    if (short !== this.short) {
      this.short = short;
      this.say(`${keep} waiting process${keep === 1 ? '' : 'es'} kept, ${(free / 1024 ** 3).toFixed(1)} GB of memory free`);
    }
    while (this.spares.length < keep) {
      try {
        this.spares.push(this.start());
        started = true;
      } catch {
        // Its settings could not be written (a full disk): no spare now, the next request starts its own.
        break;
      }
    }
    if (short) {
      // Looked at again in a while: nothing else would start the one held back once there is room.
      clearTimeout(this.again);
      this.again = setTimeout(() => this.warmUp(), SHORT_AGAIN_MS);
      this.again.unref();
    }
    if (!started) return;
    clearTimeout(this.recycle);
    // A process that has waited too long is replaced, in case its sign-in or connection went stale.
    this.recycle = setTimeout(() => {
      for (const r of this.spares) this.kill(r.child);
      this.spares = [];
      this.warmUp();
    }, maxWarmMs());
    this.recycle.unref();
  }

  /**
   * True when a started process waits for the next request. It may still be starting; it is
   * not one left over from before a sleep of the PC. Without `warm` there is never one.
   */
  hasSpare(): boolean {
    return this.spares.some((r) => !r.ended && this.fresh(r));
  }

  /**
   * How long the waiting process has been up, in ms. Undefined when there is none to use.
   * The longer it has waited, the surer it is past its slow start and answers at once.
   */
  spareAge(): number | undefined {
    const r = this.spares.find((x) => !x.ended && this.fresh(x));
    return r ? Date.now() - r.startedAt : undefined;
  }

  /** A spare that has waited longer than this may hold a dead connection (the PC slept: timers did not run). */
  private fresh(r: Running): boolean {
    return Date.now() - r.startedAt <= maxWarmMs() + 30_000;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.recycle);
    clearTimeout(this.again);
    this.spares = [];
    // Every process this started, the one answering a request too, so none is left behind on exit.
    for (const child of this.live) child.kill();
  }

  /** Asks the process to end (on Windows its whole tree), forced if it has not gone after a moment. Done on the process's own thread. */
  private kill(child: OffChild): void {
    child.kill();
  }

  /** Starting and ending a process can take seconds on his PC (src/agent/off-thread.ts). Said when it is slow. */
  private slow(what: string, ms: number): void {
    if (ms >= 300) this.say(`${what} took ${ms} ms`);
  }

  private say(line: string): void {
    try {
      (this.timing ?? ((l: string) => procNotes.note?.(`${this.label}: ${l}`)))(line);
    } catch {
      // a note only
    }
  }

  /** Told, once per request, where its time before the first word went. Numbers only. */
  timing?: (line: string) => void;

  /**
   * Sends one request and resolves to the whole output. `onLine`, when given, gets every complete
   * output line as it arrives (lines a spare printed while it waited come first), never a part of one.
   * `onTake`, when given, is told the tag of the process that serves this request, before it gets its input.
   * `stall`, when given, ends a request whose model has not started in time. Nothing was done yet then, so it can be asked again.
   */
  run(input: string, signal: AbortSignal | undefined, timeoutMs: number, blocks: object[] = [], onLine?: (line: string) => void, onTake?: (tag: string | undefined) => void, endOf?: (line: string) => string | undefined, stall?: Stall): Promise<string> {
    if (this.closed) return Promise.reject(new Error('stopped'));
    if (signal?.aborted) return Promise.reject(new Error('stopped')); // no process is spent on a cancelled request
    // The one that has waited longest: it is the surest to be past its slow start.
    let r = this.spares.shift();
    // A spare that waited too long (a sleep of the PC) may hold a dead connection: it is ended and the next one is looked at,
    // so a ready one behind it is not passed over for a cold start.
    while (r && (r.ended || !this.fresh(r))) {
      if (!r.ended) this.kill(r.child);
      r = this.spares.shift();
    }
    let cold = false;
    if (!r || r.ended) {
      cold = true;
      try {
        r = this.start();
      } catch {
        return Promise.reject(new Error(`could not start ${this.label}`));
      }
    }
    const running = r;
    // Where a slow start comes from (21 Dec): was a ready process there, how old, and when did it and the model first speak.
    const age = Date.now() - running.startedAt;
    let sentAt = 0;
    let firstLine = -1;
    let modelAt = -1;
    let watch: NodeJS.Timeout | undefined;
    let stalled = (): void => undefined;
    if (this.timing || procNotes.note || stall) {
      const inner = onLine;
      onLine = (line) => {
        if (sentAt) {
          if (firstLine < 0) {
            firstLine = Date.now() - sentAt;
            if (stall) {
              clearTimeout(watch);
              watch = setTimeout(() => stalled(), stall.modelMs);
            }
          }
          if (modelAt < 0 && line.includes('"message_start"')) {
            modelAt = Date.now() - sentAt;
            clearTimeout(watch);
          }
        }
        inner?.(line);
      };
    }
    onTake?.(running.tag);

    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(watch);
        signal?.removeEventListener('abort', onAbort);
        running.onLine = undefined; // nothing more is given out once the request is over
        // Ended because its caller no longer wanted the answer is no error; every other end says what went wrong, in known words only (errors.ts).
        const why = !err ? '' : signal?.aborted ? '; stopped, its answer was no longer wanted' : `; ended with an error: ${errText(err)}`;
        // A process that printed its answer but does not exit is ended here.
        if (this.timing || procNotes.note)
          this.say(`${cold ? 'a process started for it' : `a ready process, ${age} ms old`}; its first line ${firstLine} ms and the model's start ${modelAt} ms after the message went in${why}`);
        if (err || !running.ended) this.kill(running.child);
        // The next spare is started once this answer is in, not beside it: on his PC a process being started slowed the one
        // that was answering (run 17: the ready process's first line came up to 7 s late while two others started).
        setImmediate(() => this.warmUp());
        if (err) reject(err);
        else resolve(running.stdout);
      };
      const onAbort = () => {
        const child = running.child;
        if (done || running.ended || !child.stop) return finish(new Error('stopped'));
        // The request is over for the caller only once the model has stopped: "stopped" is never said before it is true.
        running.onLine = undefined;
        running.onEnd = undefined;
        const asked = Date.now();
        void child.stop().then((how) => {
          this.say(`stopped after ${Date.now() - asked} ms, ${how === 'said so' ? 'it said so itself' : 'its process was ended'}`);
          finish(new Error('stopped'));
        });
      };
      const timer = setTimeout(() => finish(new Error(`${this.label} timed out`)), timeoutMs);
      stalled = () => finish(new Error(`the model had not started ${Date.now() - sentAt} ms after the message went in`));
      const settle = () => (running.ended instanceof Error && !running.hasResult ? finish(running.ended) : finish());
      signal?.addEventListener('abort', onAbort, { once: true });
      if (onLine) {
        running.onLine = onLine;
        running.endOf = endOf;
        feed(running);
      }
      if (running.ended) return settle();
      running.onEnd = settle;
      sentAt = Date.now();
      if (stall) watch = setTimeout(() => stalled(), stall.lineMs);
      running.child.end(userLine(input, blocks));
    });
  }

  private start(): Running {
    const t0 = Date.now();
    back(this.cwd); // a process cannot start in a folder that is gone
    const how = this.args();
    const t1 = Date.now();
    const [argv, tag, gone] = Array.isArray(how) ? [how, undefined, undefined] : [how.args, how.tag, how.ended];
    // No shell: arguments are passed as-is, so chat text can never become a command.
    const where = { cwd: this.cwd, env: claudeEnv({ ...(this.baseEnv ? this.baseEnv() : process.env), ...this.extraEnv }), killWaitMs: KILL_WAIT_MS };
    const child: OffChild = !Array.isArray(how) && how.open ? how.open(where) : spawnOff(this.bin, argv, where);
    child.onSlow = (what, ms) => this.slow(what === 'start' ? 'starting a process, off the bot\'s own thread,' : 'ending a process tree, off the bot\'s own thread,', ms);
    this.slow(`handing a process start over (its settings ${t1 - t0} ms)`, Date.now() - t0);
    const r: Running = { child, tag, stdout: '', startedAt: Date.now(), marked: false, hasResult: false, ended: undefined, onEnd: undefined, onLine: undefined, fed: 0 };
    this.live.add(child);
    const end = (how: Error | 'closed') => {
      if (r.ended) return;
      r.ended = how;
      this.live.delete(child);
      try {
        gone?.();
      } catch {
        // cleaning up after a process must not break the request
      }
      this.spares = this.spares.filter((x) => x !== r);
      r.onEnd?.();
    };
    child.onData = (d: string) => {
      if (r.early !== undefined) return; // the answer was closed early: what the process still prints is not kept
      const tail = r.stdout.slice(-RESULT_MARK.length);
      r.stdout += d;
      feed(r);
      if (r.hasResult) return;
      if (!r.marked && (tail + d).includes(RESULT_MARK)) r.marked = true;
      // The answer is complete once the result line is in. Do not wait for the process to exit.
      if (r.marked && r.stdout.endsWith('\n') && resultOf(r.stdout)) {
        r.hasResult = true;
        r.onEnd?.();
      }
    };
    // Its age counts from when it exists, not from when its start was asked for.
    child.onSpawned = () => {
      r.startedAt = Date.now();
    };
    child.onEnd = (e) => end(e ? new Error(`could not start ${this.label} (${this.bin}): ${e.message}`) : 'closed');
    return r;
  }
}
