import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { untilGone } from './agent/off-thread.js';

/**
 * A browser started and ended on a thread of its own, for every browser the bot starts (errands, pictures, PDFs).
 *
 * Starting a program holds the thread that asks for it until the system has done it. On the owner's PC that took up to
 * 10 s for a browser, and the whole bot stood still meanwhile (card JIG-117, 25 Dec 2026). off-thread.ts does the same
 * for Claude Code; a browser needs its two command pipes (fd 3 and 4) instead of input and output, and its whole process
 * tree ended and waited for. Nothing about what is started changes: same program, arguments and environment, no shell.
 */
export interface BrowserProc {
  /** The process id, once the process has started. */
  readonly pid: number | undefined;
  /** True once the process is gone, or could not be started. */
  readonly gone: boolean;
  /** Its exit code and the signal that ended it, once it has ended. */
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  /** The system's code when the program could not be run at all (ENOENT, EACCES). */
  readonly notRun: string | undefined;
  /** How long the system took to start it: the time that used to hold the bot. */
  readonly spawnMs: number | undefined;
  /** Resolves once the system has started the program, or could not. */
  readonly started: Promise<void>;
  /** Resolves once the process is gone or could not be started. */
  readonly exited: Promise<void>;
  /** What the browser writes on its pipe (fd 4), in order. */
  onData: ((d: Buffer) => void) | undefined;
  /** Writes to the browser's pipe (fd 3). What is written before it has started waits for it. */
  write(text: string): void;
  /**
   * Ends the browser and its whole process tree; resolves once it is gone (true), or after `capMs` at most (false). False
   * means it still runs, or that the system is still starting it: it is then ended the moment that start returns, and
   * whatever it holds (its folder, its place) is let go only after `whenGone`.
   */
  end(capMs?: number): Promise<boolean>;
  /** Resolves once it and the tree that was ended are gone, or after a minute (one that cannot be ended must not hold anything for ever). */
  whenGone(): Promise<void>;
}

/** How long an ended browser is waited for before its place is given up anyway. */
const KILL_MS = 5000;
/** The longest anything is kept back for a browser that was told to end. */
const GONE_MS = 60_000;
/**
 * How long the program that ends the tree on Windows (taskkill) may take. One that hangs would leave the browser open for
 * good: on 27 Dec an Edge still stood 7 minutes after its test on the owner's PC.
 */
const TREE_MS = 10_000;

interface Start {
  browserProc: true;
  bin: string;
  args: string[];
  env: Record<string, string | undefined>;
  pipes: boolean;
}
type Up = { t: 'spawned'; pid: number | undefined; ms: number } | { t: 'out'; d: Uint8Array } | { t: 'error'; code?: string } | { t: 'exit'; code: number | null; signal: string | null } | { t: 'treeGone' };
type Down = { t: 'in'; d: string } | { t: 'end'; capMs: number };

/** Starts the browser at `bin` on a thread of its own. `pipes`: with its command pipes. Never throws: see `gone` and `notRun`. */
export function startBrowser(bin: string, args: string[], o: { env?: NodeJS.ProcessEnv; pipes: boolean }): BrowserProc {
  let pid: number | undefined;
  let gone = false;
  let exitCode: number | null = null;
  let signalCode: string | null = null;
  let notRun: string | undefined;
  let spawnMs: number | undefined;
  let worker: Worker | undefined;
  let up!: () => void;
  const started = new Promise<void>((r) => (up = r));
  let done!: () => void;
  const exited = new Promise<void>((r) => (done = r));
  let treeGone!: () => void;
  const tree = new Promise<void>((r) => (treeGone = r));
  const both = Promise.all([exited, tree]).then(() => true);
  const within = async (ms: number): Promise<boolean> => {
    let cap: NodeJS.Timeout | undefined;
    const r = await Promise.race([both, new Promise<false>((no) => (cap = setTimeout(() => no(false), ms)))]);
    clearTimeout(cap);
    return r;
  };
  const post = (m: Down): void => {
    if (!gone) worker?.postMessage(m);
  };
  const proc: BrowserProc = {
    get pid() {
      return pid;
    },
    get gone() {
      return gone;
    },
    get exitCode() {
      return exitCode;
    },
    get signalCode() {
      return signalCode;
    },
    get notRun() {
      return notRun;
    },
    get spawnMs() {
      return spawnMs;
    },
    started,
    exited,
    onData: undefined,
    write: (d) => post({ t: 'in', d }),
    end(capMs = KILL_MS) {
      post({ t: 'end', capMs });
      return within(capMs);
    },
    whenGone: () => within(GONE_MS).then(() => undefined),
  };
  // Leaving the bot waits until this one is gone too, also when its start is still under way.
  const forget = untilGone({
    get pid() {
      return pid;
    },
    kill: () => post({ t: 'end', capMs: KILL_MS }),
  });
  const finish = (): void => {
    if (gone) return;
    gone = true;
    up();
    forget();
    done();
  };
  const failed = (code: string | undefined): void => {
    treeGone();
    if (gone) return;
    notRun ??= code;
    finish();
  };
  try {
    const data: Start = { browserProc: true, bin, args, env: { ...(o.env ?? process.env) }, pipes: o.pipes };
    worker = new Worker(new URL(import.meta.url), { workerData: data, stdout: false, stderr: false, execArgv: [] });
  } catch (e) {
    // Said on the next turn of the loop, as a failed start of the process itself is.
    setImmediate(() => failed((e as NodeJS.ErrnoException).code));
    return proc;
  }
  worker.on('message', (m: Up) => {
    if (m.t === 'out') proc.onData?.(Buffer.from(m.d.buffer, m.d.byteOffset, m.d.byteLength));
    else if (m.t === 'spawned') {
      pid = m.pid;
      spawnMs = m.ms;
      up();
    } else if (m.t === 'treeGone') treeGone();
    else if (m.t === 'error') failed(m.code);
    else if (m.t === 'exit') {
      exitCode = m.code;
      signalCode = m.signal;
      finish();
    }
  });
  worker.on('error', (e) => failed((e as NodeJS.ErrnoException).code));
  worker.on('exit', () => failed(undefined));
  return proc;
}

function runWorker(start: Start): void {
  const port = parentPort!;
  const send = (m: Up): void => port.postMessage(m);
  const t0 = Date.now();
  let child: ChildProcess;
  try {
    child = spawn(start.bin, start.args, { shell: false, windowsHide: true, stdio: start.pipes ? ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] : 'ignore', env: start.env as NodeJS.ProcessEnv });
  } catch (e) {
    send({ t: 'error', code: (e as NodeJS.ErrnoException).code });
    port.close();
    return;
  }
  if (child.pid !== undefined) send({ t: 'spawned', pid: child.pid, ms: Date.now() - t0 });
  const input = child.stdio[3] as Writable | null | undefined;
  const output = child.stdio[4] as Readable | null | undefined;
  input?.on('error', () => undefined);
  output?.on('error', () => undefined);
  output?.on('data', (d: Buffer) => send({ t: 'out', d }));
  let over = false;
  let ending = false;
  /** The ended tree is waited for (Windows): this thread stays until it is told. */
  let treeUnderWay = false;
  const leave = (): void => {
    if (!over || treeUnderWay) return;
    port.close();
    // Nothing is read after this. A pipe another process still holds must not keep this thread alive.
    input?.destroy();
    output?.destroy();
  };
  child.on('error', (e: NodeJS.ErrnoException) => {
    if (child.pid !== undefined || over) return; // one that started ends through 'exit'
    over = true;
    send({ t: 'error', code: e.code });
    leave();
  });
  child.on('exit', (code, signal) => {
    over = true;
    if (!treeUnderWay) send({ t: 'treeGone' });
    send({ t: 'exit', code, signal });
    leave();
  });
  port.on('message', (m: Down) => {
    if (over) return;
    if (m.t === 'in') {
      input?.write(m.d);
      return;
    }
    if (ending || child.pid === undefined) return;
    ending = true;
    const force = (): void => {
      if (!over) child.kill('SIGKILL');
    };
    if (process.platform !== 'win32') {
      child.kill();
      // A browser that does not end when asked is ended without asking.
      setTimeout(force, m.capMs / 2).unref();
      return;
    }
    // On Windows the launcher's children hold the profile folder; the whole tree is ended, and that is waited for too.
    treeUnderWay = true;
    let late: NodeJS.Timeout | undefined;
    const told = (): void => {
      clearTimeout(late);
      if (!treeUnderWay) return;
      treeUnderWay = false;
      send({ t: 'treeGone' });
      force();
      leave();
    };
    try {
      const kill = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
      kill.once('error', told);
      kill.once('exit', told);
      late = setTimeout(() => {
        // That program first: it goes by the browser's number, which can belong to another program once the browser is gone.
        kill.kill();
        told();
      }, TREE_MS);
    } catch {
      told();
    }
  });
}

if (!isMainThread && (workerData as Start | undefined)?.browserProc === true) runWorker(workerData as Start);
