import { constants, inflateRawSync } from 'node:zlib';

/**
 * Word, Excel and PowerPoint files as plain text (his choice of 15 Dec: "any kind of file"). A .docx, .xlsx or .pptx is a zip of XML
 * parts, so what is written in it can be read here without a library and without Office: nothing in the file is run (no macro, no
 * formula, no link), pictures in it are counted and not read. What comes out is outside text like any file's, never his words.
 */

const MB = 1024 * 1024;
/** One part of the file unpacked, and all parts of one file together. Of a longer part the start is read; one that hides its size is not (a "zip bomb"). */
const PART_MAX = 12 * MB;
const ALL_MAX = 24 * MB;
/** The text given on is cut here, and says so. */
export const OFFICE_TEXT_MAX = 180_000;

export type OfficeKind = 'Word' | 'Excel' | 'PowerPoint';
export interface OfficeText {
  kind: OfficeKind;
  text: string;
}

interface Entry {
  method: number;
  packed: number;
  size: number;
  at: number;
}

/** The parts of a zip by name, read through its list at the end. Undefined when it is no plain zip (locked, zip64, broken). */
class Zip {
  private left = ALL_MAX;
  /** A part was longer than PART_MAX: only its start was read. */
  cut = false;
  private constructor(
    private b: Buffer,
    readonly parts: ReadonlyMap<string, Entry>,
  ) {}

  static open(bytes: Uint8Array): Zip | undefined {
    const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = -1;
    for (let i = b.length - 22; i >= 0 && i >= b.length - 22 - 65_535; i--) {
      if (b.readUInt32LE(i) === 0x06054b50) {
        end = i;
        break;
      }
    }
    if (end < 0) return undefined;
    const count = b.readUInt16LE(end + 10);
    let i = b.readUInt32LE(end + 16);
    const parts = new Map<string, Entry>();
    for (let n = 0; n < count; n++) {
      if (i + 46 > b.length || b.readUInt32LE(i) !== 0x02014b50) return undefined;
      const [names, extra, note] = [b.readUInt16LE(i + 28), b.readUInt16LE(i + 30), b.readUInt16LE(i + 32)];
      const name = b.toString('utf8', i + 46, i + 46 + names);
      // Bit 0: the part is locked with a password.
      if ((b.readUInt16LE(i + 8) & 1) === 0) parts.set(name, { method: b.readUInt16LE(i + 10), packed: b.readUInt32LE(i + 20), size: b.readUInt32LE(i + 24), at: b.readUInt32LE(i + 42) });
      i += 46 + names + extra + note;
    }
    return new Zip(b, parts);
  }

  /** A part as text, or '' when it is not there. Throws when it is broken or unpacks to too much. */
  read(name: string): string {
    const e = this.parts.get(name);
    if (!e) return '';
    if (e.at + 30 > this.b.length || this.b.readUInt32LE(e.at) !== 0x04034b50) throw new Error('broken zip');
    const from = e.at + 30 + this.b.readUInt16LE(e.at + 26) + this.b.readUInt16LE(e.at + 28);
    let packed = this.b.subarray(from, from + e.packed);
    const max = Math.min(PART_MAX, this.left);
    if (max <= 0) throw new Error('unpacks to too much');
    if (e.method !== 0 && e.method !== 8) throw new Error('unknown packing');
    const long = e.size > max;
    if (long) {
      this.cut = true;
      packed = packed.subarray(0, Math.floor((packed.length * max * 0.8) / e.size));
    }
    // SYNC_FLUSH: the start of a packed part is given back as far as it goes. More than `max` out of it throws.
    const out = e.method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: max, ...(long ? { finishFlush: constants.Z_SYNC_FLUSH } : {}) });
    this.left -= out.length;
    return out.toString('utf8').replace(/^\uFEFF/, '');
  }
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string): string =>
  s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()]!;
    const n = hex ? parseInt(hex, 16) : Number(dec);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : all;
  });

interface Tag {
  /** Name without its prefix: "w:tab" is "tab". */
  name: string;
  open: boolean;
  close: boolean;
  attrs: string;
}

/** Walks the tags and the words of an XML part in order. `on` gives false to stop. No entity of the file's own is ever expanded. */
function walk(xml: string, on: (tag: Tag | undefined, words: string) => boolean | void): void {
  const re = /<(\/?)(?:[\w.-]+:)?([\w.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>|<!--[\s\S]*?-->|<[?!][^>]*>|([^<]+)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    if (m[5] !== undefined) {
      if (on(undefined, m[5]) === false) return;
    } else if (m[2] !== undefined && on({ name: m[2], open: m[1] === '', close: m[1] === '/' || m[4] === '/', attrs: m[3] ?? '' }, '') === false) return;
  }
}

const attr = (attrs: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? unescape(m[1] ?? m[2] ?? '') : undefined;
};

const GOES_ON = '[The file goes on from here. Only this much of it was read.]';

/** Lines up to OFFICE_TEXT_MAX characters. */
class Page {
  private out: string[] = [];
  private size = 0;
  full = false;
  /** The name of a part, with an empty line above it. */
  title(name: string): void {
    this.add('');
    this.add(`[${name}]`);
  }
  add(line: string): void {
    if (this.full) return;
    // One empty line at most between two others.
    if (line.trim() === '' && (this.out.at(-1) ?? '').trim() === '') return;
    if (this.size + line.length + 1 > OFFICE_TEXT_MAX) {
      this.out.push(line.slice(0, Math.max(0, OFFICE_TEXT_MAX - this.size)));
      this.goesOn();
      return;
    }
    this.size += line.length + 1;
    this.out.push(line.trimEnd());
  }
  /** Something after this was not read: said once. */
  goesOn(): void {
    if (!this.full) this.out.push(GOES_ON);
    this.full = true;
  }
  text(): string {
    return this.out.join('\n').trim();
  }
}

/** The paragraphs and tables of a Word part, or of a PowerPoint slide: both write words in "t" inside paragraphs "p", tables in "tr" and "tc". */
function flow(xml: string, page: Page): void {
  let line = '';
  let words = false;
  let cells: string[] | undefined;
  let cell = '';
  let depth = 0;
  let bullet = false;
  /** Inside a part that is there twice (a text box for older programs) or that was moved away. */
  let skip = 0;
  let number = false;
  const end = (): void => {
    if (depth > 0) cell += (cell && line.trim() ? ' / ' : '') + line.trim();
    else page.add((bullet && line.trim() ? '- ' : '') + line);
    line = '';
    bullet = false;
  };
  walk(xml, (tag, text) => {
    if (!tag) {
      if (words && skip === 0 && !number) line += unescape(text);
      return !page.full;
    }
    const { name, open, close } = tag;
    if (name === 'Fallback' || name === 'moveFrom') skip += open && !close ? 1 : close && !open ? -1 : 0;
    // The slide's own number is a field, not something written on it.
    if (name === 'fld') number = open && !close && attr(tag.attrs, 'type') === 'slidenum';
    if (skip > 0) return !page.full;
    if (name === 't') words = open && !close;
    else if (name === 'tab' && open && /^\s*$/.test(tag.attrs)) line += '\t';
    else if ((name === 'br' || name === 'cr') && open) line += depth > 0 ? ' ' : '\n';
    else if (name === 'numPr' && open) bullet = true;
    else if (name === 'p' && close) end();
    else if (name === 'tbl') depth += open && !close ? 1 : close && !open ? -1 : 0;
    else if (name === 'tr' && open && !close && depth === 1) cells = [];
    else if (name === 'tc' && close && depth === 1) {
      cells?.push(cell);
      cell = '';
    } else if (name === 'tr' && close && depth === 1) {
      page.add((cells ?? []).join(' | '));
      cells = undefined;
    }
    return !page.full;
  });
  if (line.trim()) end();
}

/** rId to part name, from the ".rels" part beside `part`. */
function rels(zip: Zip, part: string): Map<string, { target: string; type: string }> {
  const cut = part.lastIndexOf('/');
  const dir = part.slice(0, cut + 1);
  const out = new Map<string, { target: string; type: string }>();
  walk(zip.read(`${dir}_rels/${part.slice(cut + 1)}.rels`), (tag) => {
    if (tag?.name !== 'Relationship' || !tag.open) return;
    const [id, target] = [attr(tag.attrs, 'Id'), attr(tag.attrs, 'Target')];
    if (!id || !target || attr(tag.attrs, 'TargetMode') === 'External') return;
    const steps: string[] = [];
    for (const s of (target.startsWith('/') ? target.slice(1) : dir + target).split('/')) {
      if (s === '..') steps.pop();
      else if (s !== '.') steps.push(s);
    }
    out.set(id, { target: steps.join('/'), type: attr(tag.attrs, 'Type') ?? '' });
  });
  return out;
}

function word(zip: Zip, main: string, page: Page): void {
  flow(zip.read(main), page);
  const more = [...rels(zip, main).values()];
  for (const [type, title] of [['header', 'Header'], ['footer', 'Footer'], ['footnotes', 'Footnotes'], ['comments', 'Comments']] as const) {
    const seen = new Set<string>();
    for (const r of more) {
      if (!r.type.endsWith(`/${type}`)) continue;
      const part = new Page();
      flow(zip.read(r.target), part);
      if (part.text()) seen.add(part.text());
    }
    if (seen.size > 0) page.title(title);
    for (const t of seen) page.add(t);
  }
}

function slides(zip: Zip, main: string, page: Page): void {
  const parts = rels(zip, main);
  let n = 0;
  walk(zip.read(main), (tag) => {
    if (tag?.name !== 'sldId' || !tag.open) return !page.full;
    const part = parts.get(attr(tag.attrs, 'r:id') ?? '')?.target;
    if (!part) return;
    const xml = zip.read(part);
    n++;
    page.title(`Slide ${n}${/<(?:\w+:)?sld\b[^>]*\bshow="0"/.test(xml) ? ', hidden' : ''}`);
    flow(xml, page);
    for (const r of rels(zip, part).values()) {
      if (!r.type.endsWith('/notesSlide')) continue;
      const notes = new Page();
      flow(zip.read(r.target), notes);
      // The notes page repeats the slide's number as its last line.
      const said = notes.text().replace(/\n?\d+$/, '').trim();
      if (said) page.add(`Notes: ${said}`);
    }
    return !page.full;
  });
}

type Look = 'date' | 'time' | 'percent' | undefined;
/** What kind of number a cell's format shows: a date is kept in Excel as a count of days. */
function looks(zip: Zip, part: string | undefined): Look[] {
  const own = new Map<number, string>();
  const out: Look[] = [];
  let inCells = false;
  if (!part) return out;
  walk(zip.read(part), (tag) => {
    if (!tag?.open && tag?.name !== 'cellXfs') return;
    if (tag.name === 'numFmt') own.set(Number(attr(tag.attrs, 'numFmtId')), attr(tag.attrs, 'formatCode') ?? '');
    else if (tag.name === 'cellXfs') inCells = tag.open && !tag.close;
    else if (tag.name === 'xf' && inCells) {
      const id = Number(attr(tag.attrs, 'numFmtId') ?? 0);
      const code = (own.get(id) ?? '').replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]/gi, '');
      const built: Look = (id >= 14 && id <= 17) || id === 22 ? 'date' : (id >= 18 && id <= 21) || (id >= 45 && id <= 47) ? 'time' : id === 9 || id === 10 ? 'percent' : undefined;
      out.push(built ?? (/%/.test(code) ? 'percent' : /[yd]/i.test(code) ? 'date' : /[hs]/i.test(code) ? 'time' : undefined));
    }
  });
  return out;
}

function shown(raw: string, look: Look, from1904: boolean): string {
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n)) return raw;
  if (look === 'percent') return `${Number((n * 100).toFixed(4))}%`;
  if ((look === 'date' || look === 'time') && n >= 0 && n < 2_958_466) {
    // Day 60 of the 1900 count is 29 Feb 1900, a day that never was; days after it are one off.
    const days = from1904 ? n + 1462 : n < 60 ? n + 1 : n;
    const iso = new Date(Math.round((days - 25_569) * 86_400) * 1000).toISOString();
    const clock = iso.slice(11, 19).replace(/:00$/, '');
    if (look === 'time' && n < 1) return clock;
    return n % 1 === 0 ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${clock}`;
  }
  // 0.1 + 0.2 is kept as 0.30000000000000004; a person sees 0.3.
  return Number.isInteger(n) ? raw : String(Number(n.toPrecision(12)));
}

function sheets(zip: Zip, main: string, page: Page): void {
  const parts = rels(zip, main);
  const other = (type: string): string | undefined => [...parts.values()].find((r) => r.type.endsWith(`/${type}`))?.target;
  const strings: string[] = [];
  const shared = other('sharedStrings');
  if (shared) {
    let now = '';
    let words = false;
    let hint = false;
    walk(zip.read(shared), (tag, text) => {
      if (!tag) return void (words && !hint && (now += unescape(text)));
      if (tag.name === 't') words = tag.open && !tag.close;
      // Reading help over Japanese words is not part of the words.
      else if (tag.name === 'rPh') hint = tag.open && !tag.close;
      else if (tag.name === 'si' && tag.close) {
        strings.push(now);
        now = '';
      }
    });
  }
  const look = looks(zip, other('styles'));
  const book = zip.read(main);
  const from1904 = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(book);
  walk(book, (tag) => {
    if (tag?.name !== 'sheet' || !tag.open) return !page.full;
    const part = parts.get(attr(tag.attrs, 'r:id') ?? '')?.target;
    if (!part) return;
    const hidden = /hidden/i.test(attr(tag.attrs, 'state') ?? '');
    page.title(`Sheet "${attr(tag.attrs, 'name') ?? ''}"${hidden ? ', hidden' : ''}; each line: row number, then its cells`);
    let row = '';
    let cells: string[] = [];
    let type = '';
    let style = 0;
    let value = '';
    let formula = '';
    let words = false;
    let sum = false;
    walk(zip.read(part), (t, text) => {
      if (!t) return void (words ? (value += unescape(text)) : sum && (formula += unescape(text)));
      if (t.name === 'row' && t.open) {
        row = attr(t.attrs, 'r') ?? String(Number(row || 0) + 1);
        cells = [];
      }
      if (t.name === 'row' && t.close && cells.some((c) => c !== '')) page.add(`${row}: ${Array.from(cells, (c) => c ?? '').join(' | ')}`);
      if (t.name === 'c' && t.open) {
        type = attr(t.attrs, 't') ?? 'n';
        style = Number(attr(t.attrs, 's') ?? 0);
        value = '';
        formula = '';
        const letters = /^[A-Z]{1,3}/.exec(attr(t.attrs, 'r') ?? '')?.[0];
        const col = letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : cells.length;
        // An empty cell between two others keeps its place, so columns line up; a far away one does not fill the line with bars.
        while (cells.length < col && cells.length < 60) cells.push('');
      }
      if (t.name === 'v' || t.name === 't') words = t.open && !t.close;
      if (t.name === 'f') sum = t.open && !t.close;
      if (t.name === 'c' && t.close) {
        const v = type === 's' ? (strings[Number(value)] ?? '') : type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE') : type === 'n' ? shown(value, look[style], from1904) : value;
        // A sum that no program has worked out yet has no value in the file: he sees the formula.
        cells.push((v === '' && formula ? `=${formula}` : v).replace(/\s*\n\s*/g, ' / ').trim());
      }
      return !page.full;
    });
    return !page.full;
  });
}

/** The words of a .docx, .xlsx or .pptx file, or undefined when it can't be read: an older format, locked with a password, or broken. */
export function officeText(bytes: Uint8Array): OfficeText | undefined {
  try {
    const zip = Zip.open(bytes);
    if (!zip) return undefined;
    const main = [...rels(zip, '').values()].find((r) => r.type.endsWith('/officeDocument'))?.target;
    if (!main) return undefined;
    const kind: OfficeKind | undefined = /^word\//.test(main) ? 'Word' : /^xl\//.test(main) ? 'Excel' : /^ppt\//.test(main) ? 'PowerPoint' : undefined;
    if (!kind || !zip.parts.has(main)) return undefined;
    const page = new Page();
    if (kind === 'Word') word(zip, main, page);
    else if (kind === 'Excel') sheets(zip, main, page);
    else slides(zip, main, page);
    if (zip.cut) page.goesOn();
    const pictures = [...zip.parts.keys()].filter((p) => /\/media\/[^/]+\.(?:png|jpe?g|gif|bmp|tiff?|emf|wmf|svg|webp)$/i.test(p)).length;
    const note = pictures > 0 ? `\n\n[${pictures === 1 ? 'One picture' : `${pictures} pictures`} in this file ${pictures === 1 ? 'was' : 'were'} not read.]` : '';
    return { kind, text: (page.text() || '[No words in this file.]') + note };
  } catch {
    return undefined;
  }
}
