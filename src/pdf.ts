import { pathToFileURL } from 'node:url';
import { constants, inflateSync } from 'node:zlib';
import { HTML_MAX, MOTION, NoBrowser, POLICY, TooBig, VIRTUAL_MS, browserOnce, findBrowser, lockedArgs, pageKind, type Motion, type PageKind } from './picture.js';

/**
 * Hands: prints a page the model wrote to an A4 PDF, with the browser the PC already has and the
 * same lock a picture is drawn under (picture.ts): the same flags, the same policy, the same working
 * folder, the same queue. No network, no scripts, nothing fetched, no shell.
 *
 * A picture is a screenshot of a sandboxed frame inside a fixed page. A print cannot be: a frame is
 * printed as one box, cut straight through its lines at every page end. So the model's page has to be
 * the page that is printed, and it is handed to the browser as a web archive (MHTML) that holds that
 * one page and nothing else. The browser opens every archive as a sandboxed document:
 * - no script runs, with or without the policy;
 * - nothing that is not in the archive is loaded;
 * - the page cannot send the browser on to another address or to a file on the PC. (Measured: the same
 *   page as a plain .html file with a refresh line in it was printed as the file that line pointed to.)
 * The picture's own policy still stands in front of everything the model wrote.
 *
 * What comes out is read before it is handed on (a small reader of the browser's own PDF, below): its pages
 * are counted, it has to be on A4 and not cut off at the right, and every link in it is taken out, so
 * nothing in a PDF the app sends can be tapped (choice 22), as nothing in a picture can.
 */

export const PDF_MAX = { pages: 20, bytes: 10 * 1024 * 1024 } as const;

/** Prints the page and returns the PDF bytes. `title` is what a PDF reader shows as the document's name. */
export type Printer = (html: string, title?: string, signal?: AbortSignal) => Promise<Uint8Array>;

/** The print came out with nothing on its pages. It is never sent. */
export class BlankPdf extends Error {
  constructor() {
    super('the PDF came out empty: nothing of the page shows in print');
  }
}

/** The print is over a limit: too many pages (`pages`) or too big a file (`bytes`). It is never sent. */
export class PdfTooBig extends Error {
  constructor(
    readonly why: 'pages' | 'bytes',
    readonly pages: number,
    readonly bytes: number,
  ) {
    super(`the PDF is over the limit: ${why}`);
  }
}

/** The print is not on A4 sheets (the page's own @page rule asked for another size). It is never sent. */
export class PdfNotA4 extends Error {
  constructor() {
    super('the PDF is not on A4 sheets');
  }
}

/** The page is laid out wider than the sheet can take, even shrunk as far as the browser shrinks: its right side is cut off. It is never sent. */
export class PdfCut extends Error {
  constructor() {
    super('the page is wider than the sheet: its right side is cut off');
  }
}

/** The bytes could not be read well enough to be sure they hold no link. They are never sent. */
export class PdfUnread extends Error {
  constructor(why: string) {
    super(`the PDF could not be read: ${why}`);
  }
}

/**
 * What the app puts in front of the model's page for a print. A4 with a margin unless the page's own
 * @page rule says otherwise (the browser's own default is US Letter; a print that is not A4 is refused
 * afterwards), and backgrounds printed as drawn.
 */
const PRINT_CSS = '@page{size:A4;margin:14mm}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}';

/**
 * LB1: a sheet is narrower than a picture's canvas (about 690 px inside the margins against 1080), and what does
 * not fit is cut off at the right. So by default nothing is wider than the sheet: a box, a table, an image or a
 * drawing given a fixed width keeps to the width there is, a long word or address breaks, and a line of code
 * wraps. The rules weigh nothing (:where), so any rule of the page's own on the same thing wins.
 * A word breaks only where it would otherwise stick out (break-word), not anywhere: with "anywhere" a table
 * that fits squeezes its short columns and prints "Featu / re" (measured).
 */
const FIT_CSS =
  ':where(html,body,div,main,section,article,header,footer,aside,nav,figure,table,pre,img,svg,canvas,video,ul,ol,dl,p,blockquote,h1,h2,h3,h4,h5,h6){max-width:100%}:where(html){overflow-wrap:break-word}:where(pre){white-space:pre-wrap}' +
  // Fourth PC run: a day's heading bar was split over two sheets. A heading, a table row, a list item and a figure stay whole
  // and a heading stays with what follows it. :where() has no weight, so the page's own rules still win.
  ':where(h1,h2,h3,h4,h5,h6,header,tr,li,figure,img,svg){break-inside:avoid}:where(h1,h2,h3,h4,h5,h6,header){break-after:avoid}';

const esc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The page as it is printed: the app's own head first (the policy, the title, the print defaults, the
 * motion style), then the model's page as it was written. The model's markup is never patched or
 * searched, and nothing in it can move or undo what stands before it: its own doctype, <html> and <head>
 * tags are taken as part of the page already open. The title comes first, so it is the document's title
 * whatever the page names itself; without one the browser would write the working folder's path into the PDF.
 */
export function wrapPrint(html: string, title = '', motion: Motion = 'end'): string {
  return `<!doctype html><html><head><meta charset="utf-8">${POLICY}<title>${esc(title)}</title><style>${PRINT_CSS}${FIT_CSS}${MOTION[motion]}</style>${html}`;
}

const BOUNDARY = '----MultipartBoundary--jigriPrintPageJigriPrintPageJigriPrintPage----';
/** The archive's page has to have an address. This one is the page's own and leads nowhere. */
const PAGE_URL = 'https://page.invalid/';

/**
 * The page as a web archive of one part. The part is base64, so nothing the model wrote can end the
 * part, start another one or pass for a header. Written the way the browser writes its own archives.
 */
export function archive(page: string): string {
  const body = Buffer.from(page, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    'From: <Saved by Blink>',
    `Snapshot-Content-Location: ${PAGE_URL}`,
    'Subject: page',
    'MIME-Version: 1.0',
    'Content-Type: multipart/related;',
    '\ttype="text/html";',
    `\tboundary="${BOUNDARY}"`,
    '',
    '',
    `--${BOUNDARY}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    `Content-Location: ${PAGE_URL}`,
    '',
    body,
    `--${BOUNDARY}--`,
    '',
  ].join('\r\n');
}

/** The arguments the browser is started with for a print: the picture's lock, then what a print needs. */
export function printArgs(pagePath: string, pdfPath: string, profileDir: string): string[] {
  return [
    ...lockedArgs(profileDir),
    // No date, title, address or page number in the margins. The second is the name older browsers know; a flag a browser does not know is passed over.
    '--no-pdf-header-footer',
    '--print-to-pdf-no-header',
    `--virtual-time-budget=${VIRTUAL_MS}`,
    `--print-to-pdf=${pdfPath}`,
    pathToFileURL(pagePath).href,
  ];
}

/** What a PDF holds, read from its bytes without opening it. */
export interface PdfSeen {
  /** How many pages. 0 when the bytes are not a PDF. */
  pages: number;
  /** Something is drawn on some page (a blank page has an empty drawing list). */
  drawn: boolean;
  /** It holds letters or images, not only boxes and colours. */
  marks: boolean;
  /** Every page is A4, upright or on its side. Anything else is refused (choice 14, LB3). */
  a4: boolean;
}

// ---------------------------------------------------------------------------------------------
// A small reader for the PDF the browser writes
// ---------------------------------------------------------------------------------------------

/** Where one entry of a dictionary stands in the bytes: its key, and its value from `from` up to `to`. */
interface Entry {
  key: number;
  from: number;
  to: number;
}
/** One dictionary: where it stands (`<<` at `from`, `>>` ends at `to`) and its entries by name. */
interface Dict {
  from: number;
  to: number;
  entries: Map<string, Entry>;
  /** The number of the object this is, when it is one. */
  num?: number;
  /** Where the packed content behind it starts, and how long it is. */
  stream?: { from: number; length: number };
}
interface PdfRead {
  s: string;
  /** Every dictionary in the file, nested ones too, in the order they stand. */
  dicts: Dict[];
  objs: Map<number, Dict>;
  /** Every name written anywhere outside a string and outside packed content. */
  names: Set<string>;
  trailer: Dict | undefined;
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%'].map((c) => c.charCodeAt(0)));
const DEEP = 200;

/**
 * Reads the file the way a PDF reader does, as far as dictionaries go: strings are stepped over as strings
 * (with their escapes and brackets) and packed content by its length, so words of the page that stand in
 * the file as text (an image's alt text, the page's language, a link's address) are never taken for a part
 * of the file's own structure. The browser writes every object in plain text and packs only content, so
 * nothing more is needed. Throws when the bytes do not read as that.
 */
function readPdf(pdf: Uint8Array): PdfRead {
  const s = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString('latin1');
  const n = s.length;
  const out: PdfRead = { s, dicts: [], objs: new Map(), names: new Set(), trailer: undefined };
  const bad = (why: string, at: number): never => {
    throw new PdfUnread(`${why} at ${at}`);
  };
  const skip = (i: number): number => {
    for (;;) {
      while (i < n && WS.has(s.charCodeAt(i))) i++;
      if (s[i] !== '%') return i;
      while (i < n && s[i] !== '\n' && s[i] !== '\r') i++;
    }
  };
  /** The end of a run of plain characters: a number, a name's letters, a word such as obj or R. */
  const word = (i: number): number => {
    while (i < n && !WS.has(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) i++;
    return i;
  };
  const name = (from: number, to: number): string => s.slice(from, to).replace(/#([0-9a-fA-F]{2})/g, (_all, h: string) => String.fromCharCode(parseInt(h, 16)));
  /** Reads one value that starts at `i`; returns where it ends. */
  const value = (i: number, depth: number): number => {
    if (depth > DEEP) bad('nested too deep', i);
    const c = s[i];
    if (c === '<' && s[i + 1] === '<') {
      const d: Dict = { from: i, to: i, entries: new Map() };
      out.dicts.push(d);
      i = skip(i + 2);
      while (!(s[i] === '>' && s[i + 1] === '>')) {
        if (s[i] !== '/') bad('a dictionary key is not a name', i);
        const key = i;
        const keyEnd = word(i + 1);
        const k = name(key + 1, keyEnd);
        out.names.add(k);
        const from = skip(keyEnd);
        const to = value(from, depth + 1);
        // The first of two entries of one name is the one kept; both are known by their place.
        d.entries.set(d.entries.has(k) ? `${k}\u0000${key}` : k, { key, from, to });
        i = skip(to);
        if (i >= n) bad('a dictionary does not end', d.from);
      }
      d.to = i + 2;
      return d.to;
    }
    if (c === '[') {
      i = skip(i + 1);
      while (s[i] !== ']') {
        if (i >= n) bad('a list does not end', i);
        i = skip(value(i, depth + 1));
      }
      return i + 1;
    }
    if (c === '(') {
      let open = 1;
      for (i++; i < n; i++) {
        const ch = s[i];
        if (ch === '\\') i++;
        else if (ch === '(') open++;
        else if (ch === ')' && --open === 0) return i + 1;
      }
      return bad('a string does not end', i);
    }
    if (c === '<') {
      const end = s.indexOf('>', i);
      if (end < 0) bad('a string does not end', i);
      return end + 1;
    }
    if (c === '/') {
      const end = word(i + 1);
      out.names.add(name(i + 1, end));
      return end;
    }
    const end = word(i);
    if (end === i) bad('unexpected character', i);
    // "12 0 R" is one value: a pointer to object 12.
    if (/^\d+$/.test(s.slice(i, end))) {
      const m = /^[\s]+\d+[\s]+R(?![^\s()<>[\]{}/%])/.exec(s.slice(end, end + 40));
      if (m) return end + m[0].length;
    }
    return end;
  };
  let i = skip(0);
  let lastWord = '';
  let num: number | undefined;
  const nums: number[] = [];
  while (i < n) {
    const c = s[i]!;
    if (c === '<' && s[i + 1] === '<') {
      const at = out.dicts.length;
      i = value(i, 0);
      const d = out.dicts[at]!;
      if (lastWord === 'trailer') out.trailer = d;
      if (num !== undefined) {
        d.num = num;
        out.objs.set(num, d);
      }
      // Packed content follows its dictionary: stepped over by the length the dictionary gives, never searched through.
      const after = skip(i);
      if (s.startsWith('stream', after)) {
        let from = after + 6;
        if (s[from] === '\r') from++;
        if (s[from] === '\n') from++;
        const len = d.entries.get('Length');
        const length = len && /^\d+$/.test(s.slice(len.from, len.to)) ? Number(s.slice(len.from, len.to)) : -1;
        let end = length >= 0 ? from + length : -1;
        if (end < 0 || end > n || !s.startsWith('endstream', skip(end))) end = s.indexOf('endstream', from);
        if (end < 0) bad('packed content does not end', from);
        d.stream = { from, length: end - from };
        i = skip(end) + 9;
      }
      num = undefined;
      lastWord = '';
    } else if (c === '[' || c === '(' || c === '<' || c === '/') {
      i = value(i, 0);
      num = undefined;
      lastWord = '';
    } else if (DELIM.has(c.charCodeAt(0))) {
      i++;
    } else {
      const end = word(i);
      lastWord = s.slice(i, end);
      // "12 0 obj": what follows is object 12.
      num = lastWord === 'obj' && nums.length >= 2 ? nums.at(-2) : undefined;
      if (/^\d+$/.test(lastWord)) nums.push(Number(lastWord));
      else nums.length = 0;
      i = end;
    }
    i = skip(i);
  }
  return out;
}

const raw = (r: PdfRead, e: Entry | undefined): string => (e ? r.s.slice(e.from, e.to) : '');
/** The name an entry holds ("/Page" gives "Page"), or ''. */
const named = (r: PdfRead, d: Dict, key: string): string => /^\/([^\s()<>[\]{}/%]+)$/.exec(raw(r, d.entries.get(key)))?.[1] ?? '';
/** The dictionary an entry points to, or holds itself. */
function target(r: PdfRead, d: Dict | undefined, key: string): Dict | undefined {
  const e = d?.entries.get(key);
  if (!e) return undefined;
  const ref = /^(\d+)\s+\d+\s+R$/.exec(raw(r, e));
  if (ref) return r.objs.get(Number(ref[1]));
  return r.dicts.find((x) => x.from === e.from);
}

/** The list of pages a reader goes by: the one the file's own root names, or the only one there is. */
function pageTree(r: PdfRead): Dict | undefined {
  const viaRoot = target(r, target(r, r.trailer, 'Root'), 'Pages');
  if (viaRoot) return viaRoot;
  const tops = r.dicts.filter((d) => named(r, d, 'Type') === 'Pages' && !d.entries.has('Parent'));
  return tops.length === 1 ? tops[0] : undefined;
}

/**
 * Reads what the browser wrote. The number of pages is the one the PDF's own list of pages gives (/Count),
 * which is what every reader shows (LB2: counting everything that looks like a page took a link to
 * ".../Type/Page" for a page). Where that cannot be read the page objects are counted, and where the file
 * does not read as the browser writes it, everything that looks like a page is counted as before: that can
 * only come out higher than it is, never lower, so nothing over the limit gets through.
 */
export function pdfSeen(pdf: Uint8Array): PdfSeen {
  if (!(pdf[0] === 0x25 && pdf[1] === 0x50 && pdf[2] === 0x44 && pdf[3] === 0x46)) return { pages: 0, drawn: false, marks: false, a4: false };
  let r: PdfRead;
  try {
    r = readPdf(pdf);
  } catch {
    return pdfSeenLoosely(pdf);
  }
  const sheets = r.dicts.filter((d) => named(r, d, 'Type') === 'Page');
  const count = raw(r, pageTree(r)?.entries.get('Count'));
  const pages = /^\d+$/.test(count) && Number(count) > 0 ? Number(count) : sheets.length;
  const boxes = r.dicts
    .map((d) => /^\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]$/.exec(raw(r, d.entries.get('MediaBox'))) ?? (d.entries.has('MediaBox') ? ['', '0', '0'] : undefined))
    .filter((m) => m !== undefined)
    .map((m) => [Number(m[1]), Number(m[2])].sort((a, b) => a - b));
  const drawn = r.dicts.some((d) => /^[1-9]\d*$/.test(raw(r, d.entries.get('Length'))));
  const marks = r.dicts.some((d) => named(r, d, 'Type') === 'Font' || named(r, d, 'Subtype') === 'Image');
  return { pages, drawn, marks, a4: isA4(boxes) };
}

// A4 is 595 x 842 points.
const isA4 = (boxes: number[][]): boolean => boxes.length > 0 && boxes.every(([w, h]) => Math.abs(w! - 595) <= 2 && Math.abs(h! - 842) <= 2);

/** The count for bytes that do not read as the browser writes them: everything that looks like a page. */
function pdfSeenLoosely(pdf: Uint8Array): PdfSeen {
  const s = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString('latin1');
  const pages = s.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  const boxes = [...s.matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])].sort((a, b) => a - b));
  return { pages, drawn: /\/Length\s+[1-9]/.test(s), marks: /\/Type\s*\/Font\b|\/Subtype\s*\/Image\b/.test(s), a4: isA4(boxes) };
}

/** What a link or an action of any kind is written with. None of these may stand in a PDF that is sent. */
const LIVE = ['Annots', 'URI', 'Launch', 'GoToR', 'GoToE', 'JavaScript', 'JS', 'SubmitForm', 'ImportData', 'OpenAction'];

/**
 * LA1 (choice 22): the same PDF with nothing in it that can be tapped. The browser turns every link of the
 * page into a live one, whatever it points to (a web address, a file share, a script), also one laid
 * unseen over the whole sheet; a picture of the same page has none. So, whatever the page held:
 * - no page has a list of links (/Annots) any more;
 * - every link is left without what it does and where it leads (/A, /Dest and the like);
 * - the file's own start actions and its list of named places are taken out.
 * Each is overwritten with spaces where it stands, so nothing else in the file moves and it stays a
 * valid PDF. An address printed as words on the page is untouched: it is text, not a link.
 * The result is read once more: when anything of a link is still in it, it is not handed on (PdfUnread).
 */
export function unlinked(pdf: Uint8Array): Uint8Array {
  const r = readPdf(pdf);
  const out = Buffer.from(pdf);
  let changed = false;
  const blank = (from: number, to: number): void => {
    if (to > from) (out.fill(0x20, from, to), (changed = true));
  };
  const drop = (d: Dict, keys: string[]): void => {
    for (const [k, e] of d.entries) if (keys.includes(k.split('\u0000')[0]!)) blank(e.key, e.to);
  };
  const inside = (d: Dict | undefined): void => {
    if (d) blank(d.from + 2, d.to - 2);
  };
  for (const d of r.dicts) {
    const type = named(r, d, 'Type');
    drop(d, ['Annots', 'OpenAction']);
    if (type === 'Annot' || d.entries.has('Rect') || named(r, d, 'Subtype') === 'Link') drop(d, ['A', 'AA', 'PA', 'Dest']);
    if (type === 'Catalog') {
      const dests = target(r, d, 'Dests');
      if (dests && dests.from !== d.from) inside(dests);
      drop(d, ['AA', 'Names', 'Dests', 'URI']);
    }
    // An action wherever it stands: what it would do is gone.
    if (type === 'Action' || LIVE.includes(named(r, d, 'S')) || d.entries.has('URI') || d.entries.has('JS')) inside(d);
  }
  if (!changed) return pdf;
  const left = [...readPdf(out).names].filter((k) => LIVE.includes(k));
  if (left.length > 0) throw new PdfUnread(`a link is still in it (${left.join(', ')})`);
  return new Uint8Array(out);
}

/** How far the browser shrinks a page that is laid out wider than its sheet. Wider than that is cut off. (Measured: Chromium 158.) */
const SHRINK_MAX = 1.5;

/**
 * LB1: how much the browser shrank the page to get its width on the sheet: 1 for a page that fits, up to
 * SHRINK_MAX for one laid out that much wider. Read from a page's drawing, where the browser writes the scale it
 * draws at: first points per dot of the printer, then, for everything on the page that has no transform of its
 * own, dots per pixel of the page; unshrunk, a pixel of the page is three quarters of a point.
 * That second scale is known by where it puts its corner: on the left edge of the sheet's own content box, which
 * the drawing names first. Something the page itself scales stands elsewhere, or is smaller than the rest: the
 * largest scale at that edge is taken, so a page is only ever judged less shrunk than it is, never more.
 * Undefined when it cannot be read (a sheet with one image and nothing else): then the page is not judged.
 */
export function pdfShrink(pdf: Uint8Array): number | undefined {
  let r: PdfRead;
  try {
    r = readPdf(pdf);
  } catch {
    return undefined;
  }
  for (const page of r.dicts.filter((d) => named(r, d, 'Type') === 'Page').slice(0, 5)) {
    const content = target(r, page, 'Contents');
    if (!content?.stream || named(r, content, 'Filter') !== 'FlateDecode') continue;
    let drawing: string;
    try {
      // The start of the drawing is enough; a cut-off end is not an error.
      const packed = Buffer.from(pdf.buffer, pdf.byteOffset + content.stream.from, Math.min(content.stream.length, 64 * 1024));
      drawing = inflateSync(packed, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: 8 * 1024 * 1024 }).toString('latin1');
    } catch {
      continue;
    }
    const head = /^\s*([\d.]+) 0 0 -([\d.]+) 0 [\d.]+ cm\s+q\s+(-?[\d.]+) -?[\d.]+ [\d.]+ [\d.]+ re\b/.exec(drawing);
    if (!head || head[1] !== head[2]) continue;
    const left = Number(head[3]);
    let scale = 0;
    for (const m of drawing.matchAll(/\bq\s+([\d.]+) 0 0 ([\d.]+) (-?[\d.]+) -?[\d.]+ cm\b/g)) if (m[1] === m[2] && Math.abs(Number(m[3]) - left) < 0.02) scale = Math.max(scale, Number(m[1]));
    const shrink = scale > 0 ? 0.75 / (Number(head[1]) * scale) : 0;
    if (shrink > 0.5 && shrink < 4) return shrink;
  }
  return undefined;
}

/**
 * How many pages the PDF has. Throws when it may not go out as it is: over a limit (PdfTooBig), not on A4
 * sheets (PdfNotA4), or cut off at the right (PdfCut). Such a file is never sent.
 */
export function pdfFits(pdf: Uint8Array): number {
  const { pages, a4 } = pdfSeen(pdf);
  if (pages === 0) throw new Error('the browser made no PDF');
  if (pdf.length > PDF_MAX.bytes) throw new PdfTooBig('bytes', pages, pdf.length);
  if (pages > PDF_MAX.pages) throw new PdfTooBig('pages', pages, pdf.length);
  if (!a4) throw new PdfNotA4();
  // Shrunk as far as the browser goes: the page was laid out at least that much wider than the sheet, and what is beyond is not on it.
  if ((pdfShrink(pdf) ?? 1) >= SHRINK_MAX - 0.005) throw new PdfCut();
  return pages;
}

/**
 * Prints once with animations shown finished, as a picture is drawn. A second print is made in two cases:
 * - a moving page whose print holds no letter and no image (an endless animation that ends where it is
 *   invisible) is printed with motion off, and the fuller of the two is kept;
 * - a page with words or images whose print holds nothing at all is printed once more as it is.
 * A print with nothing on its pages is refused with BlankPdf, so it is never sent.
 */
export async function printBest(print: (motion: Motion) => Promise<Uint8Array>, page: PageKind = {}): Promise<Uint8Array> {
  let pdf = await print('end');
  let seen = pdfSeen(pdf);
  if (page.content && !seen.marks && (page.moving || !seen.drawn)) {
    const second = await print(page.moving ? 'off' : 'end');
    const seen2 = pdfSeen(second);
    if (seen2.marks || (seen2.drawn && !seen.drawn)) [pdf, seen] = [second, seen2];
  }
  if (!seen.drawn) throw new BlankPdf();
  return pdf;
}

/**
 * Prints the page with the PC's own browser and returns the PDF bytes. Everything written to disk is removed again.
 * A file over the size limit is not read at all.
 */
export function browserPrinter(bin: string | undefined = findBrowser()): Printer {
  return async (html, title, signal) => {
    if (!bin) throw new NoBrowser();
    if (html.length > HTML_MAX) throw new Error('the page is too long to print');
    const once = async (motion: Motion): Promise<Uint8Array> => {
      let pdf: Uint8Array | undefined;
      try {
        pdf = await browserOnce(bin, { name: 'page.mhtml', text: archive(wrapPrint(html, title, motion)) }, 'page.pdf', printArgs, signal, PDF_MAX.bytes);
      } catch (e) {
        if (e instanceof TooBig) throw new PdfTooBig('bytes', 0, e.bytes);
        throw e;
      }
      if (!pdf || pdfSeen(pdf).pages === 0) throw new Error('the browser made no PDF');
      return pdf;
    };
    // What is handed on has no live link in it (LA1).
    return unlinked(await printBest(once, pageKind(html)));
  };
}
