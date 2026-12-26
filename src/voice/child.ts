import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';

/**
 * S3 law 14: speech engines are offline children. Fixed arguments, no shell, a stripped
 * environment (no .env values, no tokens), a hard timeout with SIGKILL, one at a time.
 * Their stderr is never read, so nothing they print can reach the chat, the store or the log.
 */

/** Thrown for every failure of a speech child. Its message is fixed: never the child's output or a path. */
export class SpeechChildError extends Error {
  constructor(readonly why: 'start' | 'timeout' | 'exit' | 'stopped' | 'too much') {
    super(`speech engine ${why}`);
    this.name = 'SpeechChildError';
  }
}

/** Only what a program needs to start on Windows and Linux. Nothing from .env. */
const KEEP_ENV = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'LANG', 'LC_ALL'];

export function strippedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of KEEP_ENV) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

export type Schedule = (fn: () => void, ms: number) => () => void;
export const realSchedule: Schedule = (fn, ms) => {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
};

let lockChain: Promise<unknown> = Promise.resolve();

/** One speech child at a time across the whole agent (law 14). */
export function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = lockChain.then(fn, fn);
  lockChain = run.catch(() => undefined);
  return run;
}

let unshareCache: string | null | undefined;

/**
 * S3-V11: on Linux the engine runs under `unshare -rn` (a new user and network namespace with
 * no network) when that works for this user. Checked once; elsewhere, or when it fails, undefined.
 */
export async function unsharePath(): Promise<string | undefined> {
  if (unshareCache !== undefined) return unshareCache ?? undefined;
  unshareCache = null;
  if (process.platform !== 'linux') return undefined;
  const bin = ['/usr/bin/unshare', '/bin/unshare'].find((p) => existsSync(p));
  if (!bin) return undefined;
  const ok = await new Promise<boolean>((resolve) => {
    const c = spawn(bin, ['-rn', '--', process.execPath, '-e', ''], { shell: false, stdio: 'ignore', env: strippedEnv(), windowsHide: true });
    c.on('error', () => resolve(false));
    c.on('exit', (code) => resolve(code === 0));
  });
  if (ok) unshareCache = bin;
  return unshareCache ?? undefined;
}

export interface ChildOptions {
  /** Bytes written to the child's stdin, which is then closed. Without it stdin is empty. */
  stdin?: Uint8Array;
  /** Most stdout bytes kept; past it the child is killed and the run fails with 'too much'. 0 ignores stdout. */
  maxOut: number;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  schedule?: Schedule | undefined;
  /** Run under `unshare -rn` when it works (Linux). */
  noNetwork?: boolean;
  /** Called with the spawn call, for tests that check the exact arguments and options. */
  onSpawn?: ((bin: string, args: readonly string[], opts: { shell: false; env: NodeJS.ProcessEnv }) => void) | undefined;
}

/** Runs one child to its end. Resolves to its stdout on exit code 0; anything else is a SpeechChildError. */
export async function runChild(bin: string, args: readonly string[], o: ChildOptions): Promise<Uint8Array> {
  if (o.signal?.aborted) throw new SpeechChildError('stopped');
  const wrap = o.noNetwork ? await unsharePath() : undefined;
  // Law 14: on Linux the engine never runs with the network just because the wrapper failed.
  // `VOICE_SANDBOX=off` in .env is the owner's explicit choice to run it without the wrapper.
  if (o.noNetwork && !wrap && process.platform === 'linux' && process.env['VOICE_SANDBOX'] !== 'off') {
    throw new SpeechChildError('start');
  }
  const file = wrap ?? bin;
  const argv = wrap ? ['-rn', '--', bin, ...args] : [...args];
  const env = strippedEnv();
  o.onSpawn?.(file, argv, { shell: false, env });
  return new Promise<Uint8Array>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, argv, {
        shell: false,
        env,
        cwd: tmpdir(),
        windowsHide: true,
        stdio: [o.stdin ? 'pipe' : 'ignore', o.maxOut > 0 ? 'pipe' : 'ignore', 'ignore'],
      });
    } catch {
      reject(new SpeechChildError('start'));
      return;
    }
    let why: SpeechChildError['why'] | undefined;
    const kill = (w: SpeechChildError['why']) => {
      why ??= w;
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
    };
    const cancel = (o.schedule ?? realSchedule)(() => kill('timeout'), o.timeoutMs);
    const onAbort = () => kill('stopped');
    o.signal?.addEventListener('abort', onAbort, { once: true });
    const parts: Uint8Array[] = [];
    let total = 0;
    child.stdout?.on('data', (d: Buffer) => {
      total += d.length;
      if (total > o.maxOut) return kill('too much');
      parts.push(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
    });
    if (o.stdin && child.stdin) {
      child.stdin.on('error', () => undefined); // a child that exits early closes its stdin
      child.stdin.end(Buffer.from(o.stdin.buffer, o.stdin.byteOffset, o.stdin.byteLength));
    }
    let finished = false;
    const done = (err?: SpeechChildError) => {
      if (finished) return;
      finished = true;
      cancel();
      o.signal?.removeEventListener('abort', onAbort);
      if (err) return reject(err);
      const out = new Uint8Array(total);
      let p = 0;
      for (const x of parts) {
        out.set(x, p);
        p += x.length;
      }
      resolve(out);
    };
    child.on('error', () => done(new SpeechChildError(why ?? 'start')));
    child.on('close', (code) => {
      if (why) return done(new SpeechChildError(why));
      if (code !== 0) return done(new SpeechChildError('exit'));
      done();
    });
  });
}
