import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { clean } from '../agent/directives.js';
import { escapeTags } from '../agent/claude-code-brain.js';
import { NoBrowser, findBrowser } from '../picture.js';
import { removeSurely, sweepFolders } from '../temp-sweep.js';
import { BrowserGone, CdpError, CdpTimeout, Driver, VIEW, accountEntries, errandArgs, errandEnv, type CdpEvent } from './driver.js';
import { Guard, REFUSED, onSite, parseAddress, plainHost, type Refusal, type Resolver } from './guard.js';
import { baseSite, loginSiteOf, siteName } from './site.js';
import { INVISIBLE, fieldKind, finalPress, shownValue, signInPress, userStepPress, type ControlDesc, type FieldKind, type FinalReason } from './press.js';
import { hideIn } from './hide.js';
import { ITEMS_MAX, agentCall, type Aim, type Item, type RawControl, type RawField, type Snapshot } from './view.js';

/**
 * One errand's browser (S6-B1 to S6-B8): the locked browser and everything the runner (milestone 2) and the app
 * (milestones 2 and 3) may do with it. No model is in here, and nothing of the app's.
 *
 * What it returns that came from a page is outside text: cleaned as web results are (directives and the app's own
 * tags taken out), with every registered secret replaced by "[hidden]", hidden before anything is cut. No answer
 * and no error holds a secret, and no audit line holds typed text.
 */

/** Limits per errand (S6-B7). */
export const LIMITS = { actions: 60, pages: 40, workMs: 12 * 60_000, bytes: 25 * 1024 * 1024 } as const;
export type Limits = { [K in keyof typeof LIMITS]: number };

/** The most text `look` gives (S6-B4). */
export const TEXT_MAX = 6000;
/** At most this many tabs; older ones are closed (S6-B3). */
export const TABS_MAX = 3;
/** How long a page may send data after a press he approved (S6-B6 c); the next action closes it sooner. */
export const SENDING_MS = 15_000;
/** The longest `wait`. */
export const WAIT_MAX_S = 10;
/** How long an action waits for the page to finish loading. */
const SETTLE_MS = 10_000;
/** How long one call into the page may take: a page whose script never stops answers nothing (S6-B4). */
const PAGE_MS = 8000;

/** The permissions denied by name (S6-B3), on top of the browser's own "deny every prompt". */
const DENIED = [
  'geolocation', 'notifications', 'camera', 'microphone', 'clipboard-read', 'clipboard-write', 'midi', 'midi-sysex',
  'background-sync', 'background-fetch', 'payment-handler', 'idle-detection', 'local-fonts', 'window-management',
  'display-capture', 'nfc', 'accelerometer', 'gyroscope', 'magnetometer', 'ambient-light-sensor', 'storage-access',
  'top-level-storage-access', 'persistent-storage', 'protected-media-identifier', 'speaker-selection', 'captured-surface-control',
  'keyboard-lock', 'pointer-lock', 'local-network-access', 'wake-lock', 'system-wake-lock', 'automatic-fullscreen',
];

/**
 * Switched off in every page, frame and worker before its own scripts run: the ways out the browser does not let the
 * app see request by request (WebSocket and WebSocketStream, WebTransport, WebRTC). Measured with Chromium 158: the
 * request interception does not see a WebSocket handshake; this script also runs in an about:blank frame a page
 * makes, and in a worker that is held until it has run.
 */
export const SWITCH_OFF = `(() => { for (const k of ['WebSocket', 'WebSocketStream', 'WebTransport', 'WebTransportError', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCRtpSender', 'RTCRtpReceiver']) { try { delete globalThis[k]; } catch {} try { if (k in globalThis) Object.defineProperty(globalThis, k, { value: undefined, configurable: false, writable: false }); } catch {} } })();`;

/**
 * Test pages, served by the driver itself (no server, no port): the address in, the page out, or undefined for
 * "no such site". Only `ErrandBrowser.start` takes it, from the code that starts the errand; no method of the
 * session and nothing the runner can send reaches it. With it set, nothing goes to the network at all.
 */
export type TestPages = (url: string, method: string) => { status?: number; type?: string; headers?: Record<string, string>; body: string | Uint8Array } | undefined;

export interface ErrandOptions {
  /**
   * The folder the errand's profile is made in (the app passes `errand-profile` under its data folder). Every start
   * makes a new, empty profile folder inside it, and the close removes it (S6-B1).
   */
  profileDir: string;
  /** The browser; found as pictures find it when not given. */
  bin?: string;
  /** Looks names up (tests inject one). */
  resolver?: Resolver;
  /** One line per address opened, press and refusal (S6-B8). Never typed text. */
  audit?: (line: string) => void;
  limits?: Partial<Limits>;
  now?: () => number;
  /** See TestPages. */
  testPages?: TestPages;
  /** How long the whole start may take (START_MS). */
  startMs?: number;
  /** Aborted: the start is given up at once and its browser ended (/stop, shutdown). */
  signal?: AbortSignal;
}

/** The name every errand's profile folder starts with. */
export const PROFILE_PREFIX = 'errand-';

/**
 * How long the whole start may take, from the first command to an empty page that is ready. The browser has to load itself
 * and make a new profile first: 1 to 7 s on his PC (25 Dec), but a browser start took up to 26 s there when it was busy
 * (18 Dec), so the 20 s of an ordinary command is too short.
 */
export const START_MS = 40_000;

/** The browser did not start. `fault`: what failed and how its process stood, in fixed words, for the log. */
export class NoStart extends Error {
  /** `cleared`: resolves once the place is free for another start (at once, unless that browser is still ending). */
  constructor(
    readonly fault: string,
    readonly cleared: Promise<void> = Promise.resolve(),
  ) {
    super('the browser did not start');
  }
}

/** What every action answers. */
export interface ActResult {
  ok: boolean;
  /** A short line for the runner, cleaned. */
  says: string;
  /** Whether the page changed: a new page, the same page with new content, or nothing. */
  changed?: 'new page' | 'content' | 'none';
  /** The press needs his approval (S6-B6). */
  final?: boolean;
  /** The errand is over (a limit, a refusal that ends it, closed). */
  over?: boolean;
  /** Forms a press that passed rule (b) sent without a card during this action (S6-E7: "Sent without asking"). */
  sentWithoutCard?: { words: string; host: string; why?: string }[];
}

/** What an approved press did (S6-E7): the click went out, where sending went, and whether the result loaded. */
export interface PressResult extends ActResult {
  /** The app's click (or Enter) reached the page. False: nothing was pressed. */
  clicked?: boolean;
  /** Hosts that requests sending data (or a new page) went to after the press, as the guard let them through. */
  sentTo?: string[];
  /** The page settled after the press and the errand was not over: the result was seen. */
  loaded?: boolean;
}

export interface LookResult extends ActResult {
  page?: {
    address: string;
    title: string;
    text: string;
    items: Item[];
    foreign: string[];
    more: number;
    /** The text was cut (at 6,000 characters, or the page's own cap): scrolling shows more. */
    textCut: boolean;
    /** The page is scrolled down, or things to operate were passed over by scrolling: the look starts at what is on screen. */
    fromScreen: boolean;
  };
}

export interface SeeResult extends ActResult {
  png?: Uint8Array;
  /**
   * Why no screenshot was taken (milestone 3, B4): a secret shows in clear, or (after a saved password was typed) the
   * page holds a part the app cannot read: a frame of another site or a closed shadow root.
   */
  refused?: 'secret' | 'unreadable';
}

/** One filled field as the approval card shows it (S6-E5). */
export interface Filled {
  label: string;
  value: string;
  kind: FieldKind;
  /** The whole value's length, when the value shown was cut at 60 characters. */
  length?: number;
}

/** The answer to "is press N final, and why" (milestone 2's press_final). */
export interface FinalAsk {
  ok: boolean;
  says: string;
  final?: boolean;
  reasons?: FinalReason[];
  /** The words on the control as he would see them: the visible text, and the screen readers' name beside it when the two differ; cleaned, each at most 60 characters. */
  words?: string;
  host?: string;
  /** Where the control's form sends to, when it sends one (S6-E5: said on the card when it is another host). */
  to?: string;
  /** Values the form sends that the page set itself and does not show (hidden inputs). */
  hidden?: number;
  /** The words with every text the errand typed masked, for audit lines (S6-B8). */
  auditWords?: string;
  filled?: Filled[];
  /** To press it after his approval, once, if the page, the control, where its form goes, how, and every value in it are still the same. Given for any control. */
  token?: string;
}

/** Another errand's browser is still open (one at a time, S6-B1). */
export class ErrandBusy extends Error {
  constructor() {
    super('an errand browser is already open');
  }
}

export { hideIn };

/** Text from a page, made safe to hand on: secrets hidden first, then cleaned like web results, then hidden again (the cleaning can put a secret together). */
export function outsideText(text: string, secrets: readonly string[] = []): string {
  return hideIn(escapeTags(clean(hideIn(text, secrets))), secrets);
}

/** One line: every run of white space (a newline too) is one space. Page words can never make a line of their own. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** How long a click waits for a tab its page opens (S6-B3). */
const POPUP_MS = 3000;

interface Tab {
  targetId: string;
  sessionId: string;
  loading: boolean;
  /** Counts the main frame's new documents: numbers and tokens hold only within one. */
  doc: number;
  world?: { contextId: number; doc: number };
  opened: number;
  /** The address of the page in it. */
  url?: string;
  /** The page in view is the browser's own "could not load" page. */
  errorPage?: boolean;
  /** Its page crashed or stopped answering. */
  crashed?: boolean;
  /** The tab whose page opened this one (a new tab from a click). */
  opener?: string;
}

let active: ErrandBrowser | undefined;

/** The app's own empty page, served only while the browser starts (to read its client hints). */
const START_URL = 'https://errand-start.invalid/';

/** Fields whose value a person picks rather than types: set in the page's own format (S6-B5). */
const PICKED = new Set(['date', 'time', 'month', 'week', 'datetime-local']);
const PICKED_FORMAT: Record<string, string> = {
  date: 'a date such as 2026-12-20 or 20/12/2026',
  time: 'a time such as 09:30 or 9:30 pm',
  month: 'a month such as 2026-12',
  week: 'a week such as 2026-W51',
  'datetime-local': 'a date and time such as 2026-12-20T09:30',
};

/** True while an errand browser is open in this app. */
export function errandOpen(): boolean {
  return active !== undefined;
}

/** How long a new errand waits for the browser of the one before: longer than a browser that cannot be ended keeps its place (GONE_MS in browser-proc.ts, and its close before that). */
const PLACE_MS = 75_000;

/**
 * Waits while the browser of an ended errand still closes. On Windows its whole process tree is ended by a program of its
 * own (taskkill), and on a busy PC starting that alone can take seconds, so the errand can be over for him before its
 * browser is gone. A browser whose errand still runs is not waited for: start() answers with ErrandBusy, as before.
 */
export async function placeFree(signal?: AbortSignal, capMs = PLACE_MS): Promise<void> {
  const until = Date.now() + capMs;
  while (active?.over !== undefined && !signal?.aborted && Date.now() < until) await sleep(50);
}

type InPageError = { error: string; by?: string };

/** What failed at the start: the command and a kind of fault, or a system error code. Never a path or the browser's own words. */
export function startFault(e: unknown): string {
  if (e instanceof NoStart) return e.fault;
  if (e instanceof ErrandBusy) return 'the one before was still open';
  if (e instanceof NoBrowser) return 'no browser found';
  if (e instanceof BrowserGone) return `ended before it answered ${e.command ?? 'anything'}`;
  if (e instanceof CdpTimeout) return `no answer in time to ${/^[A-Za-z.]{3,60}/.exec(e.message)?.[0] ?? 'a command'}`;
  if (e instanceof CdpError) return `refused ${/^[A-Za-z.]{3,60}/.exec(e.message)?.[0] ?? 'a command'}`;
  if (!(e instanceof Error)) return 'unknown';
  const code = (e as NodeJS.ErrnoException).code;
  if (typeof code === 'string' && /^[A-Z_]{2,30}$/.test(code)) return code;
  if (e.message === 'the browser opened no page') return e.message;
  return /^[A-Za-z]{3,30}$/.test(e.name) ? e.name : 'Error';
}

export class ErrandBrowser {
  private readonly guard: Guard;
  private readonly limits: Limits;
  private readonly now: () => number;
  private readonly tabs = new Map<string, Tab>();
  private readonly bySession = new Map<string, { type: string; targetId: string }>();
  private current: Tab | undefined;
  private tabOrder = 0;
  private ua = '';
  /** The browser's own client hints, with no "Headless" in them (choice 22). Read once at the start. */
  private uaMeta: Record<string, unknown> | undefined;
  /** True while the start reads the client hints from the app's own empty page. */
  private starting = false;
  /** The hints are read: every new tab, frame and worker gets the override as it attaches. */
  private hintsRead = false;
  private readonly secrets: string[] = [];
  /** A saved password was typed into the page: `see` is then also refused where the app cannot read the page. */
  private secretTyped = false;
  /** Every text the errand typed, as text: a field holding one counts as filled by the errand, also after the page drew it again; never in an audit line. */
  private readonly typed = new Set<string>();
  private readonly notes: string[] = [];
  private readonly noted = new Set<string>();
  private readonly tokens = new Map<string, { targetId: string; doc: number; gen: number; n: number; enter: boolean; key: string }>();
  private actions = 0;
  private pages = 0;
  private bytes = 0;
  private readonly startedAt: number;
  private pausedMs = 0;
  private pausedAt: number | undefined;
  private overWhy: string | undefined;
  /** The start is done. */
  private up = false;
  /** The one close of this browser: every caller of end() waits for the same one. */
  private ending: Promise<void> | undefined;
  private looked = false;
  /** The numbering of the last look: every call on a number names it. */
  private gen = 0;
  /** Things to operate the look passes over: the page is at its end but more are past the cap (scroll moves this on). */
  private skip = 0;
  /** How many things to operate the last look found from the screen on (passed over, numbered and past the cap). */
  private lastTotal = 0;
  /** A page-level address was refused during this action: the page stays where it was. */
  private topRefused = false;
  private closedAccounts: number | undefined;
  /** While an approved press settles: the hosts the guard let sending (or a new page) go to (S6-E7). */
  private recording: { sent: string[] } | undefined;
  /** The control whose form a press that passed rule (b) may send once, and the forms that did go without a card. */
  private oneFor: { words: string; host: string; login?: 'signIn' | 'userStep' } | undefined;
  private readonly autoSent: { words: string; host: string; why?: string }[] = [];
  /** Hosts where the sign-in press after a saved login was made (S6-V7): the errand's line of fact says so. */
  private readonly signedIn: string[] = [];
  /** The sign-in pass and the user-name-step pass are once per errand (S6-V7, A4, A11). */
  private signInUsed = false;
  private userStepUsed = false;
  /** use_login typed into this document: its next press may be the sign-in a page's script sends (B1). */
  private loginPending: { targetId: string; doc: number; kind: 'signIn' | 'userStep' } | undefined;

  private constructor(
    private readonly driver: Driver,
    private readonly opts: ErrandOptions,
    /** This errand's own profile folder, new and empty at the start, removed at the close. */
    readonly profilePath: string,
  ) {
    this.now = opts.now ?? Date.now;
    this.guard = new Guard(opts.resolver, this.now);
    this.limits = { ...LIMITS, ...opts.limits };
    this.startedAt = this.now();
  }

  /** Starts the errand's browser (S6-B1). One at a time: a second start while one is open fails with ErrandBusy. */
  static async start(opts: ErrandOptions): Promise<ErrandBrowser> {
    if (active) throw new ErrandBusy();
    if (opts.signal?.aborted) throw new NoStart('given up before it started');
    const bin = opts.bin ?? findBrowser();
    if (!bin) throw new NoBrowser();
    // A whole path, always: the browser is another program and does not work from the bot's folder (Edge and Chrome on
    // Windows move to their own at the start). The live bot's data folder is "./data", so a path as given points somewhere
    // else: 6 of 6 starts failed that way on his PC, 8 of 8 worked with the whole path (25 Dec).
    const under = resolve(opts.profileDir);
    mkdirSync(under, { recursive: true });
    // One errand at a time, and this place is only theirs: a folder still here is a leftover, and it can hold page data.
    // The sweep reads the names now and goes on beside the start: he never waits for it, and the new folder is not in it.
    void sweepFolders(under, PROFILE_PREFIX);
    const profile = mkdtempSync(join(under, PROFILE_PREFIX));
    const asked = Date.now();
    let driver: Driver;
    try {
      driver = Driver.start(bin, errandArgs(profile), errandEnv(profile));
    } catch (e) {
      await removeSurely(profile);
      throw new NoStart(startFault(e));
    }
    const b = new ErrandBrowser(driver, opts, profile);
    active = b;
    // One limit on the whole start, and a stop reaches it: a browser that goes mute at any step holds him no longer than this.
    let limit: NodeJS.Timeout | undefined;
    let onStop: (() => void) | undefined;
    try {
      await Promise.race([
        b.setUp(),
        new Promise<never>((_, fail) => {
          limit = setTimeout(() => fail(new NoStart(driver.asked ? `no answer in time to ${driver.asked}` : 'no page in time')), opts.startMs ?? START_MS);
          onStop = () => fail(new NoStart('given up while it started'));
          opts.signal?.addEventListener('abort', onStop, { once: true });
          if (opts.signal?.aborted) onStop();
        }),
      ]);
      if (b.overWhy) throw new NoStart('ended before its page was ready');
    } catch (e) {
      const fault = `${startFault(e)}, ${driver.standing}, ${driver.timing}`; // read before the close ends the process
      b.overWhy ??= 'the browser did not start'; // what the closing sets off is no news of a running errand
      throw new NoStart(fault, (await b.letGo()).cleared);
    } finally {
      clearTimeout(limit);
      if (onStop) opts.signal?.removeEventListener('abort', onStop);
    }
    b.up = true;
    b.audit(`errand: the browser is ready after ${Date.now() - asked} ms (${driver.timing})`);
    return b;
  }

  private async setUp(): Promise<void> {
    const d = this.driver;
    d.on((e) => this.onEvent(e));
    void d.exited.then(() => {
      // During the start its end is the start's own fault to tell, not the end of an errand that ran.
      if (this.up) this.finish('the browser closed');
      else this.overWhy ??= 'the browser closed';
      if (active === this) active = undefined;
    });
    const version = await d.send<{ userAgent: string }>('Browser.getVersion', {}, undefined, this.opts.startMs ?? START_MS);
    // Choice 22: the browser says what it is, except for the word "Headless".
    this.ua = version.userAgent.replace(/HeadlessChrome/g, 'Chrome');
    await d.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => undefined);
    for (const name of DENIED) await d.send('Browser.setPermission', { permission: { name }, setting: 'denied' }).catch(() => undefined);
    await d.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    await d.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    for (let i = 0; i < 100 && !this.current; i++) await sleep(50);
    if (!this.current) {
      await d.send('Target.createTarget', { url: 'about:blank' });
      for (let i = 0; i < 100 && !this.current; i++) await sleep(50);
    }
    if (!this.current) throw new Error('the browser opened no page');
    await this.readHints(this.current);
  }

  /**
   * The browser's client hints (the brands and platform a page can ask for) are read once from an empty page the
   * app serves itself, before any site is opened, so the override of the "Headless" word keeps them as they are
   * (an override of the user agent alone empties them; measured with Chromium 158).
   */
  private async readHints(tab: Tab): Promise<void> {
    const send = <T>(m: string, params: Record<string, unknown> = {}) => this.driver.send<T>(m, params, tab.sessionId);
    this.starting = true;
    try {
      await send('Page.navigate', { url: START_URL });
      const r = await send<{ result?: { value?: Record<string, unknown> } }>('Runtime.evaluate', {
        expression: `navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(['platform','platformVersion','architecture','model','bitness','fullVersionList','wow64']) : null`,
        awaitPromise: true,
        returnByValue: true,
      });
      const v = r.result?.value;
      if (v && Array.isArray(v.brands)) {
        const unheadless = (list: unknown) => (Array.isArray(list) ? list.map((b: { brand: string; version: string }) => ({ brand: String(b.brand).replace(/Headless\s*/g, ''), version: String(b.version) })) : undefined);
        this.uaMeta = {
          brands: unheadless(v.brands),
          fullVersionList: unheadless(v.fullVersionList),
          platform: String(v.platform ?? ''),
          platformVersion: String(v.platformVersion ?? ''),
          architecture: String(v.architecture ?? ''),
          model: String(v.model ?? ''),
          mobile: !!v.mobile,
          bitness: String(v.bitness ?? ''),
          wow64: !!v.wow64,
        };
      }
    } catch {
      // No hints: the user agent alone is set (pages then see no brands).
    } finally {
      this.hintsRead = true;
      for (const [sessionId] of this.bySession) await this.driver.send('Network.setUserAgentOverride', this.uaParams(), sessionId).catch(() => undefined);
      await send('Page.navigate', { url: 'about:blank' }).catch(() => undefined);
      for (let i = 0; i < 40 && tab.loading; i++) await sleep(50);
      this.starting = false;
    }
  }

  private uaParams(): Record<string, unknown> {
    return { userAgent: this.ua, ...(this.uaMeta ? { userAgentMetadata: this.uaMeta } : {}) };
  }

  // ------------------------------------------------------------------------------------------
  // Events
  // ------------------------------------------------------------------------------------------

  private onEvent(e: CdpEvent): void {
    const p = e.params as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    switch (e.method) {
      case 'Target.attachedToTarget':
        void this.attach(p.sessionId as string, p.targetInfo as { targetId: string; type: string; url: string; openerId?: string }, !!p.waitingForDebugger);
        return;
      case 'Target.detachedFromTarget':
        this.detach(p.sessionId as string);
        return;
      case 'Fetch.requestPaused':
        void this.paused(p);
        return;
      case 'Network.responseReceived': {
        const v = Guard.reached(p.response?.remoteIPAddress as string | undefined);
        if (!v.ok) this.reachedRefused(String(p.response?.url ?? ''));
        return;
      }
      case 'Network.loadingFinished':
        this.bytes += Number(p.encodedDataLength) || 0;
        if (this.bytes > this.limits.bytes && !this.overWhy) void this.end(`it read more than ${Math.round(this.limits.bytes / 1024 / 1024)} MB`);
        return;
      case 'Network.webSocketCreated':
        // The constructor is switched off in every page and worker: one that opens anyway ends the errand.
        this.audit(`errand: refused websocket ${this.where(String(p.url ?? ''))} (switched off)`);
        void this.end('a page opened a connection the errand does not allow');
        return;
      case 'Page.javascriptDialogOpening': {
        const kind = String(p.type ?? 'alert');
        void this.driver.send('Page.handleJavaScriptDialog', { accept: kind === 'beforeunload' }, e.sessionId).catch(() => undefined);
        this.note(`The page showed a box (${oneLine(kind)}), closed without saying yes: "${oneLine(String(p.message ?? '')).slice(0, 300)}"`);
        return;
      }
      case 'Page.fileChooserOpened':
        this.note('The page asked for a file from the PC. None is given.');
        this.audit('errand: refused file chooser');
        return;
      case 'Browser.downloadWillBegin':
      case 'Page.downloadWillBegin':
        this.note('The page started a download. Downloads are refused.');
        this.audit(`errand: refused download ${this.where(String(p.url ?? ''))}`);
        return;
      case 'Page.frameStartedLoading':
      case 'Page.frameStoppedLoading': {
        const tab = this.tabOf(e.sessionId);
        if (tab && p.frameId === tab.targetId) tab.loading = e.method === 'Page.frameStartedLoading';
        return;
      }
      case 'Page.frameNavigated': {
        const tab = this.tabOf(e.sessionId);
        const frame = p.frame as { id: string; parentId?: string; url: string; urlFragment?: string; unreachableUrl?: string };
        if (tab && !frame.parentId) this.navigated(tab, frame);
        return;
      }
      case 'Inspector.targetCrashed': {
        const tab = this.tabOf(e.sessionId);
        if (tab) tab.crashed = true;
        return;
      }
      default:
        return;
    }
  }

  private tabOf(sessionId: string | undefined): Tab | undefined {
    if (!sessionId) return undefined;
    const s = this.bySession.get(sessionId);
    return s ? this.tabs.get(s.targetId) : undefined;
  }

  private async attach(sessionId: string, info: { targetId: string; type: string; url: string; openerId?: string }, waiting: boolean): Promise<void> {
    const d = this.driver;
    // Sent in order without waiting for each answer: a held target answers some of them only once it runs, and the
    // browser handles one session's commands in the order they came, so all of them are in place before it runs.
    const sent: Promise<unknown>[] = [];
    const send = (m: string, params: Record<string, unknown> = {}) => sent.push(d.send(m, params, sessionId).catch(() => undefined));
    this.bySession.set(sessionId, { type: info.type, targetId: info.targetId });
    const autoAttach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    if (info.type === 'page') {
      // A tab a page opened counts as loading until its first page has loaded once (a click waits for it, S6-B3).
      const tab: Tab = { targetId: info.targetId, sessionId, loading: !!info.openerId, doc: 0, opened: ++this.tabOrder, url: info.url, ...(info.openerId ? { opener: info.openerId } : {}) };
      this.tabs.set(info.targetId, tab);
      send('Page.enable');
      send('Network.enable');
      send('Inspector.enable');
      send('Page.addScriptToEvaluateOnNewDocument', { source: SWITCH_OFF, runImmediately: true });
      send('Runtime.evaluate', { expression: SWITCH_OFF });
      if (this.hintsRead) send('Network.setUserAgentOverride', this.uaParams());
      send('Page.setInterceptFileChooserDialog', { enabled: true });
      send('Emulation.setDeviceMetricsOverride', { width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1, mobile: false });
      send('Target.setAutoAttach', autoAttach);
      // A new tab becomes the page in view; past three, the oldest is closed.
      this.show(tab);
      const pages = [...this.tabs.values()].sort((x, y) => x.opened - y.opened);
      while (pages.length > TABS_MAX) {
        const old = pages.shift()!;
        this.tabs.delete(old.targetId);
        void d.send('Target.closeTarget', { targetId: old.targetId }).catch(() => undefined);
      }
    } else if (info.type === 'iframe') {
      send('Page.enable');
      send('Network.enable');
      send('Page.addScriptToEvaluateOnNewDocument', { source: SWITCH_OFF, runImmediately: true });
      if (this.hintsRead) send('Network.setUserAgentOverride', this.uaParams());
      send('Target.setAutoAttach', autoAttach);
    } else if (info.type === 'worker' || info.type === 'shared_worker' || info.type === 'service_worker') {
      send('Runtime.evaluate', { expression: SWITCH_OFF });
      send('Network.enable');
      if (this.hintsRead) send('Network.setUserAgentOverride', this.uaParams());
      send('Target.setAutoAttach', autoAttach);
    }
    if (waiting) send('Runtime.runIfWaitingForDebugger');
    await Promise.all(sent);
  }

  /** Makes `tab` the page in view: the numbers of the last look are gone. */
  private show(tab: Tab | undefined): void {
    this.current = tab;
    this.looked = false;
    this.skip = 0;
  }

  private detach(sessionId: string): void {
    const s = this.bySession.get(sessionId);
    this.bySession.delete(sessionId);
    if (!s || s.type !== 'page') return;
    const tab = this.tabs.get(s.targetId);
    this.tabs.delete(s.targetId);
    if (tab && this.current === tab) this.showNewest();
  }

  /** The newest tab left becomes the page in view (an empty one when none is left). */
  private showNewest(): void {
    this.show([...this.tabs.values()].sort((a, b) => b.opened - a.opened)[0]);
    if (!this.current && !this.overWhy) void this.driver.send('Target.createTarget', { url: 'about:blank' }).catch(() => undefined);
  }

  /** The main frame of a tab has a new document. */
  private navigated(tab: Tab, frame: { url: string; unreachableUrl?: string }): void {
    tab.doc++;
    tab.world = undefined;
    tab.crashed = false;
    if (tab === this.current) {
      this.looked = false;
      this.skip = 0;
    }
    const url = frame.url;
    tab.url = url;
    tab.errorPage = !!frame.unreachableUrl || url.startsWith('chrome-error:');
    if (tab.errorPage) return; // the browser's own "could not load" page
    if (url === 'about:blank' || this.starting) return;
    const u = parseAddress(url);
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
      // data:, blob:, file:, javascript: and the like as the page itself (S6-B2): not kept.
      this.refusal('scheme', url);
      void this.driver.send('Page.navigate', { url: 'about:blank' }, tab.sessionId).catch(() => undefined);
      return;
    }
    this.pages++;
    this.audit(`errand: opened ${this.where(url)}`);
    if (this.pages > this.limits.pages && !this.overWhy) void this.end(`it opened more than ${this.limits.pages} pages`);
  }

  /** One request the browser wants to make: the guard decides (S6-B2, S6-B6 c). */
  private async paused(p: Record<string, any>): Promise<void> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const d = this.driver;
    const requestId = p.requestId as string;
    const url = String(p.request?.url ?? '');
    const method = String(p.request?.method ?? 'GET');
    const topLevel = p.resourceType === 'Document' && this.tabs.has(String(p.frameId ?? ''));
    const fail = (errorReason: string) => d.send('Fetch.failRequest', { requestId, errorReason }).catch(() => undefined);
    if (this.overWhy) return void (await fail('BlockedByClient'));
    if (this.starting) {
      // Only the app's own empty page, and nothing else, while the browser starts.
      if (url === START_URL && method === 'GET') {
        await d.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }], body: '' }).catch(() => undefined);
      } else await fail('BlockedByClient');
      return;
    }
    const sends = method !== 'GET' && method !== 'HEAD';
    const fromPage = !!this.current && String(p.frameId ?? '') === this.current.targetId;
    const v = await this.guard.request({ url, method, topLevel, fromPage });
    if (!v.ok) {
      // What kind of request it was, in fixed words, so a refusal can be told apart later: the page's own or the browser's.
      const kind = `${/^[A-Z]{3,10}$/.test(method) ? method : 'other method'}, ${/^[A-Za-z]{2,20}$/.test(String(p.resourceType ?? '')) ? String(p.resourceType) : 'unknown kind'}, ${fromPage ? 'from the page in view' : p.frameId ? 'from a frame or worker' : 'from no page'}`;
      this.refusal(v.why, url, topLevel, v.why === 'sending' ? kind : undefined);
      return void (await fail('BlockedByClient'));
    }
    // Milestone 3 (law 7): an address that carries a saved password (or a code he gave) never goes to another site
    // than the one the errand is tied to, as a page, a picture, a script or anything else.
    if (this.secrets.length && this.carries(url)) {
      const u = parseAddress(url);
      // Not tied yet (a code he handed over): the site of the page in view stands in for the tie.
      const here = this.current ? parseAddress(this.current.url ?? '') : undefined;
      const tied = this.guard.tiedTo ?? (here ? baseSite(plainHost(here)) : undefined);
      if (!u || !tied || !onSite(plainHost(u), tied)) {
        this.refusal('secret', url, topLevel);
        return void (await fail('BlockedByClient'));
      }
    }
    // S6-E7: what left the PC, as the guard let it through. After an approved press: every sending and every new page.
    // Otherwise a sending that passed is the one form a press under rule (b) may send: it went without a card.
    const host = parseAddress(url);
    if (this.recording && (sends || topLevel) && host) this.recording.sent.push(plainHost(host));
    else if (sends && !this.guard.sendingOpen && this.oneFor) {
      // Milestone 3: the sign-in press after a saved login is told as "Signed in on ..." once it really left.
      const one = this.oneFor;
      this.oneFor = undefined;
      if (one.login === 'signIn') {
        this.signInUsed = true;
        this.loginPending = undefined;
        if (one.host && !this.signedIn.includes(one.host)) this.signedIn.push(one.host);
      } else {
        if (one.login === 'userStep') {
          this.userStepUsed = true;
          this.loginPending = undefined;
        }
        this.autoSent.push({ words: one.words, host: one.host, ...(one.login ? { why: 'the user name of a saved login' } : {}) });
      }
    }
    const serve = this.opts.testPages;
    if (serve) {
      let page: ReturnType<TestPages>;
      try {
        page = serve(url, method);
      } catch {
        page = undefined;
      }
      if (!page) return void (await fail('NameNotResolved'));
      const body = typeof page.body === 'string' ? Buffer.from(page.body, 'utf8') : Buffer.from(page.body);
      const headers = Object.entries({ 'content-type': page.type ?? 'text/html; charset=utf-8', ...page.headers }).map(([name, value]) => ({ name, value }));
      await d.send('Fetch.fulfillRequest', { requestId, responseCode: page.status ?? 200, responseHeaders: headers, body: body.toString('base64') }).catch(() => undefined);
      return;
    }
    await d.send('Fetch.continueRequest', { requestId }).catch(() => undefined);
  }

  /**
   * A response came from an address in his network (a name that changed its address between the app's look-up and
   * the browser's, S6-B2): the errand ends at once. Public for the test of this path, which a page served by the
   * driver cannot take (a page the app serves has no address).
   */
  reachedRefused(url: string): void {
    if (this.overWhy) return;
    this.audit(`errand: refused response from his own network ${this.where(url)}`);
    void this.end('a page answered from an address on his own network');
  }

  // ------------------------------------------------------------------------------------------
  // Notes, audit, cleaning
  // ------------------------------------------------------------------------------------------

  /** host and path, no query, no fragment: what the audit log keeps of an address. */
  private where(url: string): string {
    const u = parseAddress(url);
    if (!u) return '(not an address)';
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return `${u.protocol}…`;
    return cut(this.hide(`${plainHost(u)}${u.pathname}`), 200);
  }

  /** One audit line: secrets hidden, every text the errand typed masked (S6-B8: never typed text), one line. */
  private audit(line: string): void {
    try {
      this.opts.audit?.(oneLine(this.masked(line)));
    } catch {
      // the log's fault never stops the errand
    }
  }

  /** Secrets hidden and every text the errand typed masked: what an audit line may hold (S6-B8). */
  private masked(text: string): string {
    const typed = [...this.typed].map((t) => t.trim()).filter((t) => t.length >= 3);
    return hideIn(this.hide(text), typed, '[typed text]');
  }

  private refusal(why: Refusal, url: string, topLevel = true, kind?: string): void {
    if (topLevel) this.topRefused = true;
    const where = this.where(url);
    const key = `${why}|${where}`;
    this.audit(`errand: ${REFUSED[why]} (${where})${kind ? ` [${kind}]` : ''}`);
    if (this.noted.has(key)) return;
    this.noted.add(key);
    this.note(topLevel ? `${REFUSED[why]}.` : `A part of the page was ${REFUSED[why]}.`);
  }

  private note(line: string): void {
    if (this.notes.length < 10) this.notes.push(line);
  }

  private hide(text: string): string {
    return hideIn(text, this.secrets);
  }

  private outside(text: string): string {
    return outsideText(text, this.secrets);
  }

  /** Page words for one line of an answer: hidden, cleaned, on one line, then cut. */
  private line(text: string, n: number): string {
    return cut(oneLine(this.outside(text)), n);
  }

  // ------------------------------------------------------------------------------------------
  // Limits and the end (S6-B7, S6-E8)
  // ------------------------------------------------------------------------------------------

  /** Working time so far: time spent waiting for him (pauseClock to resumeClock) is not counted. */
  workedMs(): number {
    const paused = this.pausedMs + (this.pausedAt !== undefined ? this.now() - this.pausedAt : 0);
    return this.now() - this.startedAt - paused;
  }

  /** The errand waits for him (a card, a code): the clock stops. */
  pauseClock(): void {
    if (this.pausedAt === undefined) this.pausedAt = this.now();
  }

  resumeClock(): void {
    if (this.pausedAt === undefined) return;
    this.pausedMs += this.now() - this.pausedAt;
    this.pausedAt = undefined;
  }

  /** What has been used of the limits. */
  usage(): { actions: number; pages: number; bytes: number; workedMs: number } {
    return { actions: this.actions, pages: this.pages, bytes: this.bytes, workedMs: this.workedMs() };
  }

  /** Why the errand is over, or undefined while it runs. */
  get over(): string | undefined {
    return this.overWhy;
  }

  private overResult(): ActResult {
    return { ok: false, over: true, says: `The errand is over: ${this.overWhy}.` };
  }

  private finish(why: string): void {
    if (this.overWhy) return;
    this.overWhy = why;
    this.tokens.clear();
    this.audit(`errand: ended (${why})`);
  }

  /**
   * Ends the errand and closes its browser (its whole process tree), then removes its profile folder. Every later
   * call answers that it is over.
   */
  end(why: string): Promise<void> {
    this.finish(why);
    return (this.ending ??= this.shut());
  }

  private async shut(): Promise<void> {
    await this.letGo(() => (this.closedAccounts = accountEntries(this.profilePath)));
  }

  /**
   * Closes the browser, then gives up the place for the next errand and removes the profile folder. A browser that is not
   * gone in time (the system is still starting it, or still ending its tree) keeps both until it is, and nobody waits.
   */
  private async letGo(before?: () => void): Promise<{ cleared: Promise<void> }> {
    const asked = Date.now();
    const gone = await this.driver.close().catch(() => false);
    before?.();
    const free = (): void => {
      if (active === this) active = undefined;
    };
    if (gone) free();
    // For the log on his PC: how long the browser took to go.
    const took = (): void => this.audit(`errand: its browser ${/still/.test(this.driver.standing) ? 'was given up' : 'was gone'} after ${Date.now() - asked} ms`);
    if (gone) took();
    const cleared = gone ? Promise.resolve() : this.driver.whenGone().then(() => (free(), took()));
    const removed = gone ? await removeSurely(this.profilePath) : (void cleared.then(() => removeSurely(this.profilePath)), false);
    if (!removed) this.audit('errand: its browser or its folder is still in use; cleared later');
    return { cleared };
  }

  /** Closes the browser at the end of the errand. */
  close(): Promise<void> {
    return this.end('closed');
  }

  /** How many browser accounts the profile held when the browser was closed, read just before it was removed (S6-B1: none). */
  get accountsAtClose(): number | undefined {
    return this.closedAccounts;
  }

  // ------------------------------------------------------------------------------------------
  // Page calls
  // ------------------------------------------------------------------------------------------

  private async world(tab: Tab): Promise<number> {
    if (tab.world && tab.world.doc === tab.doc) return tab.world.contextId;
    const r = await this.driver.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: tab.targetId, worldName: 'jigri-errand', grantUniveralAccess: false }, tab.sessionId, PAGE_MS);
    tab.world = { contextId: r.executionContextId, doc: tab.doc };
    return r.executionContextId;
  }

  /** Runs one op of the page agent in the app's own world of the page in view. A page that does not answer in 8 s is "hung". */
  private async inPage<T>(op: string, arg: unknown = {}): Promise<T | InPageError> {
    const tab = this.current;
    if (!tab) return { error: 'nopage' };
    if (tab.crashed) return { error: 'hung' };
    for (let attempt = 0; attempt < 2; attempt++) {
      let contextId: number;
      try {
        contextId = await this.world(tab);
      } catch (e) {
        if (e instanceof BrowserGone) throw e;
        if (e instanceof CdpTimeout) return { error: 'hung' };
        return { error: 'nopage' };
      }
      try {
        const r = await this.driver.send<{ result?: { value?: T }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression: agentCall(op, arg), contextId, returnByValue: true }, tab.sessionId, PAGE_MS);
        if (r.exceptionDetails) return { error: 'failed' };
        return (r.result?.value ?? { error: 'failed' }) as T;
      } catch (e) {
        if (e instanceof BrowserGone) throw e;
        if (e instanceof CdpTimeout) return { error: 'hung' };
        // The document went away under the call: a new world for the new one, and the numbers are gone.
        tab.world = undefined;
        if (op !== 'snapshot' && op !== 'clear' && op !== 'signature' && op !== 'size') return { error: 'stale' };
      }
    }
    return { error: 'failed' };
  }

  private async signature(): Promise<string> {
    const r = await this.inPage<{ sig: string }>('signature');
    return 'sig' in r ? r.sig : `${this.current?.doc}`;
  }

  private async settle(): Promise<void> {
    await sleep(250);
    const t0 = Date.now();
    while (this.current?.loading && Date.now() - t0 < SETTLE_MS && !this.overWhy) await sleep(100);
    await sleep(100);
    const tab = this.current;
    if (this.topRefused && tab?.errorPage) {
      // The browser shows its own error page for a refused address: the page before it comes back instead. Going back
      // sends nothing of the press: it is not recorded as sent.
      this.topRefused = false;
      this.recording = undefined;
      const h = await this.driver.send<{ currentIndex: number; entries: Array<{ id: number }> }>('Page.getNavigationHistory', {}, tab.sessionId).catch(() => undefined);
      const prev = h?.entries[h.currentIndex - 1];
      if (prev) await this.driver.send('Page.navigateToHistoryEntry', { entryId: prev.id }, tab.sessionId).catch(() => undefined);
      else await this.driver.send('Page.navigate', { url: 'about:blank' }, tab.sessionId).catch(() => undefined);
      await sleep(250);
      const t1 = Date.now();
      while (tab.loading && Date.now() - t1 < SETTLE_MS && !this.overWhy) await sleep(100);
    }
  }

  /**
   * After a click that changed nothing yet: a page may open its new tab a moment later (a script after a timer, a
   * slow PC). Waits up to 3 s for a tab opened by the page that was clicked, until the page itself changes; a new
   * tab then becomes the page in view and is waited for until it has loaded once. No fixed short sleep (S6-B3).
   */
  private async newTab(b: { sig: string; doc: number; tab: string | undefined }, opened: number): Promise<void> {
    const popup = () => [...this.tabs.values()].some((t) => t.opened > opened && t.opener === b.tab);
    const t0 = Date.now();
    while (!popup() && !this.overWhy && Date.now() - t0 < POPUP_MS) {
      if (this.current?.targetId !== b.tab || (this.current?.doc ?? 0) !== b.doc || this.current?.loading) return;
      if (Date.now() - t0 > 300 && (await this.signature()) !== b.sig) return;
      await sleep(150);
    }
    if (popup()) await this.settle();
  }

  /**
   * Runs one action of the runner or the app: limits first, the window for sending closed, notes gathered.
   * `count: false` for what is not an action (S6-B7: looking at the page, an approved press).
   */
  private async act<T extends ActResult>(fn: () => Promise<T>, opts: { count?: boolean; keepSending?: boolean } = {}): Promise<T | ActResult> {
    if (this.overWhy) return this.overResult();
    if (this.workedMs() > this.limits.workMs) {
      await this.end(`it worked for more than ${Math.round(this.limits.workMs / 60_000)} minutes`);
      return this.overResult();
    }
    if (opts.count !== false && ++this.actions > this.limits.actions) {
      await this.end(`it took more than ${this.limits.actions} actions`);
      return this.overResult();
    }
    if (!opts.keepSending) {
      this.guard.stopSending();
      this.oneFor = undefined;
    }
    this.notes.length = 0;
    this.noted.clear();
    this.topRefused = false;
    let r: T | ActResult;
    try {
      r = await fn();
    } catch (e) {
      if (e instanceof BrowserGone || this.driver.closed) {
        if (!this.overWhy) await this.end('the browser closed');
        return this.overResult();
      }
      // Fixed words: an error from the browser is never handed on (it could hold what was typed).
      r = { ok: false, says: 'That did not work: the browser did not do it.' };
    }
    const auto = this.autoSent.splice(0);
    const sentWithoutCard = auto.length ? { sentWithoutCard: auto } : {};
    if (this.overWhy) return { ...this.overResult(), ...sentWithoutCard };
    const extra = this.notes.length ? `\n${this.notes.join('\n')}` : '';
    return { ...r, says: this.outside(r.says + extra), ...sentWithoutCard };
  }

  private async before(): Promise<{ sig: string; doc: number; tab: string | undefined }> {
    return { sig: await this.signature(), doc: this.current?.doc ?? 0, tab: this.current?.targetId };
  }

  private async changed(b: { sig: string; doc: number; tab: string | undefined }): Promise<'new page' | 'content' | 'none'> {
    if (this.current?.targetId !== b.tab) return 'new page';
    const same = (await this.signature()) === b.sig;
    if ((this.current?.doc ?? 0) !== b.doc) return same ? 'none' : 'new page';
    return same ? 'none' : 'content';
  }

  private static ITEM_ERRORS: Record<string, string> = {
    unknown: 'There is no such number on the page. Look again.',
    gone: 'That element is gone from the page. Look again.',
    stale: 'The page changed. Look again.',
    nopage: 'There is no page open.',
    hung: 'The page stopped responding; open it again.',
    hidden: 'That element cannot be seen on the page.',
    outside: 'That element could not be scrolled into view.',
    disabled: 'That element is switched off on the page.',
    readonly: 'That field cannot be typed in.',
    notfield: 'That is not a field one can type in.',
    notchoice: 'That is not a list to choose from.',
    custom: 'That list is drawn by the page, not a real list: click it open, then click the option.',
    nooption: 'That list has no such option.',
    failed: 'That did not work on this page.',
  };

  private itemError(r: InPageError): ActResult {
    if (r.error === 'covered') return { ok: false, says: `Something else covers that element (${oneLine(r.by ?? 'unknown')}). Nothing was pressed.` };
    return { ok: false, says: ErrandBrowser.ITEM_ERRORS[r.error] ?? ErrandBrowser.ITEM_ERRORS.failed! };
  }

  private needsLook(): ActResult | undefined {
    if (!this.looked) return { ok: false, says: 'Look at the page first: the numbers come from the last look at this page.' };
    return undefined;
  }

  /** Tied to a site (milestone 3), the page in view must be on it to be looked at, typed in or pressed. */
  private offSite(): ActResult | undefined {
    const site = this.guard.tiedTo;
    const url = this.current?.url;
    if (!site || !url) return undefined;
    const u = parseAddress(url);
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) return undefined;
    if (onSite(plainHost(u), site)) return undefined;
    return { ok: false, says: `The page in view is not on ${site}, the one site this errand is tied to. Open a page of ${site}.` };
  }

  private async mouseClick(x: number, y: number): Promise<void> {
    const tab = this.current!;
    const base = { x, y, button: 'left', clickCount: 1 };
    await this.driver.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, tab.sessionId);
    await this.driver.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base }, tab.sessionId);
    await this.driver.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base }, tab.sessionId);
  }

  private async key(key: string, code: string, keyCode: number, text?: string, extra: Record<string, unknown> = {}): Promise<void> {
    const tab = this.current!;
    await this.driver.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text, unmodifiedText: text } : {}), ...extra }, tab.sessionId);
    await this.driver.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, ...extra }, tab.sessionId);
  }

  /** Filled by the errand: the element was typed in, or it holds a text the errand typed (also after the page drew it again). */
  private byErrand(f: RawField): boolean {
    return f.byErrand || (f.value !== '' && this.typed.has(f.value));
  }

  /** The control as the press rules see it. */
  private desc(raw: RawControl): ControlDesc {
    return {
      words: raw.words,
      submits: raw.submits,
      method: raw.method,
      hidden: raw.hidden,
      ...(raw.link !== undefined ? { link: raw.link } : {}),
      fields: raw.fields.map((f) => ({ kind: fieldKind(f.tag, f.type, f.hints), label: f.label, value: f.value, filled: f.filled, byErrand: this.byErrand(f), visible: f.visible, ...(f.handOver ? { handOver: true } : {}) })),
    };
  }

  /**
   * The words naming a control, for the runner, the card and the audit: what it shows first, with its name for
   * screen readers beside it when the two differ (S6-B6). Hidden, cleaned, on one line, each cut at 60.
   */
  private wordsLine(raw: Pick<RawControl, 'shown' | 'name'>): string {
    const shown = this.line(raw.shown, 60);
    const name = this.line(raw.name, 60);
    if (!shown) return name || 'unnamed';
    return name && name.toLowerCase() !== shown.toLowerCase() ? `${shown} (${name})` : shown;
  }

  private reasonWords(r: FinalReason[]): string {
    return r.map((x) => (x === 'words' ? 'its words commit' : 'it sends a filled form')).join(' and ');
  }

  /**
   * Judges a press (S6-B6) on what it really activates. Refused: the answer for the runner. Allowed: what the press
   * may send is opened (exactly one request: that form to its own address by its own method; a GET form needs none).
   */
  private async judge(raw: RawControl, n: number, what: 'click' | 'enter' | 'focus'): Promise<{ refused?: ActResult; how: string; login?: 'signIn' | 'userStep' }> {
    // Ticking a real box commits nothing by itself; the press that sends the form is judged.
    if (what !== 'enter' && raw.realBox) return { how: '' };
    const desc = this.desc(raw);
    const verdict = finalPress(desc);
    const words = this.wordsLine(raw);
    let how = '';
    let login: 'signIn' | 'userStep' | undefined;
    const site = this.guard.tiedTo;
    if (verdict.final) {
      // Once per errand (S6-V7): once signed in, no form passes as a sign-in or a user-name step again (A4, A11).
      const signIn = !this.signInUsed && !!site && raw.secretForm && desc.submits && signInPress(desc, true);
      const userStep = !signIn && !this.signInUsed && !this.userStepUsed && !!site && raw.userForm && desc.submits && userStepPress(desc, true);
      if (signIn || userStep) {
        // The pass is used up now.
        await this.inPage('unsecret', { n, gen: this.gen });
        if (signIn) this.signInUsed = true;
        else this.userStepUsed = true;
        how = signIn ? ' (sign-in after a saved login)' : ' (the user name of a saved login)';
        login = signIn ? 'signIn' : 'userStep';
      } else {
        const why = this.reasonWords(verdict.reasons);
        this.audit(`errand: refused press ${what === 'enter' ? 'enter' : raw.kind} "${words}" (needs his approval: ${verdict.reasons.join(', ')})`);
        const says =
          what === 'enter'
            ? `Enter was not pressed: it needs his approval (${why}). Ask for it with press_final.`
            : what === 'focus'
              ? `Not typed: the click into that field would press "${words}", which needs his approval (${why}). Ask for it with press_final.`
              : `Not pressed: "${words}" needs his approval (${why}). Ask for it with press_final.`;
        return { refused: { ok: false, final: true, says }, how: '' };
      }
    }
    // B1: a press after use_login on the same page whose words commit nothing (a script button, a form the page's
    // script sends by fetch) may be the sign-in: its one sending to the site goes, and counts as the sign-in once it
    // really left. The pass is used only by a sending that went.
    const pending = this.loginPending;
    if (!login && !verdict.final && what !== 'focus' && pending && site && this.current && pending.targetId === this.current.targetId && pending.doc === this.current.doc && raw.link === undefined && (raw.secretForm || raw.userForm || raw.fields.length === 0)) {
      const unused = pending.kind === 'signIn' ? !this.signInUsed : !this.signInUsed && !this.userStepUsed;
      if (unused) login = pending.kind;
    }
    if (login && site) {
      // One sending of the page itself to the site it is tied to, by any address (the form's or a script's).
      this.guard.allowOneOnSite(site);
      this.oneFor = { words, host: await this.pageHost(), login };
    } else if (desc.submits && raw.method !== 'get') {
      this.guard.allowOne(raw.action, raw.method === 'post' ? 'POST' : raw.method);
      this.oneFor = { words, host: await this.pageHost() };
    }
    return { how, ...(login ? { login } : {}) };
  }

  private async pageHost(): Promise<string> {
    const tab = this.current;
    if (!tab) return '';
    const r = await this.driver.send<{ frameTree: { frame: { url: string } } }>('Page.getFrameTree', {}, tab.sessionId).catch(() => undefined);
    const u = r ? parseAddress(r.frameTree.frame.url) : undefined;
    return u ? plainHost(u) : '';
  }

  // ------------------------------------------------------------------------------------------
  // The runner's actions (S6-B4, S6-B5)
  // ------------------------------------------------------------------------------------------

  /** Opens an address in the page in view. */
  open(address: string): Promise<ActResult> {
    return this.act(async () => {
      const v = await this.guard.address(address, true);
      if (!v.ok) {
        this.audit(`errand: ${REFUSED[v.why]} (${this.where(address)})`);
        return { ok: false, says: `${REFUSED[v.why]}.` };
      }
      const b = await this.before();
      const r = await this.driver.send<{ errorText?: string }>('Page.navigate', { url: address }, this.current!.sessionId);
      await this.settle();
      const changed = await this.changed(b);
      if (r.errorText) return { ok: false, says: 'The page did not load.', changed };
      return { ok: true, says: `Opened ${this.where(address)}.`, changed };
    });
  }

  /**
   * The page in view: address, title, text (6,000 characters at most) and the numbered things to operate, from what
   * is on screen on. Not counted as an action.
   */
  look(): Promise<LookResult> {
    return this.act<LookResult>(
      async () => {
        const off = this.offSite();
        if (off) return off;
        const r = await this.inPage<Snapshot>('snapshot', { max: ITEMS_MAX, skip: this.skip });
        if ('error' in r) return this.itemError(r);
        this.looked = true;
        this.gen = r.gen;
        this.lastTotal = r.skipped + r.items.length + r.more;
        const one = (s: string, n: number) => this.line(s, n);
        const full = this.outside(r.text);
        const text = cut(full, TEXT_MAX);
        const textCut = r.textCut || full.length > TEXT_MAX;
        const items: Item[] = r.items.map((i) => ({
          ...i,
          label: one(i.label, 100),
          ...(i.value !== undefined ? { value: one(i.value, 120) } : {}),
          ...(i.options ? { options: i.options.map((o) => one(o, 60)) } : {}),
          ...(i.to ? { to: one(i.to, 200) } : {}),
        }));
        const address = one(r.url, 500);
        const title = one(r.title, 200);
        const foreign = r.foreign.map((f) => one(f, 200));
        const fromScreen = r.scrolled || r.above > 0 || r.skipped > 0;
        // Page words never make a line of their own: every single value is one line, and each line of the page's
        // text is quoted with "| ".
        const lines = [`Address: ${address}`, `Title: ${title}`, '', 'Text:'];
        if (r.scrolled || r.above > 0) lines.push('(The page is scrolled down: the text and the numbers start at what is on screen. Scroll up to see what is above.)');
        for (const l of text.split('\n')) lines.push(`| ${l}`);
        if (textCut) lines.push('(The text is cut here. Scroll down and look again to read more.)');
        lines.push('', 'Things to operate:');
        if (r.skipped) lines.push(`(${r.skipped} things to operate before these were passed over by scrolling. Scroll up to see them again.)`);
        for (const i of items) {
          const kind = i.kind === 'field' && i.type && i.type !== 'text' ? `field (${i.type})` : i.kind;
          let line = `[${i.n}] ${kind} "${i.label}"`;
          if (i.value !== undefined && i.value !== '') line += `: ${i.kind === 'field' && i.type !== 'password' ? `"${i.value}"` : i.value}`;
          if (i.options) line += ` options: ${i.options.join(' | ')}`;
          if (i.to) line += ` -> ${i.to}`;
          if (i.disabled) line += ' (switched off)';
          lines.push(line);
        }
        if (!items.length) lines.push('(none)');
        if (r.more) lines.push(`… and ${r.more} more; scroll down to see them.`);
        if (foreign.length) lines.push('', `Parts from other sites (named, cannot be operated): ${foreign.join(', ')}`);
        return { ok: true, says: lines.join('\n'), page: { address, title, text, items, foreign, more: r.more, textCut, fromScreen } };
      },
      { count: false },
    ) as Promise<LookResult>;
  }

  /**
   * A screenshot of the page in view (1280 x 900). Refused while a registered secret shows in clear anywhere it can
   * be read, and, after a saved password was typed, while the page holds a part the app cannot read. Not counted as
   * an action.
   */
  see(): Promise<SeeResult> {
    return this.act<SeeResult>(
      async () => {
        const off = this.offSite();
        if (off) return off;
        const why = await this.secretState();
        if (why === 'unreadable') return { ok: false, refused: 'unreadable', says: 'No screenshot: after the sign-in the page holds a part the app cannot check (a frame of another site or a closed part). Use look to read the page.' };
        if (why) return { ok: false, refused: 'secret', says: 'No screenshot: a saved password shows in clear on the page (or a code he gave), or the page could not be checked.' };
        const r = await this.driver.send<{ data: string }>('Page.captureScreenshot', { format: 'png' }, this.current!.sessionId, PAGE_MS);
        return { ok: true, says: 'Screenshot taken.', png: new Uint8Array(Buffer.from(r.data, 'base64')) };
      },
      { count: false },
    ) as Promise<SeeResult>;
  }

  /**
   * True when a registered secret shows on the page in clear: as typed (or in any spelling hideIn knows) in its
   * text, a field that is not a password, what a field shows when empty, a list's options, the words on a picture or
   * a control, the title. After a saved password was typed: also when the page has a closed shadow root or a frame
   * from another site (the app cannot read those). When it cannot tell: true.
   */
  async secretShows(): Promise<boolean> {
    return (await this.secretState()) !== undefined;
  }

  /** Why no screenshot may be taken now: a secret shows ('secret', also when the page cannot be read), a part cannot be checked ('unreadable'). */
  private async secretState(): Promise<'secret' | 'unreadable' | undefined> {
    if (!this.secrets.length) return undefined;
    const r = await this.inPage<{ parts: string[]; foreign: number }>('clear');
    if ('error' in r) return 'secret';
    const all = r.parts.join('\n');
    if (hideIn(all, this.secrets) !== all.replace(INVISIBLE, '')) return 'secret';
    if (this.secretTyped && (r.foreign > 0 || (await this.closedShadow()))) return 'unreadable';
    return undefined;
  }

  /** True when the page in view holds a closed shadow root (read by the browser's own view of the page). */
  private async closedShadow(): Promise<boolean> {
    const tab = this.current;
    if (!tab) return false;
    interface DomNode {
      shadowRootType?: string;
      children?: DomNode[];
      shadowRoots?: DomNode[];
      contentDocument?: DomNode;
    }
    const r = await this.driver.send<{ root: DomNode }>('DOM.getDocument', { depth: -1, pierce: true }, tab.sessionId, PAGE_MS).catch(() => undefined);
    if (!r) return true;
    const stack: DomNode[] = [r.root];
    while (stack.length) {
      const n = stack.pop()!;
      if (n.shadowRootType === 'closed') return true;
      if (n.children) stack.push(...n.children);
      if (n.shadowRoots) stack.push(...n.shadowRoots);
      if (n.contentDocument) stack.push(n.contentDocument);
    }
    return false;
  }

  /** A click on item n, unless it is a final press (S6-B6). */
  click(n: number): Promise<ActResult> {
    return this.act(async () => {
      const need = this.needsLook() ?? this.offSite();
      if (need) return need;
      return this.press(n);
    });
  }

  /**
   * The press itself: where item n is now (the element the number stood for at the last look, nothing else), what a
   * click there activates, the rules on that, then a real click.
   */
  private async press(n: number): Promise<ActResult> {
    const a = await this.inPage<Aim>('aim', { n, gen: this.gen });
    if ('error' in a) return this.itemError(a);
    const raw = a.ctl;
    const j = await this.judge(raw, n, 'click');
    if (j.refused) return j.refused;
    const words = this.wordsLine(raw);
    const b = await this.before();
    const opened = this.tabOrder;
    const signedBefore = this.signedIn.length;
    const autoBefore = this.autoSent.length;
    await this.mouseClick(a.x, a.y);
    if (raw.realBox) await this.inPage('mark', { n, gen: this.gen });
    this.audit(`errand: press ${raw.kind} "${words}"${j.how}`);
    await this.settle();
    await this.newTab(b, opened);
    const changed = await this.changed(b);
    // B1: the runner is told truthfully whether the sign-in really went.
    let login = '';
    if (j.login === 'signIn') login = this.signedIn.length > signedBefore ? ' The sign-in was sent to the site.' : ' No sign-in left the page with this press.';
    else if (j.login === 'userStep') login = this.autoSent.length > autoBefore ? ' The user name was sent to the site.' : ' No user name was sent by this press.';
    return { ok: true, says: `Pressed "${words}".${changed === 'none' ? ' Nothing changed on the page.' : changed === 'new page' ? ' A new page opened.' : ' The page changed.'}${login}`, changed };
  }

  /** Clicks into field n so the keys go there. The click is judged when it lands on something else than the field (S6-B6). */
  private async focusField(n: number, judge = true): Promise<ActResult | undefined> {
    const a = await this.inPage<Aim>('aim', { n, gen: this.gen });
    if ('error' in a) return this.itemError(a);
    if (judge && a.other) {
      const j = await this.judge(a.ctl, n, 'focus');
      if (j.refused) return j.refused;
    }
    await this.mouseClick(a.x, a.y);
    await sleep(50);
    const f = await this.inPage<{ ok: boolean }>('focused', { n, gen: this.gen });
    if ('error' in f || !f.ok) return { ok: false, says: 'Could not put the cursor in that field.' };
    return undefined;
  }

  private async replaceText(text: string): Promise<void> {
    const mac = process.platform === 'darwin';
    await this.key('a', 'KeyA', 65, undefined, { modifiers: mac ? 4 : 2, commands: ['selectAll'] });
    if (text) await this.driver.send('Input.insertText', { text }, this.current!.sessionId);
    else await this.key('Backspace', 'Backspace', 8);
  }

  /** What the field holds after typing, said when it is not what was typed. */
  private async readBack(n: number, text: string): Promise<string> {
    const r = await this.inPage<{ same: boolean; empty: boolean; value: string; password: boolean }>('readback', { n, gen: this.gen, text });
    if ('error' in r || r.same) return 'Typed.';
    if (r.empty) return 'Typed, but the field is empty: the page did not take it.';
    if (r.password) return 'Typed, but the field does not hold it as typed.';
    return `Typed, but the field now holds "${this.line(r.value, 120)}".`;
  }

  /**
   * Types `text` into field n (replacing what is in it); `enter` presses Enter after, unless that is a final press.
   * A date, time, month or week field is set in the page's own format. The field is read back after.
   */
  type(n: number, text: string, opts: { enter?: boolean } = {}): Promise<ActResult> {
    return this.act(async () => {
      const need = this.needsLook() ?? this.offSite();
      if (need) return need;
      if (typeof text !== 'string' || text.length > 2000) return { ok: false, says: 'That text cannot be typed (2,000 characters at most).' };
      const can = await this.inPage<{ password: boolean; type: string }>('canType', { n, gen: this.gen });
      if ('error' in can) return this.itemError(can);
      // Milestone 3 (law 7): a password field is filled only by the app, with a saved login (use_login).
      if (can.password) {
        this.audit('errand: refused typing into a password field (only the app types a saved login)');
        return { ok: false, says: 'Not typed: a password field is filled only by the app. Call use_login on a sign-in page; never type a password yourself.' };
      }
      return this.typeIn(n, text, can.type, opts);
    });
  }

  /**
   * The code he handed over (S6-E6), typed by the app into field n: like `type`, but also into a field of kind
   * password (some sites ask for a one-time code in one). The code is registered as a secret by the errand first.
   */
  typeHandOver(n: number, text: string): Promise<ActResult> {
    return this.act(async () => {
      const need = this.needsLook() ?? this.offSite();
      if (need) return need;
      if (typeof text !== 'string' || text.length > 2000) return { ok: false, says: 'That text cannot be typed.' };
      const can = await this.inPage<{ password: boolean; type: string }>('canType', { n, gen: this.gen });
      if ('error' in can) return this.itemError(can);
      if (PICKED.has(can.type)) return this.typeIn(n, text, can.type);
      // A2: written into the field itself, never through the cursor; marked as handed over (B3).
      const b = await this.before();
      const r = await this.fill(n, text, 'hand');
      if (!r.ok) return r;
      this.typed.add(text);
      await this.settle();
      return { ok: true, says: r.says, changed: await this.changed(b) };
    });
  }

  /**
   * Milestone 3 (A2): writes `text` into field n itself, from the app's own world of the page's main frame (the
   * value's own setter, then the events typing fires), never through the cursor. `as`: a saved user name, a saved
   * password (only into a password field), or what he handed over. Fixed words only.
   */
  private async fill(n: number, text: string, as: 'user' | 'secret' | 'hand', userStep = false): Promise<ActResult> {
    const r = await this.inPage<{ same: boolean }>('fill', { n, gen: this.gen, text, as, userStep });
    if ('error' in r) {
      if (r.error === 'framed') return { ok: false, says: 'Not typed: that field is inside a frame, not on the page itself.' };
      if (r.error === 'notpassword') return { ok: false, says: 'Not typed: a saved password goes only into a password field.' };
      return this.itemError(r);
    }
    return { ok: true, says: r.same ? 'Typed.' : 'Typed, but the field does not hold it as typed.' };
  }

  /** Types `text` into field n (not a password field): the body of `type`, also used by the app for a saved user name. */
  private async typeIn(n: number, text: string, type: string, opts: { enter?: boolean } = {}): Promise<ActResult> {
    const b = await this.before();
    let said: string;
    if (PICKED.has(type)) {
      const r = await this.inPage<{ ok: boolean; value?: string; format?: string }>('setValue', { n, gen: this.gen, text });
      if ('error' in r) return this.itemError(r);
      if (r.format) return { ok: false, says: `Not typed: that field takes ${PICKED_FORMAT[r.format] ?? 'another format'}.` };
      this.typed.add(text);
      said = r.ok ? 'Typed.' : `Typed, but the field did not take it: it holds "${this.line(r.value ?? '', 60)}".`;
    } else {
      const focus = await this.focusField(n);
      if (focus) return focus;
      await this.replaceText(text);
      await this.inPage('mark', { n, gen: this.gen });
      this.typed.add(text);
      said = await this.readBack(n, text);
    }
    if (opts.enter) {
      const pressed = await this.enterIn(n);
      if (!pressed.ok) return { ...pressed, says: `${said} ${pressed.says}` };
      said = said === 'Typed.' ? 'Typed and pressed Enter.' : `${said} Pressed Enter.`;
    }
    await this.settle();
    const changed = await this.changed(b);
    return { ok: true, says: said, changed };
  }

  /** Enter in field n, unless it is a final press. */
  private async enterIn(n: number): Promise<ActResult> {
    const a = await this.inPage<Aim>('aim', { n, gen: this.gen, enter: true });
    if ('error' in a) return this.itemError(a);
    const j = await this.judge(a.ctl, n, 'enter');
    if (j.refused) return j.refused;
    await this.key('Enter', 'Enter', 13, '\r');
    this.audit(`errand: press enter in field "${this.wordsLine(a.ctl)}"${j.how}`);
    return { ok: true, says: 'Pressed Enter.' };
  }

  /** Chooses an option in list n, or ticks ("yes") or unticks ("no") box n. */
  choose(n: number, option: string): Promise<ActResult> {
    return this.act(async () => {
      const need = this.needsLook() ?? this.offSite();
      if (need) return need;
      // Read on the element the number stood for at the last look: the page is never numbered again here.
      const st = await this.inPage<{ kind: string; tag: string; checked: boolean }>('state', { n, gen: this.gen });
      if ('error' in st) return this.itemError(st);
      if (st.kind === 'checkbox' || st.kind === 'radio') {
        const want = /^(yes|tick|ticked|on|check|checked|true|select|1|haan|ha)$/i.test(String(option).trim());
        if (st.checked === want) return { ok: true, says: want ? 'Already ticked.' : 'Already not ticked.', changed: 'none' };
        const r = await this.press(n);
        if (!r.ok) return r;
        const after = await this.inPage<{ checked: boolean }>('state', { n, gen: this.gen });
        if (!('error' in after) && after.checked !== want) return { ok: true, says: `${r.says} It is still ${want ? 'not ticked' : 'ticked'}.`, changed: r.changed };
        return { ok: true, says: want ? 'Ticked.' : 'Unticked.', changed: r.changed };
      }
      const b = await this.before();
      // A native list: its popup is not drawn by a headless browser, so the option is set in the page as a pick would set it.
      const r = await this.inPage<{ chosen: string }>('choose', { n, gen: this.gen, option: String(option ?? '') });
      if ('error' in r) return this.itemError(r);
      await this.settle();
      return { ok: true, says: `Chose "${this.line(r.chosen, 60)}".`, changed: await this.changed(b) };
    });
  }

  /**
   * Scrolls the page in view by most of a screen, with the mouse wheel. A page at its end with more things to
   * operate than one look numbers: the next look numbers the next ones.
   */
  scroll(direction: 'down' | 'up' = 'down'): Promise<ActResult> {
    return this.act(async () => {
      const b = await this.before();
      const s0 = await this.inPage<{ scrollY: number; full: number; height: number }>('size');
      await this.driver.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: VIEW.width / 2, y: VIEW.height / 2, deltaX: 0, deltaY: direction === 'up' ? -700 : 700 }, this.current!.sessionId);
      await sleep(300);
      const s = await this.inPage<{ scrollY: number; full: number; height: number }>('size');
      const moved = !('error' in s0) && !('error' in s) && Math.abs(s.scrollY - s0.scrollY) >= 1;
      let where = '';
      if (moved) this.skip = 0;
      if (!moved && direction === 'down' && this.skip + ITEMS_MAX < this.lastTotal) {
        this.skip += ITEMS_MAX;
        where = ` The page itself is at its end; the next look numbers the next things to operate (from the ${this.skip + 1}th on).`;
      } else if (!moved && direction === 'up' && this.skip > 0) {
        this.skip = Math.max(0, this.skip - ITEMS_MAX);
        where = ' The page itself is at its top; the next look numbers the things to operate before the last ones.';
      } else if (!('error' in s)) {
        where = s.scrollY + s.height >= s.full - 2 ? ' At the end of the page.' : s.scrollY <= 0 ? ' At the top of the page.' : '';
      }
      return { ok: true, says: `Scrolled ${direction}.${where}`, changed: await this.changed(b) };
    });
  }

  /** The page before this one in the tab's history. */
  back(): Promise<ActResult> {
    return this.act(async () => {
      const tab = this.current!;
      const h = await this.driver.send<{ currentIndex: number; entries: Array<{ id: number; url: string }> }>('Page.getNavigationHistory', {}, tab.sessionId);
      const prev = h.entries[h.currentIndex - 1];
      if (!prev) return { ok: false, says: 'There is no page to go back to.' };
      // A page kept by the browser comes back without a request: the guard is asked here as well.
      const v = await this.guard.address(prev.url, true);
      if (!v.ok) {
        this.audit(`errand: ${REFUSED[v.why]} (${this.where(prev.url)})`);
        return { ok: false, says: `${REFUSED[v.why]}.` };
      }
      const b = await this.before();
      await this.driver.send('Page.navigateToHistoryEntry', { entryId: prev.id }, tab.sessionId);
      await this.settle();
      return { ok: true, says: 'Went back.', changed: await this.changed(b) };
    });
  }

  /** Waits up to 10 s for the page (a result loading, a timer). */
  wait(seconds: number): Promise<ActResult> {
    return this.act(async () => {
      const s = Math.max(0, Math.min(WAIT_MAX_S, Number.isFinite(seconds) ? seconds : 0));
      const b = await this.before();
      await sleep(s * 1000);
      await this.settle();
      return { ok: true, says: `Waited ${Math.round(s)} s.`, changed: await this.changed(b) };
    });
  }

  // ------------------------------------------------------------------------------------------
  // For the app (milestones 2 and 3): nothing here is a runner tool.
  // ------------------------------------------------------------------------------------------

  /** What the card lists (S6-E5): the form's filled fields and every list's chosen option, and every field the errand filled elsewhere on the page. */
  private filledList(raw: RawControl): Filled[] {
    const list = [...raw.fields.filter((f) => f.filled || f.tag === 'select'), ...raw.others.filter((f) => this.byErrand(f))];
    return list.map((f) => {
      const kind = fieldKind(f.tag, f.type, f.hints);
      const full = oneLine(this.outside(f.value));
      const cutAt = kind !== 'password' && full.length > 60;
      return { label: this.line(f.label, 80), value: shownValue({ kind, value: full, filled: f.filled }), kind, ...(cutAt ? { length: full.length } : {}) };
    });
  }

  /**
   * Is a click on n (or Enter in field n) a final press, and why: the words on the control, the host, and what the
   * card lists. Every control gets a token for pressApproved (the runner may ask for any press, also one whose
   * sending the backstop stopped). Does not count as an action.
   */
  async askFinal(n: number, opts: { enter?: boolean } = {}): Promise<FinalAsk> {
    if (this.overWhy) return this.overResult();
    if (!this.looked) return { ok: false, says: 'Look at the page first.' };
    const off = this.offSite();
    if (off) return off;
    const a = await this.inPage<Aim>('aim', { n, gen: this.gen, enter: !!opts.enter }).catch((): InPageError => ({ error: 'failed' }));
    if ('error' in a) return { ...this.itemError(a), says: this.outside(this.itemError(a).says) };
    const raw = a.ctl;
    const verdict = raw.realBox && !opts.enter ? { final: false, reasons: [] as FinalReason[] } : finalPress(this.desc(raw));
    const host = await this.pageHost();
    const words = this.wordsLine(raw);
    const action = raw.submits && raw.action ? parseAddress(raw.action) : undefined;
    const to = action && (action.protocol === 'http:' || action.protocol === 'https:') ? plainHost(action) : undefined;
    const token = randomBytes(12).toString('hex');
    this.tokens.set(token, { targetId: this.current!.targetId, doc: this.current!.doc, gen: this.gen, n, enter: !!opts.enter, key: raw.key });
    return {
      ok: true,
      says: this.outside(verdict.final ? `Final: "${words}" on ${host}.` : `Not final: "${words}" may be pressed; his approval lets the page send for 15 seconds after it.`),
      final: verdict.final,
      reasons: verdict.reasons,
      words,
      host,
      ...(to ? { to } : {}),
      hidden: raw.submits ? raw.hidden : 0,
      auditWords: this.masked(words),
      filled: this.filledList(raw),
      token,
    };
  }

  /**
   * The press he approved, made by the app (S6-E5): once per token, and only if the page and the control are still
   * what they were when askFinal gave the token (same tab, same document and numbering, same control, same address
   * and method of its form, same values, hidden ones too). The page may then send for 15 seconds. Not counted as an
   * action.
   */
  async pressApproved(token: string): Promise<PressResult> {
    let clicked = false;
    const rec = { sent: [] as string[] };
    const r = await this.act(
      async () => {
        const t = this.tokens.get(token);
        this.tokens.delete(token);
        if (!t) return { ok: false, says: 'Nothing was pressed: that approval is not known or was used.' };
        const tab = this.current;
        if (!tab || tab.targetId !== t.targetId || tab.doc !== t.doc) return { ok: false, says: 'Nothing was pressed: the page changed since.' };
        const a = await this.inPage<Aim>('aim', { n: t.n, gen: t.gen, enter: t.enter });
        if ('error' in a || a.ctl.key !== t.key) return { ok: false, says: 'Nothing was pressed: the control or the form changed since.' };
        const words = this.wordsLine(a.ctl);
        const b = await this.before();
        const opened = this.tabOrder;
        if (t.enter) {
          const focus = await this.focusField(t.n, false);
          if (focus) return focus;
        }
        // From here what leaves is recorded: the click (or Enter) goes out now (S6-E7).
        this.recording = rec;
        this.guard.allowSending(SENDING_MS);
        clicked = true;
        if (t.enter) await this.key('Enter', 'Enter', 13, '\r');
        else await this.mouseClick(a.x, a.y);
        this.audit(`errand: press ${t.enter ? 'enter' : a.ctl.kind} "${words}" (approved by him)`);
        await this.settle();
        await this.newTab(b, opened);
        if (this.recording === rec) this.recording = undefined;
        const went = [...new Set(rec.sent)];
        return { ok: true, says: `Pressed "${words}" (approved). ${went.length ? `It was sent to ${went.join(', ')}.` : 'Nothing reached the site: no sending left the browser.'}`, changed: await this.changed(b) };
      },
      { count: false, keepSending: true },
    );
    if (this.recording === rec) this.recording = undefined;
    return { ...r, clicked, sentTo: [...new Set(rec.sent)], loaded: clicked && r.ok && !r.over };
  }

  /** Registers a secret: every text the session returns has it replaced by "[hidden]", and `see` is refused while it shows. */
  registerSecret(secret: string): void {
    if (secret && !this.secrets.includes(secret)) this.secrets.push(secret);
    // Longer first, so a secret that holds another is hidden whole.
    this.secrets.sort((a, b) => b.length - a.length);
  }

  /**
   * Types a saved password into field n, which must be a password field (milestone 3). The value is registered as a
   * secret first and never comes back: the answer is "Typed." or a fixed refusal. The form gets one sign-in press.
   */
  typeSecret(n: number, secret: string): Promise<ActResult> {
    this.registerSecret(secret);
    return this.act(async () => {
      const need = this.needsLook() ?? this.offSite();
      if (need) return need;
      return this.secretInto(n, secret);
    });
  }

  /** The body of typeSecret: only into a field of kind password. Fixed words only. */
  private async secretInto(n: number, secret: string): Promise<ActResult> {
    const can = await this.inPage<{ password: boolean }>('canType', { n, gen: this.gen });
    if ('error' in can) return this.itemError(can);
    if (!can.password) {
      this.audit('errand: refused a saved password for a field that is not a password field');
      return { ok: false, says: 'Not typed: a saved password goes only into a password field.' };
    }
    this.secretTyped = true;
    const r = await this.fill(n, secret, 'secret');
    if (!r.ok) {
      this.audit('errand: refused a saved password for that field');
      return r;
    }
    this.audit('errand: typed a saved password into a password field');
    return r;
  }

  /**
   * Milestone 3 (S6-V6): types a saved login into the page in view, for the app (use_login). `site` is the site the
   * login was saved for: the page must be exactly that site (https, the usual port, with or without "www."), checked
   * before the errand is tied, again before the user name and again before the password (A1); without it, the page's
   * own site stands in. The errand is tied to the site first (S6-V7) and the password registered as a secret. Both go
   * into the fields themselves from the app's own world of the main frame, never through the cursor (A2). The
   * answer is fixed words; `typed` is true when anything was typed (or the user name stood there).
   */
  useLogin(user: string, secret: string, site?: string): Promise<ActResult & { typed?: boolean }> {
    return this.act<ActResult & { typed?: boolean }>(async () => {
      const expect = site !== undefined ? siteName(site) : await this.loginSite();
      if (!expect) return { ok: false, says: 'Not typed: the page in view is not an https page of a site a login can be saved for.' };
      const moved = { ok: false, says: `Not typed: the page in view is no longer on ${expect}, the site of the saved login.` };
      const still = async () => (await this.loginSite()) === expect;
      if (!(await still())) return moved;
      if (this.guard.tiedTo && !onSite(expect, this.guard.tiedTo)) return { ok: false, says: `Not typed: this errand is tied to ${this.guard.tiedTo}.` };
      // Tied first: from here what the page shows cannot be carried to another site.
      if (!this.guard.tiedTo) this.tieTo(expect);
      const off = this.offSite();
      if (off) return off;
      if (!(await still())) return moved;
      const snap = await this.inPage<Snapshot>('snapshot', { max: ITEMS_MAX, skip: 0 });
      if ('error' in snap) return this.itemError(snap);
      this.looked = true;
      this.gen = snap.gen;
      this.skip = 0;
      this.lastTotal = snap.skipped + snap.items.length + snap.more;
      const f = await this.inPage<{ pw: number; user: number; userValue: string; notSignIn?: boolean; framed?: boolean }>('loginFields', { gen: this.gen });
      if ('error' in f) return this.itemError(f);
      if (f.notSignIn) return { ok: false, says: 'Not typed: this page asks for a new password (a sign-up or a change of password), not a sign-in.' };
      if (!f.pw && !f.user) return { ok: false, says: "Not typed: there is no sign-in field on this page. Open the site's sign-in page, look, then call use_login again." };
      if (f.framed) return { ok: false, says: 'Not typed: the sign-in fields are inside a frame, not on the page itself. A saved login is typed only into the page itself.' };
      this.registerSecret(secret);
      const tab = this.current!;
      let typedUser = false;
      if (f.user && user) {
        if (f.userValue.trim() !== user.trim()) {
          if (!(await still())) return moved;
          const r = await this.fill(f.user, user, 'user', !f.pw);
          if (!r.ok) return { ok: false, says: 'Not typed: the user name field did not take the saved user name.' };
          this.typed.add(user);
        } else if (!f.pw) await this.inPage('mark', { n: f.user, gen: this.gen, user: true });
        typedUser = true;
      }
      if (f.pw) {
        if (!(await still())) return { ...moved, ...(typedUser ? { typed: true } : {}) };
        const r = await this.secretInto(f.pw, secret);
        if (!r.ok) return { ...r, ...(typedUser ? { typed: true } : {}) };
        this.loginPending = { targetId: tab.targetId, doc: tab.doc, kind: 'signIn' };
        const pass = this.signInUsed ? ' The sign-in press of this errand was used already: a press now needs his approval (press_final).' : ' Look again, then press the sign-in button: that one press needs no approval.';
        return { ok: true, typed: true, says: `Typed the saved ${typedUser ? 'user name and password' : 'password'}${r.says === 'Typed.' ? '' : ', but the field does not hold it as typed'}.${pass}` };
      }
      this.loginPending = { targetId: tab.targetId, doc: tab.doc, kind: 'userStep' };
      const pass = this.signInUsed || this.userStepUsed ? ' The pass for this step was used already: a press now needs his approval (press_final).' : ' Look again and press the button that goes on (that one press needs no approval); when the page asks for the password, call use_login again.';
      return { ok: true, typed: true, says: `Typed the saved user name.${pass}` };
    });
  }

  /** Text with every registered secret hidden (the app's lines after a login: the card, the report, Jigri's line). */
  hideSecrets(text: string): string {
    return this.hide(text);
  }

  /** Hosts where the sign-in press after a saved login was made. */
  get signIns(): readonly string[] {
    return this.signedIn;
  }

  /** The exact site of the page in view for a saved login (S6-V6): https only, its host with "www." dropped. */
  async loginSite(): Promise<string | undefined> {
    const tab = this.current;
    if (!tab || this.overWhy || tab.errorPage) return undefined;
    const r = await this.driver.send<{ frameTree: { frame: { url: string } } }>('Page.getFrameTree', {}, tab.sessionId, PAGE_MS).catch(() => undefined);
    return r ? loginSiteOf(r.frameTree.frame.url) : undefined;
  }

  /** True when the address carries a registered secret in any spelling hideIn knows. */
  private carries(url: string): boolean {
    const plain = url.replace(INVISIBLE, '');
    return hideIn(plain, this.secrets) !== plain;
  }

  /**
   * Ties the errand to one site (milestone 3): from now on a page-level address on another site is refused, every
   * tab whose page is on another site is closed, and a page in view that is not on the site cannot be looked at,
   * typed in or pressed.
   */
  tieTo(site: string): void {
    this.guard.tieTo(site);
    this.audit(`errand: tied to ${this.hide(site)}`);
    const tied = this.guard.tiedTo!;
    let closedCurrent = false;
    for (const tab of [...this.tabs.values()]) {
      const u = tab.url ? parseAddress(tab.url) : undefined;
      if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:') || onSite(plainHost(u), tied)) continue;
      this.tabs.delete(tab.targetId);
      if (tab === this.current) closedCurrent = true;
      this.audit(`errand: closed a tab on another site (${this.where(tab.url!)})`);
      void this.driver.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => undefined);
    }
    if (closedCurrent) this.showNewest();
  }

  get tiedTo(): string | undefined {
    return this.guard.tiedTo;
  }

  /** The host of the page in view, for the app (the card, a saved login's site). */
  currentHost(): Promise<string> {
    return this.pageHost();
  }

  /**
   * The browser's own address of the page in view, for the app's line of fact (S6-E7): secrets hidden, on one
   * line, cut at 500 characters. Empty when there is none or the browser is gone.
   */
  async currentAddress(): Promise<string> {
    const tab = this.current;
    if (!tab || this.overWhy || tab.errorPage) return '';
    const r = await this.driver.send<{ frameTree: { frame: { url: string; unreachableUrl?: string } } }>('Page.getFrameTree', {}, tab.sessionId, PAGE_MS).catch(() => undefined);
    const url = r?.frameTree.frame.url ?? '';
    // Never the browser's own error page (S6-E7): the errand keeps the last real address.
    if (r?.frameTree.frame.unreachableUrl || !/^https?:/i.test(url)) return '';
    return cut(oneLine(this.hide(url)), 500);
  }

  /** How many tabs are open (for tests and the status line). */
  get tabCount(): number {
    return this.tabs.size;
  }

  /** The browser's process id (for tests that check it is gone). */
  get pid(): number | undefined {
    return this.driver.pid;
  }
}
