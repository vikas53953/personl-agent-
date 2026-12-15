import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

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
      .flatMap((d) => [join(root, d, 'chrome-linux', 'chrome'), join(root, d, 'chrome-linux64', 'chrome')]);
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
 * How the page's motion is drawn. A picture is one moment, and the browser takes it at the very
 * first frame, when a page that fades or slides in still shows nothing (a blank white picture).
 * - 'end': every animation and transition is shown as it is when it has finished.
 * - 'off': no animation at all, the page as its plain styles say. The second try for a page
 *   that came out empty or thin at 'end' (an endless pulse that ends where it is invisible).
 * The rules use a selector that weighs as much as three ids, so the page's own rules do not win.
 */
export type Motion = 'end' | 'off';
const ALL = ':is(#a#a#a,*),:is(#a#a#a,*)::before,:is(#a#a#a,*)::after';
const MOTION: Record<Motion, string> = {
  end: `${ALL}{animation-delay:0s!important;animation-duration:0s!important;animation-fill-mode:forwards!important;animation-play-state:running!important;transition-delay:0s!important;transition-duration:0s!important}`,
  off: `${ALL}{animation:none!important;transition:none!important}`,
};

/**
 * The page the browser opens. It is fixed and written by the app; the model's page sits inside
 * it as the content of a sandboxed frame, as escaped text. The model's markup is never patched
 * or searched, so nothing in it can move or swallow the policy. The sandbox allows nothing:
 * no scripts, no navigation (a refresh to a file on the PC included), no forms, no plugins.
 * The app's motion style is put in front of the model's page, never inside it.
 */
export function wrapHtml(html: string, size: { width: number; height: number }, motion: Motion = 'end'): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
  // A fragment gets a plain page around it. A whole page is used as it is.
  const page = /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}</style></head><body>${html}</body></html>`;
  // The doctype first keeps the page in standards mode; the page's own doctype and <html>/<head> tags after it are taken as before.
  const inner = `<!doctype html><style>${MOTION[motion]}</style>${page}`;
  const escaped = inner.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const box = `width:${size.width}px;height:${size.height}px`;
  return `<!doctype html><html><head><meta charset="utf-8">${policy}<style>html,body{margin:0;padding:0;${box};overflow:hidden}iframe{display:block;border:0;${box}}</style></head><body><iframe sandbox srcdoc="${escaped}"></iframe></body></html>`;
}

export type Renderer = (html: string, width?: number, height?: number, signal?: AbortSignal) => Promise<Uint8Array>;

/** The picture came out as one flat colour: nothing of the page shows. It is never sent. */
export class BlankPicture extends Error {
  constructor() {
    super('the picture came out empty: one flat colour, nothing of the page shows');
  }
}

/** Below this share of marked pixels a picture is blank. One short line of small text is above it. */
export const BLANK_INK = 0.0001;
/** Below this the page is drawn a second time with its motion off, and the fuller picture is kept. */
const THIN_INK = 0.003;

/**
 * How much of the picture is not plain background: the share of pixels that stand out from the
 * pixel left of them or above them. A flat colour or a smooth gradient gives 0; one short line of
 * small text gives about 0.0005, a full infographic about 0.015. Every second row and column is
 * looked at. Undefined when the PNG is of a kind this does not read (then it is not judged).
 */
export function inkShare(png: Uint8Array): number | undefined {
  try {
    let marked = 0;
    let seen = 0;
    const ok = scanPng(png, (y, row, up, channels) => {
      if (y % 2 === 0 || !up) return;
      for (let o = 2 * channels; o < row.length; o += 2 * channels) {
        const l = o - channels;
        const dl = Math.abs(row[o]! - row[l]!) + Math.abs(row[o + 1]! - row[l + 1]!) + Math.abs(row[o + 2]! - row[l + 2]!);
        const du = Math.abs(row[o]! - up[o]!) + Math.abs(row[o + 1]! - up[o + 1]!) + Math.abs(row[o + 2]! - up[o + 2]!);
        if (dl > 48 || du > 48) marked++;
        seen++;
      }
    });
    return ok && seen ? marked / seen : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A small PNG reader for what the browser writes: 8 bits, colour with or without alpha, not
 * interlaced. Each row is rebuilt from the one above it and handed on; only two rows are kept.
 * False when the PNG is of another kind.
 */
function scanPng(png: Uint8Array, onRow: (y: number, row: Uint8Array, up: Uint8Array | undefined, channels: number) => void): boolean {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return false;
  let p = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const data: Buffer[] = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const body = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 6 ? 4 : body[9] === 2 ? 3 : 0;
      if (body[8] !== 8 || !channels || body[12] !== 0) return false;
    } else if (type === 'IDAT') data.push(body);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const stride = width * channels;
  if (!stride || !height) return false;
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (stride + 1) * height });
  if (raw.length < (stride + 1) * height) return false;
  const pair = [new Uint8Array(stride), new Uint8Array(stride)] as const;
  let up: Uint8Array | undefined;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = pair[y % 2]!;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels]! : 0;
      const b = up ? up[x]! : 0;
      const c = up && x >= channels ? up[x - channels]! : 0;
      let v = raw[src + x]!;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a);
        const pb = Math.abs(q - b);
        const pc = Math.abs(q - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      row[x] = v & 255;
    }
    onRow(y, row, up, channels);
    up = row; // the next row is written into the other buffer
  }
  return true;
}

/**
 * Draws the page and returns the PNG bytes. Everything it wrote to disk is removed again.
 * Animations are shown finished; see drawBest for what happens when the picture comes out empty.
 */
export function browserRenderer(bin: string | undefined = findBrowser()): Renderer {
  return async (html, width, height, signal) => {
    if (!bin) throw new NoBrowser();
    if (html.length > HTML_MAX) throw new Error('the page is too long to draw');
    const size = clampSize(width, height);
    return drawBest((motion) => drawOnce(bin, wrapHtml(html, size, motion), size, signal));
  };
}

/**
 * The page sits in a sandboxed frame, and the browser draws such a frame in a process of its
 * own. On a busy PC the picture is sometimes taken before that process has drawn anything: the
 * whole picture is then the plain white of the outer page (about one start in four, here, with
 * six pictures drawn at once). So a flat picture is drawn again, a few times.
 * A picture that is still thin (an endless animation that ends where it is invisible, a page in
 * reverse) is drawn with motion off, and the fuller of the two is kept. One that is still blank
 * is refused with BlankPicture, so a flat rectangle is never sent.
 */
export async function drawBest(draw: (motion: Motion) => Promise<Uint8Array>): Promise<Uint8Array> {
  const [first, ink] = await drawSeen(() => draw('end'), 4);
  if (ink === undefined || ink >= THIN_INK) return first;
  const [second, ink2] = await drawSeen(() => draw('off'), 2);
  const [best, bestInk] = (ink2 ?? 0) > ink ? [second, ink2 ?? 0] : [first, ink];
  if (bestInk < BLANK_INK) throw new BlankPicture();
  return best;
}

/** Draws up to `tries` times while the picture is flat. */
async function drawSeen(draw: () => Promise<Uint8Array>, tries: number): Promise<[Uint8Array, number | undefined]> {
  for (let i = 1; ; i++) {
    const png = await draw();
    const ink = inkShare(png);
    if (ink === undefined || ink >= BLANK_INK || i >= tries) return [png, ink];
  }
}

/** One start of the browser: the wrapped page in, the PNG out. */
async function drawOnce(bin: string, page: string, size: { width: number; height: number }, signal?: AbortSignal): Promise<Uint8Array> {
  if (signal?.aborted) throw new Error('stopped');
  const dir = mkdtempSync(join(tmpdir(), 'agent-picture-'));
  try {
    const htmlPath = join(dir, 'page.html');
    const pngPath = join(dir, 'page.png');
    writeFileSync(htmlPath, page);
    await new Promise<void>((done, fail) => {
      const child = spawn(bin, browserArgs(htmlPath, pngPath, join(dir, 'profile'), size), { shell: false, windowsHide: true, stdio: 'ignore' });
      // On Windows the launcher's children hold the profile folder; the whole tree is ended.
      const stop = () => {
        if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
        else child.kill();
      };
      const onAbort = () => (stop(), fail(new Error('stopped')));
      const timer = setTimeout(() => (stop(), fail(new Error('drawing the picture took too long'))), RENDER_MS);
      signal?.addEventListener('abort', onAbort, { once: true });
      const end = () => (clearTimeout(timer), signal?.removeEventListener('abort', onAbort));
      child.on('error', () => (end(), fail(new Error('the browser did not start'))));
      child.on('exit', () => (end(), done()));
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
}
