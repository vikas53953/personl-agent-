import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { ChannelAdapter } from './types.js';
import type { Store } from './store.js';
import { dayKey, formatWhen } from './time.js';

// The always-on host (spec part H): the brain sign-in check, the "another copy" notice,
// the /status text and the optional dead-man ping. Nothing here listens on a port (law 2).

export const HOST_TEXT = {
  signInMissing: 'My brain is not signed in on the server. Sign in there with: claude auth login',
  signInEnds: (date: string) => `My brain's sign-in ends on ${date}. Sign in again on the server before then.`,
  otherCopy: 'Another copy of me is running somewhere else. Stop the old one.',
} as const;

export const SIGN_IN_EVERY_MS = 6 * 3600_000;
const WARN_DAYS = 10;
const AUTH_TIMEOUT_MS = 30_000;

export type SignInState = { state: 'ok' } | { state: 'missing' } | { state: 'ending'; date: string } | { state: 'unknown' };

/** Lines a signed-in `claude auth status --text` prints, in the versions seen so far. */
const SIGNED_IN_WORDS = /^\s*(Login method|Auth token|API key|Organization|Email)\s*:|\b(logged|signed) in\b/im;

/** What `claude auth status --text` printed, made into one of four answers. */
export function parseAuthStatus(exitCode: number | null, out: string, now: Date): SignInState {
  if (exitCode === null) return { state: 'unknown' }; // timed out or killed
  if (exitCode !== 0 || /\bnot (logged|signed) in\b/i.test(out)) return { state: 'missing' };
  const line = out.split(/\r?\n/).find((l) => /^\s*Sign-in ends:/i.test(l));
  // Exit 0 alone proves nothing: a broken or wrong binary can print anything. Only words a signed-in
  // Claude Code prints count as yes; anything else is "could not tell".
  if (!line && !SIGNED_IN_WORDS.test(out)) return { state: 'unknown' };
  if (!line) return { state: 'ok' }; // older Claude Code, another kind of credential, or no date known
  // "Sign-in ends: between 2026-11-20 and 2026-11-23 (2026-11-23T17:04:11.000Z)". The earlier date counts.
  const day = /(\d{4})-(\d{2})-(\d{2})/.exec(line);
  const soon = /any day now|may have ended/i.test(line);
  if (!day) return soon ? { state: 'ending', date: dateText(now.toISOString().slice(0, 10)) } : { state: 'ok' };
  const ends = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  const days = (ends - now.getTime()) / 86_400_000;
  if (soon || days < WARN_DAYS) return { state: 'ending', date: dateText(day[0]) };
  return { state: 'ok' };
}

/** "2026-11-20" as "Fri 20 Nov 2026". */
function dateText(iso: string): string {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d, 12));
  return t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(',', '');
}

/**
 * Runs `claude auth status --text`. `pre` lets a test run a fake through node. Never uses a shell.
 * The answer comes by this function's own timer: a `claude` that ignores SIGTERM, or leaves a
 * child holding its output open, cannot keep the check waiting. On time-out it is killed with SIGKILL.
 */
export function runAuthStatus(bin: string, pre: string[] = [], timeoutMs = AUTH_TIMEOUT_MS): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (r: { code: number | null; out: string }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, [...pre, 'auth', 'status', '--text'], { cwd: tmpdir(), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return finish({ code: 127, out: '' });
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
      finish({ code: null, out });
    }, timeoutMs);
    timer.unref();
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      if (out.length < 64 * 1024) out += d;
    });
    child.on('error', (e: NodeJS.ErrnoException) => {
      // Claude Code is not installed: not signed in either.
      finish(e.code === 'ENOENT' ? { code: 127, out: '' } : { code: null, out });
    });
    child.on('close', (code, signal) => finish({ code: signal ? null : code, out }));
  });
}

export interface HostWatchOptions {
  /** Runs the sign-in check. Undefined when the brain is an API key: then nothing is checked. */
  authStatus?: () => Promise<{ code: number | null; out: string }>;
  now?: () => Date;
  timeZone: string;
  log?: (line: string) => void;
}

/**
 * Tells the owner about the host itself: a missing or ending brain sign-in (at most once per
 * 6 hours for the same answer, also across restarts), and another copy polling the same bot
 * (at most once a day).
 */
export class HostWatch {
  private timer: NodeJS.Timeout | undefined;
  private last: SignInState | undefined;
  private now: () => Date;

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private opts: HostWatchOptions,
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  start(): void {
    if (!this.opts.authStatus) return;
    void this.checkSignIn();
    this.timer = setInterval(() => void this.checkSignIn(), SIGN_IN_EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Yes, no, or undefined when not checked (yet) or not a plan brain. */
  signedIn(): boolean | undefined {
    if (!this.last || this.last.state === 'unknown') return undefined;
    return this.last.state !== 'missing';
  }

  async checkSignIn(): Promise<SignInState> {
    if (!this.opts.authStatus) return { state: 'unknown' };
    let r: { code: number | null; out: string };
    try {
      r = await this.opts.authStatus();
    } catch {
      r = { code: null, out: '' };
    }
    const now = this.now();
    const s = parseAuthStatus(r.code, r.out, now);
    this.last = s;
    if (s.state === 'missing') await this.tellOnce('host_signin_told', 'missing', HOST_TEXT.signInMissing, now);
    if (s.state === 'ending') await this.tellOnce('host_signin_told', `ends ${s.date}`, HOST_TEXT.signInEnds(s.date), now);
    return s;
  }

  /** The Telegram adapter's log line. A 409 there means another copy polls the same bot. */
  onTelegramLog(line: string): void {
    if (!line.startsWith(CONFLICT_LOG)) return;
    void this.otherCopy();
  }

  async otherCopy(): Promise<void> {
    const now = this.now();
    const today = dayKey(now, this.opts.timeZone);
    if (this.store.getKv('host_other_copy_told') === today) return;
    if (await this.tell(HOST_TEXT.otherCopy)) this.store.setKv('host_other_copy_told', today);
  }

  /** Sends `text` unless the same `what` was told within the last 6 hours. */
  private async tellOnce(key: string, what: string, text: string, now: Date): Promise<void> {
    const prev = this.store.getKv(key);
    if (prev) {
      const [at = '', ...rest] = prev.split(' ');
      if (rest.join(' ') === what && now.getTime() - Date.parse(at) < SIGN_IN_EVERY_MS - 60_000) return;
    }
    if (await this.tell(text)) this.store.setKv(key, `${now.toISOString()} ${what}`);
  }

  private async tell(text: string): Promise<boolean> {
    const owner = this.store.getOwner(this.channel.channel);
    if (!owner) return false;
    try {
      await this.channel.send({ channel: this.channel.channel, to: owner, text });
      this.store.audit('send', `${this.channel.channel} ${text.length} chars`);
      return true;
    } catch {
      this.store.audit('error', 'host notice could not be sent');
      return false;
    }
  }
}

/** The start of the line src/channels/telegram.ts logs on a 409 Conflict. A unit test keeps the two in step. */
export const CONFLICT_LOG = 'Another copy of this bot is running with the same token';

export interface HostInfo {
  /** AGENT_HOST_LABEL: the owner's own word for this machine. */
  label: string | undefined;
  upSince: Date;
  /** Undefined: not checked yet. 'api': the brain is an API key, so there is no sign-in. */
  brainSignedIn: () => boolean | undefined | 'api';
  /** Undefined until a WhatsApp adapter exists. */
  whatsappLinked?: () => boolean;
}

export type GoogleState = 'connected' | 'not connected' | 'not set up';

/** The /status answer (S2-H7). */
export function statusText(info: HostInfo, google: GoogleState, tz: string): string {
  const brain = info.brainSignedIn();
  const brainText = brain === 'api' ? 'API key, no sign-in needed' : brain === undefined ? 'not checked yet' : brain ? 'yes' : 'no';
  return [
    `Host: ${info.label || 'no name set (put AGENT_HOST_LABEL in .env)'}`,
    `Up since: ${formatWhen(info.upSince, tz)}`,
    `Brain signed in: ${brainText}`,
    `Google: ${google}`,
    `WhatsApp linked: ${info.whatsappLinked?.() ? 'yes' : 'no'}`,
  ].join('\n');
}

export const DEADMAN_EVERY_MS = 5 * 60_000;

/**
 * S2-H9, off unless AGENT_DEADMAN_URL is set: one HTTPS GET every 5 minutes to a check service
 * the owner signed up for, so he hears when the whole server is down. Nothing is sent but the GET.
 */
export class DeadMan {
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private url: string | undefined,
    private get: (url: string) => Promise<unknown> = (u) => fetch(u, { method: 'GET', signal: AbortSignal.timeout(15_000) }),
    private everyMs = DEADMAN_EVERY_MS,
  ) {}

  start(): void {
    if (!this.url || this.timer) return;
    const ping = () => void this.get(this.url as string).catch(() => undefined);
    ping();
    this.timer = setInterval(ping, this.everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
