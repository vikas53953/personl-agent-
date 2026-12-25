import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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
/** How long a browser asked to close is given to close by itself before its tree is ended. */
const CLOSE_MS = 1500;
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
/** Chromium's own services the errand browser does not need (cast, DIAL, translate, hints, autofill's server...). */
const CHROMIUM_OFF = ['MediaRouter', 'DialMediaRouteProvider', 'CastMediaRouteProvider', 'GlobalMediaControls', 'OptimizationHints', 'Translate', 'AutofillServerCommunication', 'InterestFeedContentSuggestions', 'CertificateTransparencyComponentUpdater', 'PrivacySandboxSettings4'];
/**
 * Edge's own services, by the feature names Edge is reported to use (Microsoft documents none of them as switches, only
 * as policies): implicit sign-in, SmartScreen, shopping, the sidebar and its hub apps, "follow", the tracking-prevention
 * list's download, Office and Outlook in the sidebar, the new-tab page's content, the "Edge bar". All UNPROVEN: a name
 * Edge does not know is ignored, so a wrong one costs nothing; only a run on his PC (S6R-B2's connection count) can say
 * which of them hold. Edge still makes connections of its own to Microsoft, as his everyday Edge does (Known limits).
 */
const EDGE_OFF = ['msImplicitSignin', 'msSmartScreenProtection', 'msEdgeShopping', 'msShoppingTrigger', 'msEdgeShoppingUI', 'msEdgeSidebarV2', 'msHubApps', 'msUndersideButton', 'msEdgeFollow', 'msTrackingPreventionListDownload', 'msOfficeSidebar', 'msOutlookExtension', 'msNtpContent', 'msEdgeBar', 'msDefaultBrowserPrompt'];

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
    `--disable-features=${[...CHROMIUM_OFF, ...EDGE_OFF].join(',')}`,
    // Edge's own services (S6-B1; his PC run of 16 Dec saw Edge keep connections to Microsoft's addresses during an
    // errand, one before any page was opened). The variations (field trial) seed is not fetched, and no first-run or
    // default-browser page is offered. UNPROVEN on Edge: Microsoft documents no switch for these.
    '--variations-server-url=https://variations.invalid/',
    '--edge-skip-compat-layer-relaunch',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];
}

/**
 * The browser's environment (after the real-AI runs on his PC): the app's own, with the temp folder moved into the
 * errand's own profile folder. Edge left empty "Importer_0_4 (N)" folders in the system's temp folder over the runs
 * (most likely its first-run import step); whatever it drops in its temp folder now goes with the profile, which is
 * removed after every errand. UNPROVEN on Edge until a run on his PC.
 */
export function errandEnv(profileDir: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const tmp = join(profileDir, 'tmp');
  // Off Windows the browser puts a socket in its temp folder ("/org.chromium.Chromium.XXXXXX/SingletonSocket"), whose whole
  // path may be 107 characters: with a longer folder it ends at once. Then the system's own temp folder is used.
  if (process.platform !== 'win32' && tmp.length > 60) return { ...base };
  mkdirSync(tmp, { recursive: true });
  return { ...base, TMP: tmp, TEMP: tmp, TMPDIR: tmp };
}

/**
 * How many browser accounts the profile holds (S6-B1: none, after a run). Read from the profile's settings file
 * ("account_info", where Chromium and Edge keep the accounts signed in to the browser), and from the browser's
 * "Local State" (its list of profiles, "profile.info_cache", where Chromium keeps a signed-in profile's "gaia_id"
 * and "user_name"). 0 when there are no files yet.
 */
export function accountEntries(profileDir: string): number {
  const read = (file: string): Record<string, unknown> | undefined => {
    if (!existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  };
  let n = 0;
  const prefs = read(join(profileDir, 'Default', 'Preferences'));
  if (prefs && Array.isArray(prefs.account_info)) n += prefs.account_info.length;
  const local = read(join(profileDir, 'Local State')) as { profile?: { info_cache?: Record<string, { gaia_id?: unknown; user_name?: unknown }> } } | undefined;
  for (const p of Object.values(local?.profile?.info_cache ?? {})) {
    if ((typeof p?.gaia_id === 'string' && p.gaia_id) || (typeof p?.user_name === 'string' && p.user_name)) n++;
  }
  return n;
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
  /** The first command it was asked and did not answer. */
  command?: string;
}

export class CdpError extends Error {
  constructor(method: string, message: string) {
    // The browser's own words never hold text the runner typed: commands that carry typed text are never echoed.
    super(`${method}: ${message.slice(0, 200)}`);
  }
}

/** A command the browser did not answer in time (a page whose script never stops answers nothing). */
export class CdpTimeout extends CdpError {
  constructor(method: string) {
    super(method, 'no answer in time');
  }
}

/** The connection to one running browser. */
export class Driver {
  private next = 0;
  private readonly waiting = new Map<number, { ok: (v: Record<string, unknown>) => void; fail: (e: Error) => void; method: string; timer: NodeJS.Timeout }>();
  private readonly listeners = new Set<(e: CdpEvent) => void>();
  private gone = false;
  /** The system's code when the program could not be run at all (ENOENT, EACCES). */
  private notRun: string | undefined;
  readonly exited: Promise<void>;

  private constructor(
    private readonly child: ChildProcess,
    private readonly out: Writable,
    input: Readable,
  ) {
    this.exited = new Promise<void>((done) => {
      child.once('exit', () => done());
      child.once('error', (e: NodeJS.ErrnoException) => {
        this.notRun ??= e.code;
        done();
      });
    });
    void this.exited.then(() => this.lost());
    const reader = new PipeReader((text) => this.receive(text));
    input.on('data', (d: Buffer) => reader.push(d));
    input.on('error', () => undefined);
    out.on('error', () => undefined);
  }

  /**
   * Starts the browser at `bin` with `args` (errandArgs). No shell; stdin, stdout ignored; stderr read and dropped.
   * `env`: the process's environment (errandEnv), else the app's own.
   */
  static start(bin: string, args: string[], env?: NodeJS.ProcessEnv): Driver {
    const child = spawn(bin, args, { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], ...(env ? { env } : {}) });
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

  /** How the process stands, for the log: its exit code, the signal that ended it, or that it still runs. */
  get standing(): string {
    if (this.child.pid === undefined) return `never ran${this.notRun ? ` (${this.notRun})` : ''}`;
    if (this.child.exitCode !== null) return `exit code ${this.child.exitCode}`;
    if (this.child.signalCode !== null) return `ended by ${this.child.signalCode}`;
    return 'process still running';
  }

  /** The command that has waited longest for its answer. */
  get asked(): string | undefined {
    return [...this.waiting.values()][0]?.method;
  }

  /** Every event the browser sends. Returns the way to stop listening. */
  on(fn: (e: CdpEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** One command. Fails when the browser answers with an error, is gone, or takes longer than `ms` (20 s). */
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string, ms = SEND_MS): Promise<T> {
    if (this.gone) return Promise.reject(Object.assign(new BrowserGone(), { command: method }));
    const id = ++this.next;
    return new Promise<T>((ok, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new CdpTimeout(method));
      }, ms);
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
      w.fail(Object.assign(new BrowserGone(), { command: w.method }));
    }
    this.waiting.clear();
  }

  /**
   * Closes the browser: asked first (it writes its profile as it goes), for a short while, then its whole process
   * tree is ended as pictures do it, always, also when the browser itself has already gone (on Windows its helper
   * processes can outlive it and hold the profile folder). Resolves once it is gone (about 7 s at most, also for a
   * browser that answers nothing).
   */
  async close(): Promise<void> {
    if (!this.gone) {
      void this.send('Browser.close', {}, undefined, CLOSE_MS).catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.exited, new Promise<void>((r) => (timer = setTimeout(r, CLOSE_MS)))]);
      clearTimeout(timer);
    }
    await endTree(this.child, this.exited);
    this.lost();
  }
}
