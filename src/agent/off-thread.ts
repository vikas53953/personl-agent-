import { spawn } from 'node:child_process';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/**
 * A child process started and ended on a thread of its own.
 *
 * Why (measured on the owner's PC, 21 Dec 2026): starting a process, and starting the small program that ends a
 * process tree, is done in one go by whoever asks for it. On his PC each such step took between 0.4 and 10 s
 * (his virus scanner looks at the 350 MB program first), and for that long the whole bot stood still: no
 * "typing", no reading of the answer already on its way, no poll. A message that came in while spares were being
 * replaced waited 20 to 40 s for nothing.
 *
 * Here every child has one small thread that does those steps and passes the child's output on. A slow start
 * holds only that thread; the bot keeps moving, and a ready process answers at once.
 *
 * Nothing about what is started changes: the same program, arguments, folder and environment, no shell.
 */
export interface OffChild {
  /** The process id, once the process has started. */
  readonly pid: number | undefined;
  /** True once the process is gone, or could not be started. */
  readonly gone: boolean;
  /** Its exit code once it has ended by itself; null when it was ended or never started. */
  readonly code: number | null;
  /** Its output, decoded, in the order it was printed. */
  onData: ((d: string) => void) | undefined;
  /** Called once: with an error when it could not be started, with nothing when it ended. */
  onEnd: ((e?: Error) => void) | undefined;
  /** Called when the process exists. */
  onSpawned: (() => void) | undefined;
  /** How long a step took that used to hold the bot: `what` is 'start' or 'end'. */
  onSlow: ((what: 'start' | 'end', ms: number) => void) | undefined;
  /** Writes its whole input and closes it. */
  end(input: string): void;
  /** Ends it (on Windows its whole tree), forced after a moment. */
  kill(): void;
  /** Asks it to stop its work, and ends it once it has said that it did, or after a short wait. Only where the way it was started can do that (sdk-child.ts). */
  stop?(): Promise<'said so' | 'ended'>;
  /** Last resort when leaving: ends it from the caller's own thread, if its id is known. */
  killNow(): void;
}

interface Start {
  offChild: true;
  bin: string;
  argv: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  killWaitMs: number;
}

type Up = { t: 'spawned'; pid: number | undefined; ms: number } | { t: 'out'; d: string } | { t: 'error'; m: string } | { t: 'close'; code?: number | null } | { t: 'killed'; ms: number };
type Down = { t: 'in'; d: string } | { t: 'more'; d: string } | { t: 'kill' };

function treeKill(pid: number): void {
  // On Windows the tool server Claude Code started is not ended with it, and it keeps the working folder in use: the whole tree is ended.
  spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
}

const alive = new Set<Pick<OffChild, 'pid' | 'kill' | 'killNow'>>();

/** Counts a process started on another thread of its own (browser-proc.ts) among those waited for when leaving. Returns the way to take it off. */
export function untilGone(c: Pick<OffChild, 'pid' | 'kill'>): () => void {
  const held = {
    get pid() {
      return c.pid;
    },
    kill: () => c.kill(),
    killNow: () => endNow(c.pid),
  };
  alive.add(held);
  return () => void alive.delete(held);
}

/** Last resort: ends a process from the caller's own thread. */
function endNow(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === 'win32') treeKill(pid);
    else process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

/**
 * For leaving: asks every process still alive to end and waits until all are gone, at most `capMs`. A process whose
 * thread had not got round to it by then is ended from here if its id is known. Without this wait the bot could leave
 * while a thread was still starting a process, and that process stayed behind.
 */
export async function allGone(capMs = 4000, startCapMs = 20_000): Promise<void> {
  for (const c of alive) c.kill();
  const began = Date.now();
  // One whose start is still under way has no id yet and cannot be ended from here: its own thread ends it the moment
  // the start returns (the ask is already waiting there), so it is waited for longer. On his PC a start can take 10 s.
  const waiting = () => [...alive].some((c) => Date.now() - began < (c.pid === undefined ? startCapMs : capMs));
  while (alive.size > 0 && waiting()) await new Promise((r) => setTimeout(r, 50));
  for (const c of alive) c.killNow();
}

/**
 * Leaves the program. A thread that is inside the system's own start of a process cannot be interrupted, and Node's exit
 * waits for it: then this process is ended from outside, after every other exit step has run. On Windows the processes the
 * bot started belong to it and end with it. `waited`: allGone has run, so whatever is still listed is stuck.
 */
export function leave(waited = false): never {
  process.on('exit', () => {
    if ([...alive].some((c) => waited || c.pid === undefined)) process.kill(process.pid, 'SIGKILL');
  });
  process.exit(0);
}

/** A started process whose input can also be written in parts (the Agent SDK talks with it all the time, sdk-child.ts). */
export interface OffPipe extends OffChild {
  /** Writes a part of its input and leaves it open. */
  write(input: string): void;
}

/** Starts `bin` with `argv` on a thread of its own. Never throws: a failure comes through onEnd. */
export function spawnOff(bin: string, argv: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; killWaitMs?: number }): OffPipe {
  let pid: number | undefined;
  let gone = false;
  let code: number | null = null;
  let worker: Worker | undefined;
  /** Asked to end once. A second ask would start taskkill a second time: on his PC each start of it holds this thread for up to 10 s. */
  let asked = false;
  const child: OffPipe = {
    get pid() {
      return pid;
    },
    get gone() {
      return gone;
    },
    get code() {
      return code;
    },
    onData: undefined,
    onEnd: undefined,
    onSpawned: undefined,
    onSlow: undefined,
    write(input) {
      if (!gone) worker?.postMessage({ t: 'more', d: input } satisfies Down);
    },
    end(input) {
      if (!gone) worker?.postMessage({ t: 'in', d: input } satisfies Down);
    },
    kill() {
      if (gone || asked) return;
      asked = true;
      worker?.postMessage({ t: 'kill' } satisfies Down);
    },
    killNow() {
      if (!gone) endNow(pid);
    },
  };
  alive.add(child);
  const finish = (e?: Error) => {
    if (gone) return;
    gone = true;
    alive.delete(child);
    try {
      child.onEnd?.(e);
    } catch {
      // a listener that throws must not break the bot
    }
  };
  try {
    const data: Start = { offChild: true, bin, argv, cwd: opts.cwd, env: { ...opts.env }, killWaitMs: opts.killWaitMs ?? 2000 };
    worker = new Worker(new URL(import.meta.url), { workerData: data, stdout: false, stderr: false, execArgv: [] });
  } catch (e) {
    // Said on the next turn of the loop, as a failed start of the process itself is.
    setImmediate(() => finish(e instanceof Error ? e : new Error(String(e))));
    return child;
  }
  worker.on('message', (m: Up) => {
    if (m.t === 'out') {
      if (!gone) child.onData?.(m.d);
    } else if (m.t === 'spawned') {
      pid = m.pid;
      child.onSpawned?.();
      child.onSlow?.('start', m.ms);
    } else if (m.t === 'killed') child.onSlow?.('end', m.ms);
    else if (m.t === 'error') finish(new Error(m.m));
    else if (m.t === 'close') {
      code = m.code ?? null;
      finish();
    }
  });
  worker.on('error', (e) => finish(e instanceof Error ? e : new Error(String(e))));
  worker.on('exit', () => finish());
  return child;
}

function runWorker(start: Start): void {
  const port = parentPort!;
  const send = (m: Up) => port.postMessage(m);
  const t0 = Date.now();
  let child: ReturnType<typeof spawn>;
  try {
    // No shell: arguments are passed as-is, so chat text can never become a command.
    child = spawn(start.bin, start.argv, { cwd: start.cwd, shell: false, windowsHide: true, env: start.env as NodeJS.ProcessEnv });
  } catch (e) {
    send({ t: 'error', m: e instanceof Error ? e.message : String(e) });
    port.close();
    return;
  }
  send({ t: 'spawned', pid: child.pid, ms: Date.now() - t0 });
  let closed = false;
  // Decoded as a stream, so a character split across two chunks is put back together.
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (d: string) => send({ t: 'out', d }));
  child.stderr!.resume();
  // If the process exits before reading its input, the write fails. That must fail the request, not crash anything.
  child.stdin!.on('error', () => undefined);
  const done = (m: Up) => {
    if (closed) return;
    closed = true;
    send(m);
    port.close();
    // Nothing is read after this. A pipe another process still holds must not keep this thread alive.
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  // Only a process that never started is an error. One that started ends through 'exit' below.
  child.on('error', (e) => {
    if (child.pid === undefined) done({ t: 'error', m: e.message });
  });
  let code: number | null = null;
  child.on('close', () => done({ t: 'close', code }));
  // On Windows another process started at the same moment can hold a copy of this one's output pipe, and 'close' then
  // waits for that other process. The end of the process itself is enough: its last output gets a short moment to arrive.
  child.on('exit', (c) => {
    code = c;
    const t = setTimeout(() => done({ t: 'close', code }), 800);
    child.stdout!.once('end', () => {
      clearTimeout(t);
      done({ t: 'close', code });
    });
  });
  port.on('message', (m: Down) => {
    if (closed) return;
    if (m.t === 'more') {
      child.stdin!.write(m.d);
      return;
    }
    if (m.t === 'in') {
      child.stdin!.end(m.d);
      return;
    }
    const k0 = Date.now();
    // Not for a process that has already ended: its number may belong to another program by now.
    if (process.platform === 'win32' && child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      try {
        treeKill(child.pid);
      } catch {
        // falls through to the plain kill
      }
    }
    child.kill();
    send({ t: 'killed', ms: Date.now() - k0 });
    const force = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, start.killWaitMs);
    force.unref();
  });
}

if (!isMainThread && (workerData as Start | undefined)?.offChild === true) runWorker(workerData as Start);
