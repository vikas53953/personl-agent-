import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { QUIET_ARGS, endTree } from '../picture.js';
import { resolverRules } from './guard.js';

/**
 * The errand browser's driver (S6-B1): the PC's own Edge or Chrome, headless, driven over a pipe
 * (`--remote-debugging-pipe`: the browser reads commands on its fd 3 and writes answers on fd 4, one JSON
 * message each, ended by a zero byte). The browser opens no debugging port. A tiny client for the
 * browser's protocol, with flat sessions (one connection, a session id per tab, frame or worker).
 */

/** How long one command to the browser may take. */
const SEND_MS = 20_000;
/** The size of the window the pages are drawn in. */
export const VIEW = { width: 1280, height: 900 } as const;

/**
 * Switches the errand's browser is started with, besides the quiet ones every start gets (picture.ts).
 *
 * Proven only by the pipe probe on his PC (16 Dec, Edge 159): the pipe start itself and that no TCP port is opened;
 * that a new Edge profile picked up an account entry and called Edge's sync, and that UDP sockets (mDNS 5353 among
 * them) were open, which is why the switches below for sign-in, sync and discovery are here. Whether they close
 * those on Edge is first proven by the real-AI run on his PC (the account-entry row and a socket count); in this
 * container (Chromium 158 on Linux) only the start, the pipe and the resolver rules are measured.
 */
export function errandArgs(profileDir: string): string[] {
  return [
    ...QUIET_ARGS,
    '--remote-debugging-pipe',
    `--window-size=${VIEW.width},${VIEW.height}`,
    // The guard's second wall: local names and every private IP literal never resolve (guard.ts, measured).
    `--host-resolver-rules=${resolverRules()}`,
    // No proxy: the address a response came from is the site's own, so the guard can judge it.
    '--no-proxy-server',
    // WebRTC may open no UDP socket of its own; with no proxy it has no way out (the pages also lose the constructor).
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    // No calls home that are not the errand's: components, translate, phishing lists, field trials, reports, pings.
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-domain-reliability',
    '--disable-client-side-phishing-detection',
    '--disable-breakpad',
    '--disable-crash-reporter',
    '--no-pings',
    '--no-service-autorun',
    '--disable-field-trial-config',
    '--metrics-recording-only',
    // A prompt is answered "no" by the browser itself; the session also denies each permission by name.
    '--deny-permission-prompts',
    // No saved passwords or keys in the system's key store (Linux would ask for a keyring; macOS for the keychain).
    '--password-store=basic',
    '--use-mock-keychain',
    // Device discovery off: cast and DIAL (the media router), and the mDNS they use. Sign-in to the browser off
    // ("--disable-sync" above; Edge's own implicit sign-in has no documented switch: Microsoft documents only the
    // policy ImplicitSignInEnabled. "msImplicitSignin" is a guessed feature name, harmless if unknown, and unproven
    // until the account-entry row runs on his PC).
    '--disable-features=MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider,GlobalMediaControls,OptimizationHints,Translate,AutofillServerCommunication,InterestFeedContentSuggestions,CertificateTransparencyComponentUpdater,PrivacySandboxSettings4,msImplicitSignin',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];
}

/**
 * How many browser accounts the profile holds (S6-B1: none, after a run). Read from the profile's settings file
 * ("account_info", where Chromium and Edge keep the accounts signed in to the browser). 0 when there is no file yet.
 */
export function accountEntries(profileDir: string): number {
  const file = join(profileDir, 'Default', 'Preferences');
  if (!existsSync(file)) return 0;
  try {
    const prefs = JSON.parse(readFileSync(file, 'utf8')) as { account_info?: unknown };
    return Array.isArray(prefs.account_info) ? prefs.account_info.length : 0;
  } catch {
    return 0;
  }
}

/** A message from the browser that is no answer: an event, with the session it came from. */
export interface CdpEvent {
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

/** Splits what the browser writes into messages: JSON, each ended by a zero byte. */
export class PipeReader {
  private parts: Buffer[] = [];
  constructor(private readonly onMessage: (text: string) => void) {}

  push(chunk: Buffer): void {
    let at = 0;
    for (;;) {
      const end = chunk.indexOf(0, at);
      if (end < 0) break;
      this.parts.push(chunk.subarray(at, end));
      const text = Buffer.concat(this.parts).toString('utf8');
      this.parts = [];
      this.onMessage(text);
      at = end + 1;
    }
    if (at < chunk.length) this.parts.push(chunk.subarray(at));
  }
}

export class BrowserGone extends Error {
  constructor() {
    super('the browser is closed');
  }
}

export class CdpError extends Error {
  constructor(method: string, message: string) {
    // The browser's own words never hold text the runner typed: commands that carry typed text are never echoed.
    super(`${method}: ${message.slice(0, 200)}`);
  }
}

/** The connection to one running browser. */
export class Driver {
  private next = 0;
  private readonly waiting = new Map<number, { ok: (v: Record<string, unknown>) => void; fail: (e: Error) => void; method: string; timer: NodeJS.Timeout }>();
  private readonly listeners = new Set<(e: CdpEvent) => void>();
  private gone = false;
  readonly exited: Promise<void>;

  private constructor(
    private readonly child: ChildProcess,
    private readonly out: Writable,
    input: Readable,
  ) {
    this.exited = new Promise<void>((done) => {
      child.once('exit', () => done());
      child.once('error', () => done());
    });
    void this.exited.then(() => this.lost());
    const reader = new PipeReader((text) => this.receive(text));
    input.on('data', (d: Buffer) => reader.push(d));
    input.on('error', () => undefined);
    out.on('error', () => undefined);
  }

  /** Starts the browser at `bin` with `args` (errandArgs). No shell; stdin, stdout ignored; stderr read and dropped. */
  static start(bin: string, args: string[]): Driver {
    const child = spawn(bin, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    child.stderr?.on('data', () => undefined);
    const out = child.stdio[3] as Writable;
    const input = child.stdio[4] as Readable;
    return new Driver(child, out, input);
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get closed(): boolean {
    return this.gone;
  }

  /** Every event the browser sends. Returns the way to stop listening. */
  on(fn: (e: CdpEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** One command. Fails when the browser answers with an error, is gone, or takes longer than 20 s. */
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.gone) return Promise.reject(new BrowserGone());
    const id = ++this.next;
    return new Promise<T>((ok, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new CdpError(method, 'no answer in time'));
      }, SEND_MS);
      this.waiting.set(id, { ok: ok as (v: Record<string, unknown>) => void, fail, method, timer });
      this.out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  private receive(text: string): void {
    let m: { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof m.id === 'number') {
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.fail(new CdpError(w.method, m.error.message ?? 'failed'));
      else w.ok(m.result ?? {});
      return;
    }
    if (typeof m.method === 'string') {
      const e: CdpEvent = { method: m.method, params: m.params ?? {}, ...(m.sessionId ? { sessionId: m.sessionId } : {}) };
      for (const fn of this.listeners) {
        try {
          fn(e);
        } catch {
          // one listener's fault never stops the others
        }
      }
    }
  }

  private lost(): void {
    if (this.gone) return;
    this.gone = true;
    for (const [, w] of this.waiting) {
      clearTimeout(w.timer);
      w.fail(new BrowserGone());
    }
    this.waiting.clear();
  }

  /** Closes the browser: asked first, then its whole process tree is ended as pictures do it. Resolves once it is gone (5 s at most). */
  async close(): Promise<void> {
    if (!this.gone) {
      const asked = this.send('Browser.close').catch(() => undefined);
      const quick = await Promise.race([this.exited.then(() => true), asked.then(() => new Promise<boolean>((r) => setTimeout(() => r(false), 1500)))]);
      if (quick) return;
    }
    await endTree(this.child, this.exited);
    this.lost();
  }
}
