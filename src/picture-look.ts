import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { inflateSync } from 'node:zlib';

/**
 * Judges a finished picture: is anything on it, and where does the page end.
 *
 * Every dot of it is read. On the owner's PC that is about 1 s and more for one picture, up to four times for one drawing, and the
 * whole bot stood still meanwhile (JIG-119, 26 Dec 2026: 3.6 and 7.5 s, before that 28 s). So the app asks through `beside`, which
 * does it on a thread of its own; the functions themselves are plain and give the same answer on either.
 */

/**
 * The outer page's own background. The frame covers all of it, and a page that sets no background
 * of its own lets it show through, so it is a white the eye cannot tell from pure white: pages look
 * as they always did. But it is not pure white, and the model's page never paints it: a picture that
 * is this colour in every pixel was taken before the frame was drawn.
 * (Measured: a frame with an opaque white backdrop of its own needs a different colour scheme from the
 * outer page, and then the page's "prefers dark" styles switch on. So the frame stays see-through.)
 */
export const UNPAINTED_RGB = [255, 255, 254] as const;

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

const JOBS = { look, fitHeight, sameShare };
type Jobs = typeof JOBS;
type Ask = { id: number; job: keyof Jobs; args: unknown[] };
type Told = { id: number; result: unknown };

/** The thread is let go after this long without work: what a picture took in memory goes with it. */
const IDLE_MS = 30_000;
/** No answer after this long: that thread is ended and what was asked is done here. A check takes a second or two on his PC. Changed only by a test. */
export const waits = { answerMs: 60_000 };
let helper: Worker | undefined;
let idle: NodeJS.Timeout | undefined;
let asked = 0;
/** Asked and not answered yet: each can be done here instead when the thread fails. */
const open = new Map<number, { done: (r: unknown) => void; here: () => void }>();

function lost(w: Worker): void {
  if (helper !== w) return;
  helper = undefined;
  for (const o of [...open.values()]) o.here();
}

function start(): Worker {
  const w = new Worker(new URL(import.meta.url), { workerData: { pictureLook: true }, execArgv: [] });
  w.on('message', (m: Told) => open.get(m.id)?.done(m.result));
  w.on('error', () => lost(w));
  w.on('exit', () => lost(w));
  return w;
}

/** One of the questions above, answered on the thread for it. Without that thread it is done here, as before: a picture is never lost over it. */
export function beside<K extends keyof Jobs>(job: K, ...args: Parameters<Jobs[K]>): Promise<ReturnType<Jobs[K]>> {
  type R = ReturnType<Jobs[K]>;
  const here = (): R => (JOBS[job] as unknown as (...a: Parameters<Jobs[K]>) => R)(...args);
  return new Promise<R>((resolve, reject) => {
    const id = ++asked;
    const over = (): void => {
      clearTimeout(limit);
      open.delete(id);
      if (open.size > 0) return;
      helper?.unref();
      clearTimeout(idle);
      idle = setTimeout(() => {
        const w = helper;
        helper = undefined;
        void w?.terminate();
      }, IDLE_MS);
      idle.unref();
    };
    const fall = (): void => {
      over();
      try {
        resolve(here());
      } catch (e) {
        reject(e as Error);
      }
    };
    const limit = setTimeout(() => {
      const w = helper;
      if (!w) return;
      lost(w);
      void w.terminate();
    }, waits.answerMs);
    open.set(id, { done: (r) => (over(), resolve(r as R)), here: fall });
    clearTimeout(idle);
    try {
      helper ??= start();
      helper.ref();
      helper.postMessage({ id, job, args } satisfies Ask);
    } catch {
      fall();
    }
  });
}

if (!isMainThread && (workerData as { pictureLook?: boolean } | null)?.pictureLook === true) {
  parentPort!.on('message', (m: Ask) => {
    const result = (JOBS[m.job] as (...a: unknown[]) => unknown)(...m.args);
    parentPort!.postMessage({ id: m.id, result } satisfies Told);
  });
}
