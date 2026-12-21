import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { removeDirLater } from './temp-sweep.js';

/**
 * One browser kept running for pictures (18 Dec 2026, page v10 line G5: an infographic within 45 s).
 *
 * Until now every drawing started a browser of its own, and one picture needs three or more drawings
 * (as asked, on a tall sheet to find where the page ends, then at that height). On the owner's PC a
 * start takes 3 to 26 s, and on 18 Dec one picture spent 100 s and more in drawing alone. A browser that
 * is already running takes a picture in well under a second.
 *
 * The browser is spoken to through a pipe of its own (no port is opened, law S-3) and is started with the
 * same switches as before: no network, no proxy, no extensions. Each picture gets a fresh private
 * context that is thrown away afterwards, so nothing of one page is there for the next. The page is the
 * same wrapped page as before (src/picture.ts wrapHtml): the model's markup sits in a sandboxed frame
 * with no scripts. If anything here fails, the caller draws the old way; a picture is never lost to it.
 */

/** A browser that has not been asked for a picture for this long is closed. The next picture starts it again. */
const IDLE_MS = 15 * 60_000;
/** One command to the browser is given up on after this long. */
const CALL_MS = 20_000;

interface Pending {
  done: (v: Record<string, unknown>) => void;
  fail: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** The switches of a kept browser: those of a single drawing without the ones that name one page and one picture. */
export function warmArgs(profileDir: string): string[] {
  return [
    '--headless=new',
    '--remote-debugging-pipe',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--no-proxy-server',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-features=IsolateSandboxedIframes',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ];
}

export class WarmBrowser {
  private child: ChildProcess | undefined;
  private dir: string | undefined;
  private starting: Promise<void> | undefined;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private waiters = new Map<string, () => void>();
  private idle: NodeJS.Timeout | undefined;
  private buf = '';
  /** Set when the browser could not be driven this way on this PC: no further try is made until the next start of the agent. */
  broken = false;

  constructor(private bin: string) {}

  /** Starts the browser ahead of the first picture. Never throws. */
  warmUp(): void {
    void this.ready().catch(() => undefined);
  }

  private ready(): Promise<void> {
    if (this.broken) return Promise.reject(new Error('the kept browser does not work here'));
    if (this.child && this.child.exitCode === null && !this.starting) return Promise.resolve();
    return (this.starting ??= this.start().finally(() => (this.starting = undefined)));
  }

  private async start(): Promise<void> {
    this.dir = mkdtempSync(join(tmpdir(), 'agent-picture-'));
    const child = spawn(this.bin, warmArgs(join(this.dir, 'profile')), { shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    this.child = child;
    const gone = (): void => {
      if (this.child !== child) return;
      this.child = undefined;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.fail(new Error('the browser ended'));
      }
      this.pending.clear();
      if (this.dir) removeDirLater(this.dir);
      this.dir = undefined;
    };
    child.on('error', gone);
    child.on('exit', gone);
    const out = child.stdio[4] as Readable;
    (child.stdio[3] as Writable).on('error', () => undefined);
    out.on('error', () => undefined);
    out.setEncoding('utf8');
    out.on('data', (d: string) => {
      this.buf += d;
      for (let at = this.buf.indexOf('\0'); at >= 0; at = this.buf.indexOf('\0')) {
        const raw = this.buf.slice(0, at);
        this.buf = this.buf.slice(at + 1);
        this.got(raw);
      }
    });
    try {
      await this.call('Browser.getVersion', {});
    } catch (e) {
      this.broken = true;
      this.close();
      throw e;
    }
  }

  private got(raw: string): void {
    let m: { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; sessionId?: string };
    try {
      m = JSON.parse(raw) as typeof m;
    } catch {
      return;
    }
    if (typeof m.id === 'number') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.fail(new Error(`browser: ${m.error.message ?? 'refused'}`));
      else p.done(m.result ?? {});
      return;
    }
    if (m.method && m.sessionId) {
      const key = `${m.sessionId} ${m.method}`;
      const w = this.waiters.get(key);
      if (w) {
        this.waiters.delete(key);
        w();
      }
    }
  }

  private call(method: string, params: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>> {
    const child = this.child;
    if (!child || child.exitCode !== null) return Promise.reject(new Error('the browser is not running'));
    const id = ++this.seq;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new Error(`browser: no answer to ${method}`));
        // A browser that stopped answering is ended, so the next drawing does not wait on it again; a new one is started when needed.
        if (this.child === child) this.close();
      }, CALL_MS);
      timer.unref();
      this.pending.set(id, { done, fail, timer });
      (child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  private event(sessionId: string, method: string, ms: number): Promise<void> {
    return new Promise((done) => {
      const key = `${sessionId} ${method}`;
      const t = setTimeout(() => {
        this.waiters.delete(key);
        done(); // the picture is still taken: the caller's own checks see a page that was not drawn
      }, ms);
      t.unref();
      this.waiters.set(key, () => {
        clearTimeout(t);
        done();
      });
    });
  }

  /**
   * One picture of the page at this address (a file the app wrote), at twice the given size in pixels, as the
   * single drawings make it. Throws when the kept browser cannot do it; the caller then draws the old way.
   */
  async shot(url: string, size: { width: number; height: number }, signal?: AbortSignal): Promise<Uint8Array> {
    if (signal?.aborted) throw new Error('stopped');
    await this.ready();
    clearTimeout(this.idle);
    let context: string | undefined;
    try {
      context = (await this.call('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId as string;
      const { targetId } = (await this.call('Target.createTarget', { url: 'about:blank', browserContextId: context, width: size.width, height: size.height })) as { targetId: string };
      const { sessionId } = (await this.call('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      await this.call('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 2, mobile: false }, sessionId);
      await this.call('Page.enable', {}, sessionId);
      const loaded = this.event(sessionId, 'Page.loadEventFired', 8000);
      await this.call('Page.navigate', { url }, sessionId);
      await loaded;
      if (signal?.aborted) throw new Error('stopped');
      // Two frames after load, so the frame inside the page has been laid out and drawn before the picture is taken.
      await this.call('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 4, height: 4, scale: 1 } }, sessionId);
      const { data } = (await this.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 } }, sessionId)) as { data: string };
      const png = Buffer.from(data, 'base64');
      if (png.length < 100) throw new Error('the browser made an empty picture');
      return new Uint8Array(png);
    } finally {
      if (context) void this.call('Target.disposeBrowserContext', { browserContextId: context }).catch(() => undefined);
      clearTimeout(this.idle);
      this.idle = setTimeout(() => this.close(), IDLE_MS);
      this.idle.unref();
    }
  }

  close(): void {
    clearTimeout(this.idle);
    const child = this.child;
    if (!child) return;
    if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
    else child.kill();
  }
}
