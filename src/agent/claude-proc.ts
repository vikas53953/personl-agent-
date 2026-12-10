import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

const MAX_WARM_MS = 4 * 60_000;

interface Running {
  child: ChildProcessWithoutNullStreams;
  stdout: string;
  startedAt: number;
  /** Set when the process ended or could not start. */
  ended: Error | 'closed' | undefined;
  onEnd: (() => void) | undefined;
}

/**
 * Runs one headless Claude Code process per request. Claude Code takes many
 * seconds to start, most of it before it reads its input. With `warm` on, the
 * next process is started ahead of time and waits with its input open, so a
 * message only pays for the answer. Each process still serves exactly one
 * request and holds no chat, so nothing carries over between turns.
 */
export class ClaudeProc {
  private spare: Running | undefined;
  private recycle: NodeJS.Timeout | undefined;
  private closed = false;

  constructor(
    private bin: string,
    private args: () => string[],
    private cwd: string,
    private label: string,
    private warm = false,
  ) {}

  /** Start the spare now, so even the first message is fast. */
  warmUp(): void {
    if (!this.warm || this.closed || this.spare) return;
    this.spare = this.start();
    clearTimeout(this.recycle);
    // A process that has waited too long is replaced, in case its sign-in or connection went stale.
    this.recycle = setTimeout(() => {
      this.spare?.child.kill();
      this.spare = undefined;
      this.warmUp();
    }, MAX_WARM_MS);
    this.recycle.unref();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.recycle);
    this.spare?.child.kill();
    this.spare = undefined;
  }

  run(input: string, signal: AbortSignal | undefined, timeoutMs: number): Promise<string> {
    let r = this.spare;
    this.spare = undefined;
    if (!r || r.ended) r = this.start();
    const running = r;
    setImmediate(() => this.warmUp());

    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (err) {
          running.child.kill();
          reject(err);
        } else resolve(running.stdout);
      };
      const onAbort = () => finish(new Error('stopped'));
      const timer = setTimeout(() => finish(new Error(`${this.label} timed out`)), timeoutMs);
      const settle = () => (running.ended instanceof Error ? finish(running.ended) : finish());
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      if (running.ended) return settle();
      running.onEnd = settle;
      running.child.stdin.end(input);
    });
  }

  private start(): Running {
    // No shell: arguments are passed as-is, so chat text can never become a command.
    const child = spawn(this.bin, this.args(), { cwd: this.cwd, shell: false, windowsHide: true });
    const r: Running = { child, stdout: '', startedAt: Date.now(), ended: undefined, onEnd: undefined };
    const end = (how: Error | 'closed') => {
      if (r.ended) return;
      r.ended = how;
      if (this.spare === r) this.spare = undefined;
      r.onEnd?.();
    };
    child.stdout.on('data', (d: Buffer) => (r.stdout += d.toString('utf8')));
    child.stderr.resume();
    child.on('error', (e) => end(new Error(`could not start ${this.label} (${this.bin}): ${e.message}`)));
    child.on('close', () => end('closed'));
    // If Claude Code exits before reading its input, the write fails. That must fail this request, not crash the agent.
    child.stdin.on('error', () => undefined);
    return r;
  }
}
