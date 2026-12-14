import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Hands: turns a small web page the model wrote into a PNG, with the browser the PC already
 * has (Edge on Windows, Chrome or Chromium elsewhere). Nothing new is installed.
 *
 * The page is drawn with the network switched off: it cannot fetch anything and it cannot
 * send anything anywhere. What comes out is a picture that goes to the owner only.
 */

export const PICTURE_MAX = { width: 2000, height: 4000 } as const;
export const PICTURE_DEFAULT = { width: 1080, height: 1350 } as const;
const HTML_MAX = 400_000;
const RENDER_MS = 45_000;

export class NoBrowser extends Error {
  constructor() {
    super('no browser found to draw the picture');
  }
}

/** The browser to draw with: AGENT_BROWSER when set, otherwise the first one found in the usual places. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): string | undefined {
  const named = env.AGENT_BROWSER?.trim();
  if (named) return exists(named) ? named : undefined;
  const pf = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((p): p is string => !!p);
  const candidates = [
    ...pf.map((p) => join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...pf.map((p) => join(p, 'Google', 'Chrome', 'Application', 'chrome.exe')),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    ...playwrightChromium(exists),
  ];
  return candidates.find(exists);
}

/** A Chromium that Playwright downloaded, when there is one (the build and test machines). */
function playwrightChromium(exists: (p: string) => boolean): string[] {
  const root = '/opt/pw-browsers';
  if (!exists(root)) return [];
  try {
    return readdirSync(root)
      .filter((d) => /^chromium-\d+$/.test(d))
      .map((d) => join(root, d, 'chrome-linux', 'chrome'));
  } catch {
    return [];
  }
}

export function clampSize(width?: unknown, height?: unknown): { width: number; height: number } {
  const n = (v: unknown, d: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(200, Math.round(v))) : d);
  return { width: n(width, PICTURE_DEFAULT.width, PICTURE_MAX.width), height: n(height, PICTURE_DEFAULT.height, PICTURE_MAX.height) };
}

/** The arguments the browser is started with. No shell is used, so nothing in the page can become a command. */
export function browserArgs(htmlPath: string, pngPath: string, profileDir: string, size: { width: number; height: number }): string[] {
  return [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    // No name resolves and no proxy is used: the page cannot reach the network at all.
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--no-proxy-server',
    // Scripts are off by the page's sandbox and its policy (the browser's own script switch also stops the screenshot). WebRTC may not open a socket of its own.
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--user-data-dir=${profileDir}`,
    `--window-size=${size.width},${size.height}`,
    '--force-device-scale-factor=2',
    '--virtual-time-budget=3000',
    `--screenshot=${pngPath}`,
    pathToFileURL(htmlPath).href,
  ];
}

/**
 * The page the browser opens. It is fixed and written by the app; the model's page sits inside
 * it as the content of a sandboxed frame, as escaped text. The model's markup is never patched
 * or searched, so nothing in it can move or swallow the policy. The sandbox allows nothing:
 * no scripts, no navigation (a refresh to a file on the PC included), no forms, no plugins.
 */
export function wrapHtml(html: string, size: { width: number; height: number }): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
  // A fragment gets a plain page around it. A whole page is used as it is.
  const inner = /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}</style></head><body>${html}</body></html>`;
  const escaped = inner.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const box = `width:${size.width}px;height:${size.height}px`;
  return `<!doctype html><html><head><meta charset="utf-8">${policy}<style>html,body{margin:0;padding:0;${box};overflow:hidden}iframe{display:block;border:0;${box}}</style></head><body><iframe sandbox srcdoc="${escaped}"></iframe></body></html>`;
}

export type Renderer = (html: string, width?: number, height?: number, signal?: AbortSignal) => Promise<Uint8Array>;

/** Draws the page and returns the PNG bytes. Everything it wrote to disk is removed again. */
export function browserRenderer(bin: string | undefined = findBrowser()): Renderer {
  return async (html, width, height, signal) => {
    if (!bin) throw new NoBrowser();
    if (html.length > HTML_MAX) throw new Error('the page is too long to draw');
    const size = clampSize(width, height);
    const dir = mkdtempSync(join(tmpdir(), 'agent-picture-'));
    try {
      const htmlPath = join(dir, 'page.html');
      const pngPath = join(dir, 'page.png');
      writeFileSync(htmlPath, wrapHtml(html, size));
      await new Promise<void>((done, fail) => {
        const child = spawn(bin, browserArgs(htmlPath, pngPath, join(dir, 'profile'), size), { shell: false, windowsHide: true, stdio: 'ignore' });
        // On Windows the launcher's children hold the profile folder; the whole tree is ended.
        const stop = () => {
          if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
          else child.kill();
        };
        const timer = setTimeout(() => (stop(), fail(new Error('drawing the picture took too long'))), RENDER_MS);
        signal?.addEventListener('abort', () => (stop(), fail(new Error('stopped'))), { once: true });
        child.on('error', () => (clearTimeout(timer), fail(new Error('the browser did not start'))));
        child.on('exit', () => (clearTimeout(timer), done()));
      });
      if (!existsSync(pngPath)) throw new Error('the browser made no picture');
      const png = readFileSync(pngPath);
      if (png.length < 100) throw new Error('the browser made an empty picture');
      return new Uint8Array(png);
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // a locked profile file on Windows: the temp folder is cleaned by the system later
      }
    }
  };
}
