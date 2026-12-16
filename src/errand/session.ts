import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { clean } from '../agent/directives.js';
import { escapeTags } from '../agent/claude-code-brain.js';
import { NoBrowser, findBrowser } from '../picture.js';
import { BrowserGone, Driver, VIEW, errandArgs, type CdpEvent } from './driver.js';
import { Guard, REFUSED, parseAddress, plainHost, type Refusal, type Resolver } from './guard.js';
import { fieldKind, finalPress, shownValue, signInPress, type ControlDesc, type FieldKind, type FinalReason } from './press.js';
import { ITEMS_MAX, agentCall, type Item, type RawControl, type RawField, type Snapshot } from './view.js';

/**
 * One errand's browser (S6-B1 to S6-B8): the locked browser and everything the runner (milestone 2) and the app
 * (milestones 2 and 3) may do with it. No model is in here, and nothing of the app's.
 *
 * What it returns that came from a page is outside text: cleaned as web results are (directives and the app's own
 * tags taken out), with every registered secret replaced by "[hidden]". No answer and no error holds typed text.
 */

/** Limits per errand (S6-B7). */
export const LIMITS = { actions: 60, pages: 40, workMs: 12 * 60_000, bytes: 25 * 1024 * 1024 } as const;
export type Limits = { [K in keyof typeof LIMITS]: number };

/** The most text `look` gives (S6-B4). */
export const TEXT_MAX = 6000;
/** At most this many tabs; older ones are closed (S6-B3). */
export const TABS_MAX = 3;
/** How long a page may send data after a press that was allowed to (S6-B6 c); the next action closes it sooner. */
export const SENDING_MS = 15_000;
/** The longest `wait`. */
export const WAIT_MAX_S = 10;
/** How long an action waits for the page to finish loading. */
const SETTLE_MS = 10_000;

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
 * app see request by request (WebSocket, WebTransport, WebRTC). Measured with Chromium 158: the request interception
 * does not see a WebSocket handshake; this script also runs in an about:blank frame a page makes, and in a worker
 * that is held until it has run.
 */
export const SWITCH_OFF = `(() => { for (const k of ['WebSocket', 'WebTransport', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCRtpSender', 'RTCRtpReceiver']) { try { delete globalThis[k]; } catch {} try { if (k in globalThis) Object.defineProperty(globalThis, k, { value: undefined, configurable: false, writable: false }); } catch {} } })();`;

/**
 * Test pages, served by the driver itself (no server, no port): the address in, the page out, or undefined for
 * "no such site". Only `ErrandBrowser.start` takes it, from the code that starts the errand; no method of the
 * session and nothing the runner can send reaches it. With it set, nothing goes to the network at all.
 */
export type TestPages = (url: string, method: string) => { status?: number; type?: string; headers?: Record<string, string>; body: string | Uint8Array } | undefined;

export interface ErrandOptions {
  /** The errand's own profile folder (the app passes `errand-profile` under its data folder). */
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
}

export interface LookResult extends ActResult {
  page?: { address: string; title: string; text: string; items: Item[]; foreign: string[]; more: number };
}

export interface SeeResult extends ActResult {
  png?: Uint8Array;
}

/** One filled field as the approval card shows it (S6-E5). */
export interface Filled {
  label: string;
  value: string;
  kind: FieldKind;
}

/** The answer to "is press N final, and why" (milestone 2's press_final). */
export interface FinalAsk {
  ok: boolean;
  says: string;
  final?: boolean;
  reasons?: FinalReason[];
  /** The words on the control, cleaned, at most 60 characters. */
  words?: string;
  host?: string;
  filled?: Filled[];
  /** To press it after his approval, once, if the page and control are still the same. Only when final. */
  token?: string;
}

/** Another errand's browser is still open (one at a time, S6-B1). */
export class ErrandBusy extends Error {
  constructor() {
    super('an errand browser is already open');
  }
}

/** Text from a page, made safe to hand on: secrets hidden first, then cleaned like web results. */
export function outsideText(text: string, secrets: readonly string[] = []): string {
  return escapeTags(clean(hideIn(text, secrets)));
}

/** Every registered secret replaced by "[hidden]", also in its address-encoded spelling. */
export function hideIn(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s) continue;
    for (const form of new Set([s, encodeURIComponent(s), s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')])) out = out.split(form).join('[hidden]');
  }
  return out;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Tab {
  targetId: string;
  sessionId: string;
  loading: boolean;
  /** Counts the main frame's new documents: numbers and tokens hold only within one. */
  doc: number;
  world?: { contextId: number; doc: number };
  opened: number;
  /** The page in view is the browser's own "could not load" page. */
  errorPage?: boolean;
}

let active: ErrandBrowser | undefined;

/** The app's own empty page, served only while the browser starts (to read its client hints). */
const START_URL = 'https://errand-start.invalid/';

/** True while an errand browser is open in this app. */
export function errandOpen(): boolean {
  return active !== undefined;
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
  private readonly notes: string[] = [];
  private readonly noted = new Set<string>();
  private readonly tokens = new Map<string, { targetId: string; doc: number; n: number; enter: boolean; key: string }>();
  private actions = 0;
  private pages = 0;
  private bytes = 0;
  private readonly startedAt: number;
  private pausedMs = 0;
  private pausedAt: number | undefined;
  private overWhy: string | undefined;
  private looked = false;
  /** A page-level address was refused during this action: the page stays where it was. */
  private topRefused = false;

  private constructor(
    private readonly driver: Driver,
    private readonly opts: ErrandOptions,
  ) {
    this.now = opts.now ?? Date.now;
    this.guard = new Guard(opts.resolver, this.now);
    this.limits = { ...LIMITS, ...opts.limits };
    this.startedAt = this.now();
  }

  /** Starts the errand's browser (S6-B1). One at a time: a second start while one is open fails with ErrandBusy. */
  static async start(opts: ErrandOptions): Promise<ErrandBrowser> {
    if (active) throw new ErrandBusy();
    const bin = opts.bin ?? findBrowser();
    if (!bin) throw new NoBrowser();
    mkdirSync(opts.profileDir, { recursive: true });
    const driver = Driver.start(bin, errandArgs(opts.profileDir));
    const b = new ErrandBrowser(driver, opts);
    active = b;
    try {
      await b.setUp();
    } catch (e) {
      active = undefined;
      await driver.close().catch(() => undefined);
      throw e instanceof BrowserGone ? new Error('the browser did not start') : e;
    }
    return b;
  }

  private async setUp(): Promise<void> {
    const d = this.driver;
    d.on((e) => this.onEvent(e));
    void d.exited.then(() => {
      if (!this.overWhy) this.finish('the browser closed');
      if (active === this) active = undefined;
    });
    const version = await d.send<{ userAgent: string }>('Browser.getVersion');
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
        void this.attach(p.sessionId as string, p.targetInfo as { targetId: string; type: string; url: string }, !!p.waitingForDebugger);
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
        this.note(`The page showed a box (${kind}), closed without saying yes: "${String(p.message ?? '').slice(0, 300)}"`);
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
      default:
        return;
    }
  }

  private tabOf(sessionId: string | undefined): Tab | undefined {
    if (!sessionId) return undefined;
    const s = this.bySession.get(sessionId);
    return s ? this.tabs.get(s.targetId) : undefined;
  }

  private async attach(sessionId: string, info: { targetId: string; type: string; url: string }, waiting: boolean): Promise<void> {
    const d = this.driver;
    // Sent in order without waiting for each answer: a held target answers some of them only once it runs, and the
    // browser handles one session's commands in the order they came, so all of them are in place before it runs.
    const sent: Promise<unknown>[] = [];
    const send = (m: string, params: Record<string, unknown> = {}) => sent.push(d.send(m, params, sessionId).catch(() => undefined));
    this.bySession.set(sessionId, { type: info.type, targetId: info.targetId });
    const autoAttach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    if (info.type === 'page') {
      const tab: Tab = { targetId: info.targetId, sessionId, loading: false, doc: 0, opened: ++this.tabOrder };
      this.tabs.set(info.targetId, tab);
      send('Page.enable');
      send('Network.enable');
      send('Page.addScriptToEvaluateOnNewDocument', { source: SWITCH_OFF, runImmediately: true });
      send('Runtime.evaluate', { expression: SWITCH_OFF });
      if (this.hintsRead) send('Network.setUserAgentOverride', this.uaParams());
      send('Page.setInterceptFileChooserDialog', { enabled: true });
      send('Emulation.setDeviceMetricsOverride', { width: VIEW.width, height: VIEW.height, deviceScaleFactor: 1, mobile: false });
      send('Target.setAutoAttach', autoAttach);
      // A new tab becomes the page in view; past three, the oldest is closed.
      this.current = tab;
      this.looked = false;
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

  private detach(sessionId: string): void {
    const s = this.bySession.get(sessionId);
    this.bySession.delete(sessionId);
    if (!s || s.type !== 'page') return;
    const tab = this.tabs.get(s.targetId);
    this.tabs.delete(s.targetId);
    if (tab && this.current === tab) {
      this.current = [...this.tabs.values()].sort((a, b) => b.opened - a.opened)[0];
      this.looked = false;
      if (!this.current && !this.overWhy) void this.driver.send('Target.createTarget', { url: 'about:blank' }).catch(() => undefined);
    }
  }

  /** The main frame of a tab has a new document. */
  private navigated(tab: Tab, frame: { url: string; unreachableUrl?: string }): void {
    tab.doc++;
    tab.world = undefined;
    if (tab === this.current) this.looked = false;
    const url = frame.url;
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
    const v = await this.guard.request({ url, method, topLevel });
    if (!v.ok) {
      this.refusal(v.why, url, topLevel);
      return void (await fail('BlockedByClient'));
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
    return this.hide(`${plainHost(u)}${u.pathname}`).slice(0, 200);
  }

  private audit(line: string): void {
    try {
      this.opts.audit?.(this.hide(line));
    } catch {
      // the log's fault never stops the errand
    }
  }

  private refusal(why: Refusal, url: string, topLevel = true): void {
    if (topLevel) this.topRefused = true;
    const where = this.where(url);
    const key = `${why}|${where}`;
    this.audit(`errand: ${REFUSED[why]} (${where})`);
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

  /** Ends the errand and closes its browser (its whole process tree). Every later call answers that it is over. */
  async end(why: string): Promise<void> {
    this.finish(why);
    try {
      await this.driver.close();
    } finally {
      if (active === this) active = undefined;
    }
  }

  /** Closes the browser at the end of the errand. */
  close(): Promise<void> {
    return this.end('closed');
  }

  // ------------------------------------------------------------------------------------------
  // Page calls
  // ------------------------------------------------------------------------------------------

  private async world(tab: Tab): Promise<number> {
    if (tab.world && tab.world.doc === tab.doc) return tab.world.contextId;
    const r = await this.driver.send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: tab.targetId, worldName: 'jigri-errand', grantUniveralAccess: false }, tab.sessionId);
    tab.world = { contextId: r.executionContextId, doc: tab.doc };
    return r.executionContextId;
  }

  /** Runs one op of the page agent in the app's own world of the page in view. */
  private async inPage<T>(op: string, arg: unknown = {}): Promise<T | { error: string; by?: string }> {
    const tab = this.current;
    if (!tab) return { error: 'nopage' };
    for (let attempt = 0; attempt < 2; attempt++) {
      let contextId: number;
      try {
        contextId = await this.world(tab);
      } catch {
        return { error: 'nopage' };
      }
      try {
        const r = await this.driver.send<{ result?: { value?: T }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression: agentCall(op, arg), contextId, returnByValue: true }, tab.sessionId);
        if (r.exceptionDetails) return { error: 'failed' };
        return (r.result?.value ?? { error: 'failed' }) as T;
      } catch (e) {
        if (e instanceof BrowserGone) throw e;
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
      // The browser shows its own error page for a refused address: the page before it comes back instead.
      this.topRefused = false;
      const h = await this.driver.send<{ currentIndex: number; entries: Array<{ id: number }> }>('Page.getNavigationHistory', {}, tab.sessionId).catch(() => undefined);
      const prev = h?.entries[h.currentIndex - 1];
      if (prev) await this.driver.send('Page.navigateToHistoryEntry', { entryId: prev.id }, tab.sessionId).catch(() => undefined);
      else await this.driver.send('Page.navigate', { url: 'about:blank' }, tab.sessionId).catch(() => undefined);
      await sleep(250);
      const t1 = Date.now();
      while (tab.loading && Date.now() - t1 < SETTLE_MS && !this.overWhy) await sleep(100);
    }
  }

  /** Runs one action of the runner or the app: limits first, the window for sending closed, notes gathered. */
  private async act<T extends ActResult>(fn: () => Promise<T>, keepSending = false): Promise<T | ActResult> {
    if (this.overWhy) return this.overResult();
    if (this.workedMs() > this.limits.workMs) {
      await this.end(`it worked for more than ${Math.round(this.limits.workMs / 60_000)} minutes`);
      return this.overResult();
    }
    if (++this.actions > this.limits.actions) {
      await this.end(`it took more than ${this.limits.actions} actions`);
      return this.overResult();
    }
    if (!keepSending) this.guard.stopSending();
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
    if (this.overWhy) return this.overResult();
    const extra = this.notes.length ? `\n${this.notes.join('\n')}` : '';
    return { ...r, says: this.outside(r.says + extra) };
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
    hidden: 'That element cannot be seen on the page.',
    outside: 'That element could not be scrolled into view.',
    disabled: 'That element is switched off on the page.',
    readonly: 'That field cannot be typed in.',
    notfield: 'That is not a field one can type in.',
    notchoice: 'That is not a list to choose from.',
    nooption: 'That list has no such option.',
    failed: 'That did not work on this page.',
  };

  private itemError(r: { error: string; by?: string }): ActResult {
    if (r.error === 'covered') return { ok: false, says: `Something else covers that element (${r.by ?? 'unknown'}). Nothing was pressed.` };
    return { ok: false, says: ErrandBrowser.ITEM_ERRORS[r.error] ?? ErrandBrowser.ITEM_ERRORS.failed! };
  }

  private needsLook(): ActResult | undefined {
    if (!this.looked) return { ok: false, says: 'Look at the page first: the numbers come from the last look at this page.' };
    return undefined;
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

  /** The control as the press rules see it. */
  private static desc(raw: RawControl): ControlDesc {
    return { words: raw.words, submits: raw.submits, fields: raw.fields.map((f: RawField) => ({ kind: fieldKind(f.tag, f.type, f.hints), label: f.label, value: f.value, filled: f.filled, byErrand: f.byErrand })) };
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

  /** The page in view: address, title, text (6,000 characters at most) and the numbered things to operate. */
  look(): Promise<LookResult> {
    return this.act<LookResult>(async () => {
      const r = await this.inPage<Snapshot>('snapshot', { max: ITEMS_MAX });
      if ('error' in r) return this.itemError(r);
      this.looked = true;
      const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
      const out = (s: string) => this.outside(s);
      const text = clip(out(r.text), TEXT_MAX);
      const items = r.items.map((i) => ({ ...i, label: out(i.label), ...(i.value !== undefined ? { value: out(i.value) } : {}), ...(i.options ? { options: i.options.map(out) } : {}), ...(i.to ? { to: out(i.to) } : {}) }));
      const address = out(r.url);
      const title = out(r.title);
      const lines = [`Address: ${address}`, `Title: ${title}`, '', 'Text:', text, '', 'Things to operate:'];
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
      if (r.more) lines.push(`… and ${r.more} more; scroll or open a part of the site to see them.`);
      if (r.foreign.length) lines.push('', `Parts from other sites (named, cannot be operated): ${r.foreign.map(out).join(', ')}`);
      return { ok: true, says: lines.join('\n'), page: { address, title, text, items, foreign: r.foreign.map(out), more: r.more } };
    }) as Promise<LookResult>;
  }

  /** A screenshot of the page in view (1280 x 900). Refused while a registered secret shows in clear. */
  see(): Promise<SeeResult> {
    return this.act<SeeResult>(async () => {
      if (await this.secretShows()) return { ok: false, says: 'No screenshot: a saved password shows in clear on the page.' };
      const r = await this.driver.send<{ data: string }>('Page.captureScreenshot', { format: 'png' }, this.current!.sessionId);
      return { ok: true, says: 'Screenshot taken.', png: new Uint8Array(Buffer.from(r.data, 'base64')) };
    }) as Promise<SeeResult>;
  }

  /** True when a registered secret shows anywhere on the page in clear (a field that is not a password, or text). */
  async secretShows(): Promise<boolean> {
    if (!this.secrets.length) return false;
    const r = await this.inPage<{ parts: string[] }>('clear');
    if ('error' in r) return true; // cannot tell: treated as showing
    const all = r.parts.join('\n');
    return this.secrets.some((s) => all.includes(s));
  }

  /** A click on item n, unless it is a final press (S6-B6). */
  click(n: number): Promise<ActResult> {
    return this.act(async () => {
      const need = this.needsLook();
      if (need) return need;
      const raw = await this.inPage<RawControl>('control', { n });
      if ('error' in raw) return this.itemError(raw);
      const desc = ErrandBrowser.desc(raw);
      const words = this.wordsLine(raw.words);
      const boxes = raw.kind === 'checkbox' || raw.kind === 'radio';
      // Ticking a box commits nothing by itself; the press that sends the form is judged.
      const verdict = boxes ? { final: false, reasons: [] as FinalReason[], matched: [] } : finalPress(desc);
      let how = '';
      if (verdict.final) {
        if (raw.secretForm && desc.submits && signInPress(desc, true)) {
          await this.inPage('unsecret', { n });
          how = ' (sign-in after a saved login)';
        } else {
          this.audit(`errand: refused press ${raw.kind} "${words}" (needs his approval: ${verdict.reasons.join(', ')})`);
          return { ok: false, final: true, says: `Not pressed: "${words}" needs his approval (${this.reasonWords(verdict.reasons)}). Ask for it with press_final.` };
        }
      }
      const at = await this.inPage<{ x: number; y: number }>('locate', { n });
      if ('error' in at) return this.itemError(at);
      if (desc.submits || how) this.guard.allowSending(SENDING_MS);
      const b = await this.before();
      await this.mouseClick(at.x, at.y);
      if (boxes) await this.inPage('mark', { n });
      this.audit(`errand: press ${raw.kind} "${words}"${how}`);
      await this.settle();
      const changed = await this.changed(b);
      return { ok: true, says: `Pressed "${words}".${changed === 'none' ? ' Nothing changed on the page.' : changed === 'new page' ? ' A new page opened.' : ' The page changed.'}`, changed };
    });
  }

  private wordsLine(words: string[]): string {
    const w = this.outside(words[0] ?? '').replace(/\s+/g, ' ');
    return w.length > 60 ? `${w.slice(0, 60)}…` : w || 'unnamed';
  }

  private reasonWords(r: FinalReason[]): string {
    return r.map((x) => (x === 'words' ? 'its words commit' : 'it sends a filled form')).join(' and ');
  }

  /** Clicks into field n so the keys go there. */
  private async focusField(n: number): Promise<ActResult | undefined> {
    const at = await this.inPage<{ x: number; y: number }>('locate', { n });
    if ('error' in at) return this.itemError(at);
    await this.mouseClick(at.x, at.y);
    await sleep(50);
    const f = await this.inPage<{ ok: boolean }>('focused', { n });
    if ('error' in f || !f.ok) return { ok: false, says: 'Could not put the cursor in that field.' };
    return undefined;
  }

  private async replaceText(text: string): Promise<void> {
    const mac = process.platform === 'darwin';
    await this.key('a', 'KeyA', 65, undefined, { modifiers: mac ? 4 : 2, commands: ['selectAll'] });
    if (text) await this.driver.send('Input.insertText', { text }, this.current!.sessionId);
    else await this.key('Backspace', 'Backspace', 8);
  }

  /** Types `text` into field n (replacing what is in it); `enter` presses Enter after, unless that is a final press. */
  type(n: number, text: string, opts: { enter?: boolean } = {}): Promise<ActResult> {
    return this.act(async () => {
      const need = this.needsLook();
      if (need) return need;
      if (typeof text !== 'string' || text.length > 2000) return { ok: false, says: 'That text cannot be typed (2,000 characters at most).' };
      const can = await this.inPage<{ password: boolean }>('canType', { n });
      if ('error' in can) return this.itemError(can);
      const b = await this.before();
      const focus = await this.focusField(n);
      if (focus) return focus;
      await this.replaceText(text);
      await this.inPage('mark', { n });
      let said = 'Typed.';
      if (opts.enter) {
        const pressed = await this.enterIn(n);
        if (!pressed.ok) return { ...pressed, says: `Typed. ${pressed.says}` };
        said = 'Typed and pressed Enter.';
      }
      await this.settle();
      const changed = await this.changed(b);
      return { ok: true, says: said, changed };
    });
  }

  /** Enter in field n, unless it is a final press. */
  private async enterIn(n: number): Promise<ActResult> {
    const raw = await this.inPage<RawControl>('control', { n, enter: true });
    if ('error' in raw) return this.itemError(raw);
    const desc = ErrandBrowser.desc(raw);
    const verdict = finalPress(desc);
    let how = '';
    if (verdict.final) {
      if (raw.secretForm && desc.submits && signInPress(desc, true)) {
        await this.inPage('unsecret', { n });
        how = ' (sign-in after a saved login)';
      } else {
        this.audit(`errand: refused press enter "${this.wordsLine(raw.words)}" (needs his approval: ${verdict.reasons.join(', ')})`);
        return { ok: false, final: true, says: `Enter was not pressed: it needs his approval (${this.reasonWords(verdict.reasons)}). Ask for it with press_final.` };
      }
    }
    if (desc.submits || how) this.guard.allowSending(SENDING_MS);
    await this.key('Enter', 'Enter', 13, '\r');
    this.audit(`errand: press enter in field "${this.wordsLine(raw.words)}"${how}`);
    return { ok: true, says: 'Pressed Enter.' };
  }

  /** Chooses an option in list n, or ticks ("yes") or unticks ("no") box n. */
  choose(n: number, option: string): Promise<ActResult> {
    return this.act(async () => {
      const need = this.needsLook();
      if (need) return need;
      const raw = await this.inPage<RawControl>('control', { n });
      if ('error' in raw) return this.itemError(raw);
      const b = await this.before();
      if (raw.kind === 'checkbox' || raw.kind === 'radio') {
        const want = /^(yes|tick|ticked|on|check|checked|true|select|1|haan|ha)$/i.test(String(option).trim());
        const snap = await this.inPage<Snapshot>('snapshot', { max: ITEMS_MAX });
        const now = 'error' in snap ? undefined : snap.items.find((i) => i.n === n)?.value === 'ticked';
        if (now === want) return { ok: true, says: want ? 'Already ticked.' : 'Already not ticked.', changed: 'none' };
        const at = await this.inPage<{ x: number; y: number }>('locate', { n });
        if ('error' in at) return this.itemError(at);
        await this.mouseClick(at.x, at.y);
        await this.inPage('mark', { n });
        await this.settle();
        return { ok: true, says: want ? 'Ticked.' : 'Unticked.', changed: await this.changed(b) };
      }
      // A native list: its popup is not drawn by a headless browser, so the option is set in the page as a pick would set it.
      const r = await this.inPage<{ chosen: string }>('choose', { n, option: String(option ?? '') });
      if ('error' in r) return this.itemError(r);
      await this.settle();
      return { ok: true, says: `Chose "${r.chosen}".`, changed: await this.changed(b) };
    });
  }

  /** Scrolls the page in view by most of a screen, with the mouse wheel. */
  scroll(direction: 'down' | 'up' = 'down'): Promise<ActResult> {
    return this.act(async () => {
      const b = await this.before();
      await this.driver.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: VIEW.width / 2, y: VIEW.height / 2, deltaX: 0, deltaY: direction === 'up' ? -700 : 700 }, this.current!.sessionId);
      await sleep(300);
      const s = await this.inPage<{ scrollY: number; full: number; height: number }>('size');
      const where = 'error' in s ? '' : s.scrollY + s.height >= s.full - 2 ? ' At the end of the page.' : s.scrollY <= 0 ? ' At the top of the page.' : '';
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

  /**
   * Is a click on n (or Enter in field n) a final press, and why: the words on the control, the host, and the
   * filled fields of its form (label, value as the card shows it, kind). A final one gets a token for pressApproved.
   * Does not count as an action.
   */
  async askFinal(n: number, opts: { enter?: boolean } = {}): Promise<FinalAsk> {
    if (this.overWhy) return this.overResult();
    if (!this.looked) return { ok: false, says: 'Look at the page first.' };
    const raw = await this.inPage<RawControl>('control', { n, enter: !!opts.enter }).catch(() => ({ error: 'failed' }));
    if ('error' in raw) return { ...this.itemError(raw), says: this.outside(this.itemError(raw).says) };
    const desc = ErrandBrowser.desc(raw);
    const verdict = finalPress(desc);
    const filled: Filled[] = desc.fields.filter((f) => f.filled).map((f) => ({ label: this.outside(f.label), value: this.outside(shownValue(f)), kind: f.kind }));
    const host = await this.pageHost();
    const words = this.wordsLine(raw.words);
    const ask: FinalAsk = { ok: true, says: verdict.final ? `Final: "${words}" on ${host}.` : `Not final: "${words}" may be pressed.`, final: verdict.final, reasons: verdict.reasons, words, host, filled };
    if (verdict.final) {
      const token = randomBytes(12).toString('hex');
      this.tokens.set(token, { targetId: this.current!.targetId, doc: this.current!.doc, n, enter: !!opts.enter, key: raw.key });
      ask.token = token;
    }
    return ask;
  }

  /**
   * The press he approved, made by the app (S6-E5): once per token, and only if the page and the control are still
   * what they were when askFinal gave the token (same tab, same document, same words, same filled fields).
   */
  pressApproved(token: string): Promise<ActResult> {
    return this.act(async () => {
      const t = this.tokens.get(token);
      this.tokens.delete(token);
      if (!t) return { ok: false, says: 'Nothing was pressed: that approval is not known or was used.' };
      const tab = this.current;
      if (!tab || tab.targetId !== t.targetId || tab.doc !== t.doc) return { ok: false, says: 'Nothing was pressed: the page changed since.' };
      const raw = await this.inPage<RawControl>('control', { n: t.n, enter: t.enter });
      if ('error' in raw || raw.key !== t.key) return { ok: false, says: 'Nothing was pressed: the control or the form changed since.' };
      const words = this.wordsLine(raw.words);
      const b = await this.before();
      if (t.enter) {
        const focus = await this.focusField(t.n);
        if (focus) return focus;
        this.guard.allowSending(SENDING_MS);
        await this.key('Enter', 'Enter', 13, '\r');
      } else {
        const at = await this.inPage<{ x: number; y: number }>('locate', { n: t.n });
        if ('error' in at) return this.itemError(at);
        this.guard.allowSending(SENDING_MS);
        await this.mouseClick(at.x, at.y);
      }
      this.audit(`errand: press ${t.enter ? 'enter' : raw.kind} "${words}" (approved by him)`);
      await this.settle();
      return { ok: true, says: `Pressed "${words}" (approved).`, changed: await this.changed(b) };
    }, true);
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
      const need = this.needsLook();
      if (need) return need;
      const can = await this.inPage<{ password: boolean }>('canType', { n });
      if ('error' in can) return this.itemError(can);
      if (!can.password) {
        this.audit('errand: refused a saved password for a field that is not a password field');
        return { ok: false, says: 'Not typed: a saved password goes only into a password field.' };
      }
      const focus = await this.focusField(n);
      if (focus) return focus;
      await this.replaceText(secret);
      await this.inPage('mark', { n, secret: true });
      this.audit('errand: typed a saved password into a password field');
      return { ok: true, says: 'Typed.' };
    });
  }

  /** Ties the errand to one site (milestone 3): from now on a page-level address on another site is refused. */
  tieTo(site: string): void {
    this.guard.tieTo(site);
    this.audit(`errand: tied to ${this.hide(site)}`);
  }

  get tiedTo(): string | undefined {
    return this.guard.tiedTo;
  }

  /** The host of the page in view, for the app (the card, a saved login's site). */
  currentHost(): Promise<string> {
    return this.pageHost();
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
