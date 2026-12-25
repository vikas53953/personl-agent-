import { spawn, type ChildProcess } from 'node:child_process';
import { WarmBrowser } from './warm-browser.js';
import { spawnOff } from './agent/off-thread.js';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { removeDirLater } from './temp-sweep.js';

/**
 * Hands: turns a small web page the model wrote into a PNG, with the browser the PC already
 * has (Edge on Windows, Chrome or Chromium elsewhere). Nothing new is installed.
 *
 * The page is drawn with the network switched off: it cannot fetch anything and it cannot
 * send anything anywhere. What comes out is a picture that goes to the owner only.
 */

export const PICTURE_MAX = { width: 2000, height: 4000 } as const;
export const PICTURE_DEFAULT = { width: 1080, height: 1350 } as const;
/** The longest page that is drawn or printed, in characters. */
export const HTML_MAX = 400_000;
const RENDER_MS = 45_000;
/** How long the picture file is waited for after the started browser process has ended. */
export const AFTER_EXIT_MS = 30_000;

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

/**
 * The flags every start of the browser gets, whatever it is to make (a picture here, a PDF in pdf.ts):
 * no window, a profile folder of its own, and the lock. No shell is used, so nothing in the page can become a command.
 */
export function lockedArgs(profileDir: string): string[] {
  return [
    ...QUIET_ARGS,
    // No name resolves and no proxy is used: the page cannot reach the network at all.
    '--host-resolver-rules=MAP * ~NOTFOUND',
    '--no-proxy-server',
    // Scripts are off by the page's sandbox and its policy (the browser's own script switch also stops the screenshot). WebRTC may not open a socket of its own.
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    // The page's frame is drawn in the same process as the outer page (owner's choice, 16 Dec): in a process of its own the
    // picture was often taken before the frame was drawn (7 good of 18 on his PC, against 18 of 18 with this). The frame's
    // sandbox and the page policy stay: no scripts, no network, no navigation (rows P1b, P1c, P1d).
    '--disable-features=IsolateSandboxedIframes',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--user-data-dir=${profileDir}`,
  ];
}

/**
 * The flags that keep the browser quiet and on its own, for every start (a picture, a PDF, an errand in errand/driver.ts):
 * no window, no first-run pages, no extensions, no background calls home, no sync.
 */
export const QUIET_ARGS: readonly string[] = [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-sync',
];

/**
 * How long the browser lets the page's own clock run before it takes the picture or prints.
 * Measured on the owner's PC: with 3000 the picture was often taken before the page's frame was drawn.
 */
export const VIRTUAL_MS = 10_000;

/** The arguments the browser is started with for a picture. */
export function browserArgs(htmlPath: string, pngPath: string, profileDir: string, size: { width: number; height: number }): string[] {
  return [
    ...lockedArgs(profileDir),
    `--window-size=${size.width},${size.height}`,
    '--force-device-scale-factor=2',
    `--virtual-time-budget=${VIRTUAL_MS}`,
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
export const MOTION: Record<Motion, string> = {
  end: `${ALL}{animation-delay:0s!important;animation-duration:0s!important;animation-fill-mode:forwards!important;animation-play-state:running!important;transition-delay:0s!important;transition-duration:0s!important}`,
  off: `${ALL}{animation:none!important;transition:none!important}`,
};

/**
 * The policy that stands in front of everything the model wrote, in a picture and in a print: no script,
 * nothing loaded from anywhere; only the page's own inline styles, and images and fonts written into the page itself.
 */
export const POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;

/**
 * The page the browser opens. It is fixed and written by the app; the model's page sits inside
 * it as the content of a sandboxed frame, as escaped text. The model's markup is never patched
 * or searched, so nothing in it can move or swallow the policy. The sandbox allows nothing:
 * no scripts, no navigation (a refresh to a file on the PC included), no forms, no plugins.
 * The app's motion style is put in front of the model's page, never inside it.
 */
export function wrapHtml(html: string, size: { width: number; height: number }, motion: Motion = 'end'): string {
  // A fragment gets a plain page around it. A whole page is used as it is.
  const page = /<html[\s>]/i.test(html) ? html : `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}</style></head><body>${html}</body></html>`;
  // The doctype first keeps the page in standards mode; the page's own doctype and <html>/<head> tags after it are taken as before.
  const inner = `<!doctype html><style>${MOTION[motion]}</style>${page}`;
  const escaped = inner.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const box = `width:${size.width}px;height:${size.height}px`;
  return `<!doctype html><html><head><meta charset="utf-8">${POLICY}<style>html,body{margin:0;padding:0;${box};overflow:hidden;background:${UNPAINTED_CSS}}iframe{display:block;border:0;${box}}</style></head><body><iframe sandbox srcdoc="${escaped}"></iframe></body></html>`;
}

/**
 * The outer page's own background. The frame covers all of it, and a page that sets no background
 * of its own lets it show through, so it is a white the eye cannot tell from pure white: pages look
 * as they always did. But it is not pure white, and the model's page never paints it: a picture that
 * is this colour in every pixel was taken before the frame was drawn.
 * (Measured: a frame with an opaque white backdrop of its own needs a different colour scheme from the
 * outer page, and then the page's "prefers dark" styles switch on. So the frame stays see-through.)
 */
export const UNPAINTED_RGB = [255, 255, 254] as const;
const UNPAINTED_CSS = '#fffffe';

export type Renderer = (html: string, width?: number, height?: number, signal?: AbortSignal) => Promise<Uint8Array>;

/** The picture came out empty: nothing of the page shows. It is never sent. */
export class BlankPicture extends Error {
  /** True when the browser took the picture before it had drawn the page at all (a busy PC), so the page itself is not at fault. */
  constructor(readonly unpainted = false) {
    super(unpainted ? 'the picture came out empty: the browser had not drawn the page yet' : 'the picture came out empty: one flat colour, nothing of the page shows');
  }
}

/** Below this share of marked pixels a picture holds next to no lines or letters (one short line of small text is above it). Not a reason to refuse a picture by itself: a gradient has none. */
export const BLANK_INK = 0.0001;
/** Below this a moving page is drawn a second time with its motion off, and the fuller picture is kept. */
const THIN_INK = 0.003;
/** How often a picture taken before the frame was drawn is taken again. */
const PAINT_TRIES = 5;
/** A flat colour this light is an empty page, not a colour card. */
const NEAR_WHITE = 240;

/** What a picture shows, as far as judging it goes. */
export interface Seen {
  /** Share of pixels that stand out from the pixel left of them or above them (lines, letters, edges). */
  ink: number;
  /** Every pixel is the outer page's own background: the frame was not drawn yet. */
  unpainted: boolean;
  /** The one colour of a picture that is a single flat colour. Undefined when anything else shows (a gradient included). */
  flat: [number, number, number] | undefined;
}

/**
 * How much of the picture is lines and letters: the share of pixels that stand out from the
 * pixel left of them or above them. A flat colour or a smooth gradient gives 0; one short line of
 * small text gives about 0.0005, a full infographic about 0.015. Every second row and column is
 * looked at. Undefined when the PNG is of a kind this does not read (then it is not judged).
 */
export function inkShare(png: Uint8Array): number | undefined {
  return look(png)?.ink;
}

/** Reads the picture once. Undefined when the PNG is of a kind this does not read. */
export function look(png: Uint8Array): Seen | undefined {
  try {
    let marked = 0;
    let seen = 0;
    let unpainted = true;
    let flat = true;
    let first: [number, number, number] | undefined;
    const [ur, ug, ub] = UNPAINTED_RGB;
    const ok = scanPng(png, (y, row, up, channels) => {
      // Every pixel, for the two "all of it" questions: one pixel of the page is enough to say it was drawn.
      if (unpainted || flat) {
        first ??= [row[0]!, row[1]!, row[2]!];
        const [fr, fg, fb] = first;
        for (let o = 0; o < row.length && (unpainted || flat); o += channels) {
          const r = row[o]!;
          const g = row[o + 1]!;
          const b = row[o + 2]!;
          if (r !== ur || g !== ug || b !== ub) unpainted = false;
          if (Math.abs(r - fr) + Math.abs(g - fg) + Math.abs(b - fb) > 6) flat = false;
        }
      }
      if (y % 2 === 0 || !up) return;
      for (let o = 2 * channels; o < row.length; o += 2 * channels) {
        const l = o - channels;
        const dl = Math.abs(row[o]! - row[l]!) + Math.abs(row[o + 1]! - row[l + 1]!) + Math.abs(row[o + 2]! - row[l + 2]!);
        const du = Math.abs(row[o]! - up[o]!) + Math.abs(row[o + 1]! - up[o + 1]!) + Math.abs(row[o + 2]! - up[o + 2]!);
        if (dl > 48 || du > 48) marked++;
        seen++;
      }
    });
    if (!ok || !seen || !first) return undefined;
    return { ink: marked / seen, unpainted, flat: flat ? first : undefined };
  } catch {
    return undefined;
  }
}

/**
 * What the app knows of the page itself, to judge its picture by.
 * - moving: it has animations or transitions, so drawing it with motion off may show more.
 * - content: it has words or images, so a picture of one flat colour has lost them.
 */
export interface PageKind {
  moving?: boolean;
  content?: boolean;
}

/** Reads the model's page for the two things above. Only read, never changed. */
export function pageKind(html: string): PageKind {
  const moving = /animation|transition|@keyframes/i.test(html);
  const { text, media } = shown(html);
  const words = /\S/.test(text.replace(/&(nbsp|#160|#xa0);/gi, ' '));
  return { moving, content: media || words };
}

/**
 * The words of the model's page as plain text, one line per block of the page (lines joined with `between`),
 * at most `max` characters. Only read, never changed.
 */
export function pageText(html: string, max: number, between = '\n'): string {
  const text = shown(html, true)
    .text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, e: string) => entity(e.toLowerCase()) ?? all)
    // Nothing that is not a letter, a mark or a space of its own: no control or direction-override characters.
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim()
    .replace(/\n/g, between);
  if (text.length <= max) return text;
  // Never half of a character that takes two places.
  return `${text.slice(0, max).replace(/[\ud800-\udbff]$/, '').trimEnd()}...`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', middot: '·', bull: '·', times: 'x', deg: '°', rarr: '->' };
function entity(e: string): string | undefined {
  if (!e.startsWith('#')) return ENTITIES[e];
  const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : undefined;
}

const UNSHOWN = /<(script|style|title|template|head)\b/iy;
const MEDIA = /<(img|svg|canvas|video|picture|object|embed|math|input|button|select|textarea|progress|meter)\b/iy;
/** A tag inside a line of words: taking it out leaves no gap ("<b>LMB</b>," reads "LMB,"). */
const INLINE = /<\/?(a|b|i|u|s|em|strong|span|small|sub|sup|mark|code|font|abbr|cite|q|kbd|var|time|label|del|ins|bdi|bdo|wbr)\b/iy;
/** A tag that starts or ends a line of the page. */
const BREAKS = /<\/?(br|p|div|li|tr|h[1-6]|section|article|header|footer|main|aside|nav|table|ul|ol|dl|dt|dd|blockquote|pre|hr|figure|figcaption|caption|title|body)\b/iy;

/**
 * The page with its comments, its unshown blocks (script, style, title, template, head) and its tags taken out,
 * and whether it holds an image or a control (`words`: as text to read, so a tag inside a line leaves no gap).
 * One walk from left to right: every ending (`-->`, `>`, `</style>`)
 * is searched forwards only, and one that is not found once is never searched for again, so the time grows with
 * the page's length and nothing more. (LA3: the patterns this replaces searched to the end of the page again
 * for every tag left open; a page of 400,000 characters held the whole app for 16 s.)
 */
function shown(html: string, words = false): { text: string; media: boolean } {
  const out: string[] = [];
  let media = false;
  const endOfComment = finder(html, () => /-->/g);
  const endOfTag = finder(html, () => />/g);
  const endOf = new Map<string, (from: number) => { start: number; end: number } | undefined>();
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    out.push(html.slice(i, lt));
    i = lt;
    if (html.startsWith('<!--', lt)) {
      const end = endOfComment(lt + 4);
      // A comment that never ends: the tag reading below takes it as far as the next ">", as before.
      if (end) {
        out.push(' ');
        i = end.end;
        continue;
      }
    }
    UNSHOWN.lastIndex = lt;
    const block = UNSHOWN.exec(html)?.[1]?.toLowerCase();
    if (block) {
      let find = endOf.get(block);
      if (!find) endOf.set(block, (find = finder(html, () => new RegExp(`</${block}\\s*>`, 'gi'))));
      const end = find(lt);
      if (end) {
        out.push(block === 'head' || block === 'title' ? '\n' : ' ');
        i = end.end;
        continue;
      }
    }
    MEDIA.lastIndex = lt;
    if (MEDIA.test(html)) media = true;
    const end = endOfTag(lt);
    // A "<" with no ">" after it anywhere: the rest of the page is text.
    if (!end) break;
    BREAKS.lastIndex = lt;
    INLINE.lastIndex = lt;
    out.push(BREAKS.test(html) ? '\n' : words && INLINE.test(html) ? '' : ' ');
    i = end.end;
  }
  out.push(html.slice(i));
  return { text: out.join(''), media };
}

/**
 * Finds the next match at or after a place, for places that only ever move forwards. A match found is kept until
 * the place has passed it; once nothing is found, nothing is searched again. Every character is read once at most.
 */
function finder(text: string, pattern: () => RegExp): (from: number) => { start: number; end: number } | undefined {
  let re: RegExp | undefined;
  let hit: { start: number; end: number } | undefined;
  let none = false;
  return (from) => {
    if (none) return undefined;
    if (hit && hit.start >= from) return hit;
    re ??= pattern();
    re.lastIndex = from;
    const m = re.exec(text);
    if (!m) {
      none = true;
      return undefined;
    }
    return (hit = { start: m.index, end: m.index + m[0].length });
  };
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
/**
 * `warm`: a browser kept running (src/warm-browser.ts). Each drawing is then a picture taken by it, in well under a
 * second, in place of a browser started for that one drawing. A drawing it cannot make is made the old way.
 */
export function browserRenderer(bin: string | undefined = findBrowser(), warm?: WarmBrowser, note?: (line: string) => void): Renderer {
  return async (html, width, height, signal) => {
    if (!bin) throw new NoBrowser();
    if (html.length > HTML_MAX) throw new Error('the page is too long to draw');
    const size = clampSize(width, height);
    const kind = pageKind(html);
    const at = (s: { width: number; height: number }) => drawBest((motion) => drawOnce(bin, wrapHtml(html, s, motion), s, signal, warm, note), kind);
    if (size.height >= PICTURE_MAX.height) return await at(size);
    // The brain guesses the height of its page. A page longer than the guess was cut off at the bottom:
    // it is drawn once more on a taller sheet to see where it really ends, and then at that height.
    const tall = { width: size.width, height: Math.min(PICTURE_MAX.height, Math.max(size.height * 2, size.height + 1200)) };
    // Taken again while the browser had not drawn the frame yet: an empty tall sheet would pass a cut-off page as fitting.
    const drawTall = () => drawPainted(() => drawOnce(bin, wrapHtml(html, tall, 'end'), tall, signal, warm), PAINT_TRIES);
    // 25 Dec 2026: both sheets are drawn side by side (two browsers may draw at once, DRAWING_MAX). On his PC one start
    // of the browser took 2 to 18 s, and the two one after the other were the largest part of a picture's wait.
    // Only with AGENT_DRAW_TOGETHER=1, until a run on his PC shows it is no worse: without it, one after the other as before.
    const together = process.env.AGENT_DRAW_TOGETHER?.trim() === '1';
    const ahead = together ? drawTall().then((r) => ({ r }), (e: unknown) => ({ e })) : undefined;
    let first: Uint8Array;
    try {
      first = await at(size);
    } catch (e) {
      await ahead; // never left running behind a failed picture
      throw e;
    }
    let fit: number | undefined;
    let long: Uint8Array | undefined;
    try {
      if (ahead) {
        const got = await ahead;
        if ('e' in got) throw got.e;
        [long] = got.r;
      } else [long] = await drawTall();
      fit = fitHeight(first, long, size.height);
    } catch (e) {
      if (signal?.aborted) throw e;
      return first; // the picture as asked for is still a picture
    }
    if (fit === undefined) return first;
    if (fit >= tall.height && long) return long;
    try {
      // Now and then the browser takes the picture with the lower part of the page not drawn yet (seen 1 in 9 on the
      // owner's PC). The long sheet shows what belongs there: a fitted picture that does not match it is drawn again.
      let best: Uint8Array | undefined;
      let bestShare = -1;
      for (let i = 0; i < 3; i++) {
        const png = await at({ width: size.width, height: fit });
        const share = long ? sameShare(png, long) : 1;
        if (share > bestShare) [best, bestShare] = [png, share];
        if (share >= 0.8) break;
      }
      return best ?? first;
    } catch (e) {
      if (signal?.aborted) throw e;
      return first;
    }
  };
}

/** The share of the rows of `a` that are the same in `b`, from the top. 1 when it cannot be told. */
export function sameShare(a: Uint8Array, b: Uint8Array): number {
  const x = rowMarks(a);
  const y = rowMarks(b);
  if (!x || !y || x.width !== y.width) return 1;
  const n = Math.min(x.height, y.height);
  let same = 0;
  for (let i = 0; i < n; i++) if (x.marks[i] === y.marks[i]) same++;
  return n ? same / n : 1;
}

/** Room left under the last thing on a page that was made taller to fit. */
const FIT_PAD = 40;
/** A page whose end is this close under the asked height is taken as fitting. */
const FIT_SLACK = 0;

/** Width, height and one mark per row of pixels. Undefined when the PNG is of a kind this does not read. */
export function rowMarks(png: Uint8Array): { width: number; height: number; marks: Uint32Array } | undefined {
  try {
    const marks: number[] = [];
    let width = 0;
    const ok = scanPng(png, (_y, row, _up, channels) => {
      width = row.length / channels;
      let h = 2166136261;
      for (let o = 0; o < row.length; o += channels) {
        h = Math.imul(h ^ row[o]!, 16777619);
        h = Math.imul(h ^ row[o + 1]!, 16777619);
        h = Math.imul(h ^ row[o + 2]!, 16777619);
      }
      marks.push(h >>> 0);
    });
    if (!ok || marks.length === 0) return undefined;
    return { width, height: marks.length, marks: Uint32Array.from(marks) };
  } catch {
    return undefined;
  }
}

/**
 * The height a page needs when the asked height cut it off; undefined when it fits or it cannot be told.
 * `first` is the page at the asked height, `long` the same page on a taller sheet.
 * - The page ends where the rows of the long picture stop changing (everything under it is one row repeated).
 * - It counts as cut only when the top of the long picture is the first picture again: then the page just
 *   went on under the edge. A page that stretches with its sheet (a footer pinned to the bottom, a
 *   background over the full height) looks different on a taller sheet, and is left as it was asked for.
 */
export function fitHeight(first: Uint8Array, long: Uint8Array, asked: number): number | undefined {
  const a = rowMarks(first);
  const b = rowMarks(long);
  if (!a || !b || a.width !== b.width || b.height <= a.height) return undefined;
  // The browser draws at a whole number of picture rows per row of the page.
  const scale = a.height / asked;
  if (!Number.isInteger(scale) || scale < 1) return undefined;
  let same = 0;
  for (let y = 0; y < a.height; y++) if (a.marks[y] === b.marks[y]) same++;
  const last = b.marks[b.height - 1];
  let end = b.height;
  while (end > 0 && b.marks[end - 1] === last) end--;
  // Two drawings of one page are not always the same to the pixel (letters can come out a shade apart), so a page
  // that ends well inside the long sheet only has to look much the same at the top. One that reaches the bottom of
  // the long sheet may be a page that stretches (a pinned footer moves, the rest stays): there the top must match.
  const reachesBottom = end >= b.height * 0.94;
  if (same < a.height * (reachesBottom ? 0.97 : 0.8)) return undefined;
  // Nothing but one repeated row: there is no end to find.
  if (end === 0) return undefined;
  if (end <= a.height + FIT_SLACK * scale) return undefined;
  return Math.min(b.height / scale, Math.ceil(end / scale) + FIT_PAD);
}

/**
 * The page sits in a sandboxed frame, and the browser draws such a frame in a process of its
 * own. On a busy PC the picture is sometimes taken before that process has drawn anything: the
 * whole picture is then the outer page's own background (UNPAINTED_RGB), and it is drawn again.
 * A moving page whose picture is thin or flat (an endless animation that ends where it is
 * invisible, a page in reverse) is drawn with motion off too, and the fuller of the two is kept.
 * Refused with BlankPicture, so it is never sent: a frame that never got drawn; one flat colour
 * from a page that has words or images; one flat white (a page that draws nothing).
 * A gradient, a flat colour card and a page of tiny text are pictures: drawn once and sent.
 */
export async function drawBest(draw: (motion: Motion) => Promise<Uint8Array>, page: PageKind = {}): Promise<Uint8Array> {
  const first = await drawPainted(() => draw('end'), PAINT_TRIES);
  let [best, seen] = first;
  if (page.moving && seen && (seen.unpainted || seen.flat || seen.ink < THIN_INK)) {
    const [second, seen2] = await drawPainted(() => draw('off'), 2);
    const fuller = seen2 !== undefined && !seen2.unpainted && (seen.unpainted || (seen.flat !== undefined && seen2.flat === undefined) || seen2.ink > seen.ink);
    if (fuller) [best, seen] = [second, seen2];
  }
  if (!seen) return best;
  if (seen.unpainted) throw new BlankPicture(true);
  if (seen.flat && (page.content || seen.flat.every((c) => c >= NEAR_WHITE))) throw new BlankPicture();
  return best;
}

/** Draws up to `tries` times while the frame was not drawn yet. */
async function drawPainted(draw: () => Promise<Uint8Array>, tries: number): Promise<[Uint8Array, Seen | undefined]> {
  for (let i = 1; ; i++) {
    const png = await draw();
    const seen = look(png);
    if (!seen?.unpainted || i >= tries) return [png, seen];
  }
}

/**
 * At most this many browsers draw at the same time. Pictures from runs side by side wait their
 * turn: three at once took 4.9 s against 1.7 s for one, and a crowded PC is what makes the browser
 * take the picture before the frame is drawn.
 */
export const DRAWING_MAX = 2;
let drawing = 0;
const turns: (() => void)[] = [];

/** Waits for a free place to draw. Resolves to the call that gives it back. A stopped drawing stops waiting. */
async function drawTurn(signal: AbortSignal | undefined): Promise<() => void> {
  if (signal?.aborted) throw new Error('stopped');
  if (drawing < DRAWING_MAX) drawing++;
  else {
    await new Promise<void>((go, fail) => {
      const onAbort = () => {
        const k = turns.indexOf(wake);
        if (k >= 0) turns.splice(k, 1);
        fail(new Error('stopped'));
      };
      // The place is handed over as it is: the count stays the same.
      const wake = () => {
        signal?.removeEventListener('abort', onAbort);
        go();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      turns.push(wake);
    });
  }
  let given = false;
  return () => {
    if (given) return;
    given = true;
    const next = turns.shift();
    if (next) next();
    else drawing--;
  };
}

/** One start of the browser: the wrapped page in, the PNG out. */
async function drawOnce(bin: string, page: string, size: { width: number; height: number }, signal?: AbortSignal, warm?: WarmBrowser, note?: (line: string) => void): Promise<Uint8Array> {
  const done = await drawTurn(signal);
  try {
    if (warm && !warm.broken) {
      const began = Date.now();
      try {
        const png = await drawWarm(warm, page, size, signal);
        note?.(`drawing by the kept browser in ${Date.now() - began} ms`);
        return png;
      } catch (e) {
        if (signal?.aborted) throw e;
        note?.(`the kept browser could not draw after ${Date.now() - began} ms${warm.broken ? ' and is given up for this run' : ''}: a browser is started for this drawing`);
        // The kept browser could not: this drawing is made by a browser started for it, as before.
      }
    }
    const began = Date.now();
    const png = await drawNow(bin, page, size, signal);
    note?.(`drawing by a browser started for it in ${Date.now() - began} ms`);
    return png;
  } finally {
    done();
  }
}

/** One drawing by the kept browser: the wrapped page is written to a folder of its own and opened from there. */
async function drawWarm(warm: WarmBrowser, page: string, size: { width: number; height: number }, signal?: AbortSignal): Promise<Uint8Array> {
  const dir = mkdtempSync(join(tmpdir(), 'agent-picture-'));
  try {
    const htmlPath = join(dir, 'page.html');
    writeFileSync(htmlPath, page);
    return await warm.shot(pathToFileURL(htmlPath).href, size, signal);
  } finally {
    removeDirLater(dir);
  }
}

async function drawNow(bin: string, page: string, size: { width: number; height: number }, signal?: AbortSignal): Promise<Uint8Array> {
  if (signal?.aborted) throw new Error('stopped');
  const dir = mkdtempSync(join(tmpdir(), 'agent-picture-'));
  try {
    const htmlPath = join(dir, 'page.html');
    const pngPath = join(dir, 'page.png');
    writeFileSync(htmlPath, page);
    const began = Date.now();
    await new Promise<void>((done, fail) => {
      // Started and ended beside the bot (src/agent/off-thread.ts): on his PC either step can take 10 s, and the bot must keep moving.
      const child = spawnOff(bin, browserArgs(htmlPath, pngPath, join(dir, 'profile'), size), { cwd: process.cwd(), env: process.env });
      child.end('');
      // On Windows the launcher's children hold the profile folder; the whole tree is ended.
      const stop = () => child.kill();
      const onAbort = () => (stop(), fail(new Error('stopped')));
      const timer = setTimeout(() => (stop(), fail(new BrowserSlow())), RENDER_MS);
      signal?.addEventListener('abort', onAbort, { once: true });
      const end = () => (clearTimeout(timer), signal?.removeEventListener('abort', onAbort));
      child.onEnd = (e) => (end(), e ? fail(new Error('the browser did not start')) : done());
    });
    // Some browser versions end the process that was started a second or two in and hand the work to another one,
    // which writes the picture seconds later (seen with Edge 159: 3 to 26 s). So the file is waited for, whole.
    const ended = Date.now();
    let png = readWhole(pngPath);
    while (!png) {
      if (signal?.aborted) throw new Error('stopped');
      if (Date.now() - began > RENDER_MS || Date.now() - ended > AFTER_EXIT_MS) throw new Error(existsSync(pngPath) ? 'the browser made an empty picture' : 'the browser made no picture');
      await new Promise((r) => setTimeout(r, 150));
      png = readWhole(pngPath);
    }
    return new Uint8Array(png);
  } finally {
    // A browser process still going holds its profile folder for a moment: the removal waits for it in the background.
    removeDirLater(dir);
  }
}

/** The PNG at this path when it is there and complete (it ends with the PNG end mark), otherwise undefined. */
function readWhole(path: string): Buffer | undefined {
  try {
    if (!existsSync(path)) return undefined;
    const png = readFileSync(path);
    if (png.length < 100) return undefined;
    return png.subarray(png.length - 8, png.length - 4).toString('latin1') === 'IEND' ? png : undefined;
  } catch {
    return undefined; // still being written
  }
}

/** The browser did not finish in time and was ended. */
export class BrowserSlow extends Error {
  constructor() {
    super('drawing the picture took too long');
  }
}

/** The file the browser wrote is bigger than the caller takes. It is not read. */
export class TooBig extends Error {
  constructor(readonly bytes: number) {
    super('the browser made a file that is too big');
  }
}

/**
 * One start of the locked browser, for a picture or a print: it waits for a free place, writes the page into a
 * working folder of its own, starts the browser on it with the arguments `args` gives, and reads back the file
 * the browser was to make (undefined when it made none). Everything it wrote to disk is removed again.
 * A file over `maxBytes` is not read: TooBig.
 */
export async function browserOnce(
  bin: string,
  page: { name: string; text: string },
  made: string,
  args: (pagePath: string, madePath: string, profileDir: string) => string[],
  signal?: AbortSignal,
  maxBytes?: number,
): Promise<Uint8Array | undefined> {
  const done = await drawTurn(signal);
  try {
    return await browserNow(bin, page, made, args, signal, maxBytes);
  } finally {
    done();
  }
}

async function browserNow(
  bin: string,
  page: { name: string; text: string },
  made: string,
  args: (pagePath: string, madePath: string, profileDir: string) => string[],
  signal?: AbortSignal,
  maxBytes?: number,
): Promise<Uint8Array | undefined> {
  if (signal?.aborted) throw new Error('stopped');
  const dir = mkdtempSync(join(tmpdir(), 'agent-picture-'));
  /** The browser did not end by itself: it was stopped, ran out of time or never started. */
  let ended = false;
  try {
    const pagePath = join(dir, page.name);
    const madePath = join(dir, made);
    writeFileSync(pagePath, page.text);
    await new Promise<void>((done, fail) => {
      const child = spawn(bin, args(pagePath, madePath, join(dir, 'profile')), { shell: false, windowsHide: true, stdio: 'ignore' });
      const exited = new Promise<void>((gone) => (child.once('exit', () => gone()), child.once('error', () => gone())));
      let ending = false;
      /**
       * Ends the browser and fails with `why` only once it is gone (LA2). A browser that is still alive holds its
       * profile folder and goes on writing into it: removing the folder then leaves it behind, and handing the
       * place in the line to the next drawing puts three browsers on the PC at once.
       */
      const stop = (why: Error): void => {
        if (ending) return;
        ending = true;
        end();
        void endTree(child, exited).then(() => fail(why));
      };
      const onAbort = () => stop(new Error('stopped'));
      const timer = setTimeout(() => stop(new BrowserSlow()), RENDER_MS);
      signal?.addEventListener('abort', onAbort, { once: true });
      const end = () => (clearTimeout(timer), signal?.removeEventListener('abort', onAbort));
      child.on('error', () => (end(), ending || fail(new Error('the browser did not start'))));
      child.on('exit', () => (end(), ending || done()));
    });
    if (!existsSync(madePath)) return undefined;
    if (maxBytes !== undefined) {
      const bytes = statSync(madePath).size;
      if (bytes > maxBytes) throw new TooBig(bytes);
    }
    return new Uint8Array(readFileSync(madePath));
  } catch (e) {
    ended = true;
    throw e;
  } finally {
    await removeWork(dir, ended);
  }
}

/** How long an ended browser is waited for before its place is given up anyway. */
const KILL_MS = 5000;

/**
 * Ends a browser and its whole process tree, and resolves once it is gone, or after `capMs` at most
 * (a browser that cannot be ended must not hold anything for ever). `exited` resolves when the child exits.
 */
export function endTree(child: ChildProcess, exited: Promise<void>, capMs = KILL_MS): Promise<void> {
  const waits: Promise<void>[] = [exited];
  if (process.platform === 'win32' && child.pid) {
    // On Windows the launcher's children hold the profile folder; the whole tree is ended, and that is waited for too.
    const kill = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
    waits.push(new Promise<void>((gone) => (kill.once('error', () => gone()), kill.once('exit', () => gone()))));
  } else {
    child.kill();
    // A browser that does not end when asked is ended without asking.
    const hard = setTimeout(() => child.kill('SIGKILL'), capMs / 2);
    void exited.then(() => clearTimeout(hard));
  }
  let cap: NodeJS.Timeout | undefined;
  const capped = new Promise<void>((gone) => (cap = setTimeout(gone, capMs)));
  return Promise.race([Promise.all(waits).then(() => undefined), capped]).then(() => clearTimeout(cap));
}

/**
 * Removes a working folder. The browser's helper processes end a moment after the browser itself and may still
 * write into the profile meanwhile, and Windows keeps a folder busy for a moment after its process is gone: so
 * the removal is tried again a few times, without holding the app (`ended`: the browser did not end by itself).
 * What is still left is taken by the sweep of a later start (temp-sweep.ts).
 */
async function removeWork(dir: string, ended: boolean): Promise<void> {
  for (let i = 0; i <= 8; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 150 * i));
    try {
      // Never in one go on the bot's own thread: the browser's profile in it holds hundreds of files.
      if (i === 0) await rm(dir, { recursive: true, force: true });
      else await rm(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch {
      continue; // once more
    }
    // A browser that was ended may have a helper that writes its profile once more as it goes: looked at again a moment later.
    if (!ended) return;
    await new Promise((r) => setTimeout(r, 250));
    if (!existsSync(dir)) return;
  }
}
