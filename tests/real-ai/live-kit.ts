import { inflateSync } from 'node:zlib';
import type { Button, Channel, OutboundMessage } from '../../src/types.js';
import { FakeChannel } from '../unit/helpers.js';

/**
 * M10 "live": what the live tests measure with. Used by tests/real-ai/live.test.ts (real Claude,
 * the owner's PC) and by tests/unit/live-stress.test.ts (scripted brains), so the measuring
 * itself is checked in the unit run.
 *
 * - LiveChannel: a chat app stand-in that keeps the time of everything that reaches him.
 * - firstSign, answersFor, statusLines, hanging: read that record.
 * - inkOf, drawn: is a PNG a real picture or a blank page.
 * - Timings: the table of numbers printed at the end of a run.
 */

export interface Ev {
  at: number;
  kind: 'send' | 'edit' | 'delete' | 'react' | 'photo' | 'file' | 'typing' | 'ack';
  /** The id of the message it is about (for a reaction: his message). */
  id?: string;
  text?: string;
  emoji?: string;
}

/** One message as he sees it in the chat, with every text it has shown. */
export interface Shown {
  id: string;
  kind: 'text' | 'photo' | 'file';
  sentAt: number;
  texts: { at: number; text: string }[];
  deletedAt?: number;
  replyTo?: string;
  buttons: number;
  name?: string;
  /** Sent without a sound: the mark of the live status line. */
  silent?: boolean;
}

export class LiveChannel extends FakeChannel {
  /** Tests that need exact times set their own clock. */
  clock: () => number = () => Date.now();
  events: Ev[] = [];
  shown = new Map<string, Shown>();
  photos: { at: number; bytes: Uint8Array; caption: string | undefined }[] = [];
  files: { at: number; name: string; text: string; caption: string | undefined }[] = [];
  reactions: { at: number; messageId: string; emoji: string }[] = [];
  /** When anything at all last went to the chat app, "typing" too. */
  lastAt = 0;

  private note(e: Omit<Ev, 'at'>): number {
    const at = this.clock();
    this.lastAt = at;
    this.events.push({ at, ...e });
    return at;
  }

  override async send(m: OutboundMessage): Promise<string | undefined> {
    const id = (await super.send(m))!;
    const at = this.note({ kind: 'send', id, text: m.text });
    const s: Shown = { id, kind: 'text', sentAt: at, texts: [{ at, text: m.text }], buttons: (m.buttonRows?.flat() ?? m.buttons ?? []).length };
    if (m.replyTo !== undefined) s.replyTo = m.replyTo;
    // ASSUMPTION (M10): the live status line is sent with `silent: true` on the message. Read loosely: the field does not exist before M10.
    if ((m as { silent?: boolean }).silent === true) s.silent = true;
    this.shown.set(id, s);
    return id;
  }

  override async edit(to: string, messageId: string, text: string, buttonRows?: Button[][]): Promise<void> {
    await super.edit(to, messageId, text, buttonRows);
    const at = this.note({ kind: 'edit', id: messageId, text });
    const s = this.shown.get(messageId);
    if (s) {
      s.texts.push({ at, text });
      s.buttons = buttonRows?.flat().length ?? 0;
    }
  }

  // ASSUMPTION (M10): ChannelAdapter has no way to take a message back before M10. The status line is
  // expected to be taken away with `remove(to, messageId)`. Rename here if the adapter method got another name.
  async remove(_to: string, messageId: string): Promise<void> {
    const s = this.shown.get(messageId);
    const at = this.note({ kind: 'delete', id: messageId });
    if (s && s.deletedAt === undefined) s.deletedAt = at;
  }

  async typing(): Promise<void> {
    this.note({ kind: 'typing' });
  }

  async react(_to: string, messageId: string, emoji: string): Promise<void> {
    const at = this.note({ kind: 'react', id: messageId, emoji });
    this.reactions.push({ at, messageId, emoji });
  }

  /** M11: the app took its own reaction off a message. Kept as a reaction with no emoji. */
  async unreact(_to: string, messageId: string): Promise<void> {
    const at = this.note({ kind: 'react', id: messageId, emoji: '' });
    this.reactions.push({ at, messageId, emoji: '' });
  }

  /** M11: every preview of an answer still being written, as it was shown. */
  drafts: { at: number; id: number; text: string }[] = [];
  async draft(_to: string, id: number, text: string): Promise<void> {
    this.drafts.push({ at: this.clock(), id, text });
  }

  // Sprint 4 (S4-T1): a picture or file can quote the message it answers; the id is kept on the record as for a text.
  async sendPhoto(_to: string, image: Uint8Array, caption?: string, _channel?: Channel, replyTo?: string): Promise<string | undefined> {
    const id = `p${this.photos.length + 1}`;
    const at = this.note({ kind: 'photo', id, ...(caption ? { text: caption } : {}) });
    this.photos.push({ at, bytes: image, caption });
    this.shown.set(id, { id, kind: 'photo', sentAt: at, texts: [{ at, text: caption ?? '' }], buttons: 0, ...(replyTo !== undefined ? { replyTo } : {}) });
    return id;
  }

  async sendFile(_to: string, name: string, bytes: Uint8Array, caption?: string, _channel?: Channel, replyTo?: string): Promise<string | undefined> {
    const id = `f${this.files.length + 1}`;
    const at = this.note({ kind: 'file', id, ...(caption ? { text: caption } : {}) });
    this.files.push({ at, name, text: new TextDecoder().decode(bytes), caption });
    this.shown.set(id, { id, kind: 'file', sentAt: at, texts: [{ at, text: caption ?? '' }], buttons: 0, name, ...(replyTo !== undefined ? { replyTo } : {}) });
    return id;
  }

  override async ack(ackId: string, text?: string): Promise<void> {
    await super.ack(ackId, text);
    this.note({ kind: 'ack', id: ackId });
  }

  /** The text messages, oldest first. */
  textsShown(): Shown[] {
    return [...this.shown.values()].filter((s) => s.kind === 'text');
  }

  /** When the first picture or file reached him: the result of a job. */
  resultAt(since = 0): number | undefined {
    const at = [...this.photos, ...this.files].map((d) => d.at).filter((t) => t >= since);
    return at.length > 0 ? Math.min(...at) : undefined;
  }

  /** When the last picture or file reached him. */
  lastResultAt(since = 0): number | undefined {
    const at = [...this.photos, ...this.files].map((d) => d.at).filter((t) => t >= since);
    return at.length > 0 ? Math.max(...at) : undefined;
  }
}

/** The text a message shows now. Undefined once it was taken back. */
export const finalText = (s: Shown): string | undefined => (s.deletedAt === undefined ? s.texts.at(-1)!.text : undefined);
/** When a message last changed (sent, edited or taken back). */
export const changedAt = (s: Shown): number => s.deletedAt ?? s.texts.at(-1)!.at;

/**
 * Milliseconds from his message to the first thing that reached him: a reaction, a status line,
 * a message, a picture or a file. "typing" is not counted: it was on show before M10 too.
 */
export function firstSign(ch: LiveChannel, since: number): number | undefined {
  const e = ch.events.find((x) => x.at >= since && x.kind !== 'typing' && x.kind !== 'ack' && x.kind !== 'delete');
  return e ? e.at - since : undefined;
}

/**
 * The status lines: text messages that were later edited or taken back, or that were sent
 * without a sound. A plain answer is sent once, with a sound, and never touched, so this needs
 * no fixed wording. (A status line edited into the answer is one too: its last text is then the answer.)
 */
export function statusLines(ch: LiveChannel, sentBefore = Infinity): Shown[] {
  return ch.textsShown().filter((s) => s.sentAt < sentBefore && s.buttons === 0 && (s.silent === true || s.texts.length > 1 || s.deletedAt !== undefined));
}

/**
 * Status lines left hanging: still in the chat, and showing what they showed before the result
 * landed. A line that was taken back, or changed when the result landed or after it, is closed.
 */
export function hanging(lines: Shown[], resultAt: number, slackMs = 300): Shown[] {
  return lines.filter((s) => s.deletedAt === undefined && changedAt(s) < resultAt - slackMs);
}

export interface Answer {
  /** Milliseconds from his line to its answer. */
  ms: number;
  at: number;
  how: 'text' | 'reaction';
  text?: string;
  id?: string;
}

/**
 * Which answer belongs to which of his lines, by the record alone, with no fixed wording:
 * 1. A text message that quotes a line is that line's answer.
 * 2. Otherwise, lines oldest first: the earliest text message sent after the line that quotes
 *    nothing and that no other line took. A status line that became an answer counts from its
 *    last edit. A message taken back is nobody's answer.
 * 3. With `reactions`, a reaction on the line itself is an answer too (a hello may get only
 *    that). Such a line takes a text only after the lines with no reaction had their pick.
 */
export function answersFor(ch: LiveChannel, lines: { id: string; at: number }[], opts: { reactions?: boolean } = {}): (Answer | undefined)[] {
  const ordered = ch
    .textsShown()
    .filter((s) => (finalText(s) ?? '').trim() !== '')
    .sort((a, b) => changedAt(a) - changedAt(b));
  const taken = new Set<string>();
  const picks = new Map<string, Shown>();
  const take = (line: { id: string; at: number }, quoted: boolean): void => {
    if (picks.has(line.id)) return;
    const s = ordered.find((x) => !taken.has(x.id) && x.sentAt >= line.at && (quoted ? x.replyTo === line.id : x.replyTo === undefined));
    if (!s) return;
    taken.add(s.id);
    picks.set(line.id, s);
  };
  const reacted = (line: { id: string; at: number }) => (opts.reactions ? ch.reactions.find((x) => x.messageId === line.id && x.at >= line.at) : undefined);
  for (const line of lines) take(line, true);
  for (const line of lines) if (!reacted(line)) take(line, false);
  for (const line of lines) if (reacted(line)) take(line, false);
  return lines.map((line) => {
    const s = picks.get(line.id);
    const r = reacted(line);
    if (s && (!r || changedAt(s) <= r.at)) return { ms: changedAt(s) - line.at, at: changedAt(s), how: 'text' as const, text: finalText(s)!, id: s.id };
    if (r) return { ms: r.at - line.at, at: r.at, how: 'reaction' as const, text: r.emoji };
    return undefined;
  });
}

// ---- Is a PNG a real picture ----

export interface Png {
  width: number;
  height: number;
  /** Red, green, blue, 3 bytes a pixel, row by row. */
  rgb: Uint8Array;
}

const be32 = (b: Uint8Array, i: number): number => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;

/** Decodes an 8-bit PNG that is not interlaced (what a browser screenshot is). Throws on anything else. */
export function readPng(bytes: Uint8Array): Png {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 33 || sig.some((v, i) => bytes[i] !== v)) throw new Error('not a PNG');
  let width = 0;
  let height = 0;
  let type = -1;
  let palette: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  for (let i = 8; i + 8 <= bytes.length; ) {
    const len = be32(bytes, i);
    const name = String.fromCharCode(bytes[i + 4]!, bytes[i + 5]!, bytes[i + 6]!, bytes[i + 7]!);
    const data = bytes.subarray(i + 8, i + 8 + len);
    if (name === 'IHDR') {
      width = be32(data, 0);
      height = be32(data, 4);
      type = data[9]!;
      if (data[8] !== 8 || data[12] !== 0) throw new Error('PNG kind not handled: only 8-bit, not interlaced');
    } else if (name === 'PLTE') palette = data;
    else if (name === 'IDAT') idat.push(data);
    else if (name === 'IEND') break;
    i += 12 + len;
  }
  const bpp = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!bpp || width < 1 || height < 1 || width * height > 40_000_000) throw new Error('PNG header not handled');
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  if (raw.length < (stride + 1) * height) throw new Error('PNG data is cut short');
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? rows[out + x - bpp]! : 0;
      const b = y > 0 ? rows[out + x - stride]! : 0;
      const c = x >= bpp && y > 0 ? rows[out + x - stride - bpp]! : 0;
      let v = raw[src + x]!;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error('PNG row filter not known');
      rows[out + x] = v & 255;
    }
  }
  const rgb = new Uint8Array(width * height * 3);
  for (let p = 0; p < width * height; p++) {
    const s = p * bpp;
    let r: number;
    let g: number;
    let b: number;
    if (type === 2 || type === 6) [r, g, b] = [rows[s]!, rows[s + 1]!, rows[s + 2]!];
    else if (type === 3) {
      const k = rows[s]! * 3;
      [r, g, b] = [palette?.[k] ?? 0, palette?.[k + 1] ?? 0, palette?.[k + 2] ?? 0];
    } else r = g = b = rows[s]!;
    rgb[p * 3] = r;
    rgb[p * 3 + 1] = g;
    rgb[p * 3 + 2] = b;
  }
  return { width, height, rgb };
}

export interface Ink {
  width: number;
  height: number;
  /** Share of the picture that is not its background colour (the most common colour), 0 to 1. */
  ink: number;
  /** Share of side-by-side pixel pairs with a clear step between them: text and shapes have many, an empty or smoothly shaded page has none. */
  edges: number;
}

/** How much is drawn on a PNG. A blank page, white or any one colour, gives 0 and 0. */
export function inkOf(bytes: Uint8Array): Ink {
  const { width, height, rgb } = readPng(bytes);
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 400_000)));
  const seen = new Uint32Array(4096);
  let n = 0;
  let pairs = 0;
  let steps = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 3;
      seen[((rgb[i]! >> 4) << 8) | ((rgb[i + 1]! >> 4) << 4) | (rgb[i + 2]! >> 4)]!++;
      n++;
      if (x + 1 < width) {
        pairs++;
        if (Math.max(Math.abs(rgb[i]! - rgb[i + 3]!), Math.abs(rgb[i + 1]! - rgb[i + 4]!), Math.abs(rgb[i + 2]! - rgb[i + 5]!)) > 32) steps++;
      }
    }
  }
  let most = 0;
  for (const c of seen) if (c > most) most = c;
  return { width, height, ink: n > 0 ? 1 - most / n : 0, edges: pairs > 0 ? steps / pairs : 0 };
}

/** Below either of these a picture counts as blank. An infographic with text is far above both. */
export const DRAWN_MIN = { ink: 0.03, edges: 0.002 } as const;

/** True for a picture with real content: enough of it is not background, and it has edges (text, shapes). */
export function drawn(bytes: Uint8Array): boolean {
  try {
    const k = inkOf(bytes);
    return k.ink >= DRAWN_MIN.ink && k.edges >= DRAWN_MIN.edges;
  } catch {
    return false;
  }
}

// ---- The numbers of a run ----

const secs = (ms: number | undefined): string => (ms === undefined ? '-' : `${(ms / 1000).toFixed(1)}s`);

export class Timings {
  rows: { row: string; first: number | undefined; answers: (number | undefined)[]; total: number; note: string }[] = [];

  /** All times in ms. `first`: his message to the first sign of life. `answers`: each of his lines to its own answer. */
  add(row: string, first: number | undefined, answers: (number | undefined)[], total: number, note = ''): void {
    this.rows.push({ row, first, answers, total, note });
    console.log(`[live] ${this.line(this.rows.at(-1)!)}`);
  }

  private line(r: Timings['rows'][number]): string {
    return `${r.row.padEnd(8)} first sign ${secs(r.first).padStart(7)} | answers ${(r.answers.map(secs).join(', ') || '-').padEnd(24)} | total ${secs(r.total).padStart(7)}${r.note ? ` | ${r.note}` : ''}`;
  }

  table(): string {
    return ['Live timing table (seconds from his message)', ...this.rows.map((r) => this.line(r))].join('\n');
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Waits until `ok()` is true, or gives up after `maxMs`. True when it became true. */
export async function until(ok: () => boolean, maxMs: number, everyMs = 20): Promise<boolean> {
  const end = Date.now() + maxMs;
  while (!ok()) {
    if (Date.now() >= end) return false;
    await sleep(everyMs);
  }
  return true;
}

// ---- What was said beside a delivery ----

/** The app's own Sources line under a web answer: not the brain's words. */
export const isSources = (text: string): boolean => /^Sources:/.test(text.trim());

/**
 * The text messages that stand in the chat at the end, oldest first by when they were first sent,
 * sent in [since, before). A status line that was taken away is not among them. One that was
 * written over with the answer is, at the time the line first went out: that is the time he sees on it.
 */
export function standing(ch: LiveChannel, since = 0, before = Infinity): Shown[] {
  return ch
    .textsShown()
    .filter((s) => s.sentAt >= since && s.sentAt < before && (finalText(s) ?? '').trim() !== '')
    .sort((a, b) => a.sentAt - b.sentAt);
}

/**
 * How many characters of chat text he got beside a delivery, from `since` on: every text message
 * that stands at the end and every caption of a picture or file. The app's Sources line is left out.
 */
export function chatChars(ch: LiveChannel, since = 0, before = Infinity): number {
  const texts = standing(ch, since, before).map((s) => finalText(s)!).filter((t) => !isSources(t));
  const captions = [...ch.photos, ...ch.files].filter((d) => d.at >= since && d.at < before).map((d) => d.caption ?? '');
  return [...texts, ...captions].reduce((n, t) => n + t.trim().length, 0);
}

/**
 * Words that stand in the chat with a time before the job's first file or picture: he reads them
 * as said before the delivery ("the page is there" four minutes before the page). A status line that was
 * taken away is fine; one that was written over with the answer is caught here.
 */
export function saidBeforeResult(ch: LiveChannel, since = 0): Shown[] {
  const resultAt = ch.resultAt(since);
  return resultAt === undefined ? [] : standing(ch, since, resultAt).filter((s) => !isSources(finalText(s)!));
}

/**
 * The chat as lines for a judging model, in the order things reached the screen: "owner: ..." for
 * his lines, "jigri: ..." for each standing text message (at the time it last changed), and
 * "note: ..." for a picture or file arriving. `his` are the messages he sent, with their times.
 * `notes` are further facts for the judge, each put at its time.
 */
export function transcript(ch: LiveChannel, his: { text: string; at: number }[], since = 0, notes: { text: string; at: number }[] = []): string[] {
  const rows: { at: number; line: string }[] = his.filter((h) => h.at >= since).map((h) => ({ at: h.at, line: `owner: ${h.text}` }));
  for (const n of notes) rows.push({ at: n.at, line: `note: ${n.text}` });
  for (const s of standing(ch, since)) if (!isSources(finalText(s)!)) rows.push({ at: changedAt(s), line: `jigri: ${finalText(s)!.replace(/\s*\n\s*/g, ' / ')}` });
  for (const f of ch.files) if (f.at >= since) rows.push({ at: f.at, line: `note: a file reached him here: ${f.name}${f.caption ? `, with the caption "${f.caption}"` : ''}` });
  for (const p of ch.photos) if (p.at >= since) rows.push({ at: p.at, line: `note: a picture reached him here${p.caption ? `, with the caption "${p.caption}"` : ''}` });
  return rows.sort((a, b) => a.at - b.at).map((r) => r.line);
}
