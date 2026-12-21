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
  /** Its output, decoded, in the order it was printed. */
  onData: ((d: string) => void) | undefined;
  /** Called once: with an error when it could not be started, with nothing when it ended. */
  onEnd: ((e?: Error) => void) | undefined;
  /** How long a step took that used to hold the bot: `what` is 'start' or 'end'. */
  onSlow: ((what: 'start' | 'end', ms: number) => void) | undefined;
  /** Writes its whole input and closes it. */
  end(input: string): void;
  /** Ends it (on Windows its whole tree), forced after a moment. */
  kill(): void;
  /** For leaving: ends it without waiting for its thread, which goes with the bot. */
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

type Up = { t: 'spawned'; pid: number | undefined; ms: number } | { t: 'out'; d: string } | { t: 'error'; m: string } | { t: 'close' } | { t: 'killed'; ms: number };
type Down = { t: 'in'; d: string } | { t: 'kill' };

function treeKill(pid: number): void {
  // On Windows the tool server Claude Code started is not ended with it, and it keeps the working folder in use: the whole tree is ended.
  spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
}

/** Starts `bin` with `argv` on a thread of its own. Never throws: a failure comes through onEnd. */
export function spawnOff(bin: string, argv: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; killWaitMs?: number }): OffChild {
  let pid: number | undefined;
  let gone = false;
  let worker: Worker | undefined;
  const child: OffChild = {
    get pid() {
      return pid;
    },
    get gone() {
      return gone;
    },
    onData: undefined,
    onEnd: undefined,
    onSlow: undefined,
    end(input) {
      if (!gone) worker?.postMessage({ t: 'in', d: input } satisfies Down);
    },
    kill() {
      if (!gone) worker?.postMessage({ t: 'kill' } satisfies Down);
    },
    killNow() {
      if (gone) return;
      if (pid !== undefined) {
        try {
          if (process.platform === 'win32') treeKill(pid);
          else process.kill(pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
      worker?.postMessage({ t: 'kill' } satisfies Down);
    },
  };
  const finish = (e?: Error) => {
    if (gone) return;
    gone = true;
    try {
      child.onEnd?.(e);
    } catch {
      // a listener that throws must not break the bot
    }
  };
  try {
    const data: Start = { offChild: true, bin, argv, cwd: opts.cwd, env: { ...opts.env }, killWaitMs: opts.killWaitMs ?? 2000 };
    worker = new Worker(new URL(import.meta.url), { workerData: data, stdout: false, stderr: false });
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
      child.onSlow?.('start', m.ms);
    } else if (m.t === 'killed') child.onSlow?.('end', m.ms);
    else if (m.t === 'error') finish(new Error(m.m));
    else if (m.t === 'close') finish();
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
  child.on('error', (e) => {
    if (closed) return;
    closed = true;
    send({ t: 'error', m: e.message });
    port.close();
  });
  child.on('close', () => {
    if (closed) return;
    closed = true;
    send({ t: 'close' });
    port.close();
  });
  port.on('message', (m: Down) => {
    if (closed) return;
    if (m.t === 'in') {
      child.stdin!.end(m.d);
      return;
    }
    const k0 = Date.now();
    if (process.platform === 'win32' && child.pid !== undefined) {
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
