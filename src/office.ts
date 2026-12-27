import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { constants, inflateRawSync } from 'node:zlib';

/**
 * Word, Excel and PowerPoint files as plain text (his choice of 15 Dec: files of every kind). A .docx, .xlsx or .pptx is a zip of XML
 * parts, so what is written in it can be read here without a library and without Office: nothing in the file is run (no macro, no
 * formula, no link), pictures in it are counted and not read. What comes out is outside text like any file's, never his words.
 */

const MB = 1024 * 1024;
/** One part of the file unpacked, and all parts of one file together. Of a longer part the start is read; one that hides its size is not (a "zip bomb"). */
const PART_MAX = 12 * MB;
const ALL_MAX = 48 * MB;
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
  /** A part was longer than PART_MAX, or came after ALL_MAX: only its start was read, or nothing of it. */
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
    if (max <= 0) {
      this.cut = true;
      return '';
    }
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
  for (let i = 0; i < xml.length; ) {
    if (xml[i] !== '<') {
      const next = xml.indexOf('<', i);
      const to = next < 0 ? xml.length : next;
      if (on(undefined, xml.slice(i, to)) === false) return;
      i = to;
      continue;
    }
    const c = xml[i + 1];
    if (c === '!' || c === '?') {
      const mark = xml.startsWith('<!--', i) ? '-->' : '>';
      const to = xml.indexOf(mark, i + 2);
      if (to < 0) return;
      i = to + mark.length;
      continue;
    }
    // To the '>' that is not inside quotes.
    let to = i + 1;
    for (let quote = ''; to < xml.length; to++) {
      const ch = xml[to]!;
      if (quote) quote = ch === quote ? '' : quote;
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    if (to >= xml.length) return;
    const ending = c === '/';
    const self = xml[to - 1] === '/';
    const inside = xml.slice(i + (ending ? 2 : 1), self ? to - 1 : to);
    i = to + 1;
    const space = inside.search(/\s/);
    const full = space < 0 ? inside : inside.slice(0, space);
    if (on({ name: full.slice(full.indexOf(':') + 1), open: !ending, close: ending || self, attrs: space < 0 ? '' : inside.slice(space) }, '') === false) return;
  }
}

const ATTR = new Map<string, RegExp>();
const attr = (attrs: string, name: string): string | undefined => {
  let re = ATTR.get(name);
  if (!re) ATTR.set(name, (re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  const m = re.exec(attrs);
  return m ? unescape(m[1] ?? m[2] ?? '') : undefined;
};

/** The id that points at another part: "r:id", whatever the program that wrote the file calls its "r". A plain "id" is something else. */
const partId = (attrs: string): string => attr(attrs, 'r:id') ?? attr(attrs, '\\w+:id') ?? '';

const GOES_ON = '[The file goes on from here. Only this much of it was read.]';

/** Lines up to OFFICE_TEXT_MAX characters. */
class Page {
  private out: string[] = [];
  private size = 0;
  full = false;
  constructor(private max = OFFICE_TEXT_MAX) {}
  get length(): number {
    return this.size;
  }
  /** The name of a part, with an empty line above it. */
  title(name: string): void {
    this.add('');
    this.add(`[${name}]`);
  }
  add(line: string): void {
    if (this.full) return;
    // One empty line at most between two others.
    if (line.trim() === '' && (this.out.at(-1) ?? '').trim() === '') return;
    if (this.size + line.length + 1 > this.max) {
      this.out.push(line.slice(0, Math.max(0, this.max - this.size)));
      this.size = this.max;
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

/** Signs that Word keeps as a place in a symbol font instead of a letter: ticks and boxes in forms, degrees, limits. */
const SIGNS: Record<string, Record<string, string>> = {
  wingdings: { '6F': '☐', A8: '☐', FD: '☒', FE: '☑', FB: '✗', FC: '✓', E0: '→' },
  symbol: { B0: '°', B1: '±', A3: '≤', B3: '≥', B4: '×', B9: '≠', AE: '→', B7: '•', '6D': 'µ', '57': 'Ω' },
};
const sign = (attrs: string): string => {
  const font = (attr(attrs, 'w:font') ?? '').toLowerCase();
  const code = (attr(attrs, 'w:char') ?? '').slice(-2).toUpperCase();
  // Figures and signs like + have their usual place in the Symbol font.
  const plain = font === 'symbol' && /^(?:2[0-9A-F]|3[0-9A-F])$/.test(code) ? String.fromCharCode(parseInt(code, 16)) : undefined;
  return SIGNS[font]?.[code] ?? plain ?? '[sign]';
};

/** Small raised figures: 10 with a raised 6 is 10^6, never 106. */
const raised = (words: string): string => (/^[-+\u2212]?\d/.test(words) ? `^${words}` : words);

const isOn = (value: string | undefined): boolean => !/^(?:0|false|off|none|noStrike)$/.test(value ?? '');

/** One paragraph while it is read. */
interface Para {
  line: string;
  bullet: boolean;
  style?: string;
  num?: string;
  level?: number;
}
/** What Word puts in front of a paragraph: "4.2 ", "- " or nothing. */
type Label = (p: Para) => string;

/** The paragraphs and tables of a Word part, or of a PowerPoint slide: both write words in "t" inside paragraphs "p", tables in "tr" and "tc". */
function flow(xml: string, page: Page, label: Label = (p) => (p.bullet ? '- ' : '')): void {
  let now: Para = { line: '', bullet: false };
  /** Paragraphs that a text box stands in: the box has paragraphs of its own. */
  const outer: Para[] = [];
  let words = false;
  let cells: string[] | undefined;
  let cell = '';
  let wide = 1;
  let depth = 0;
  /** Inside a part that is there twice (a text box for older programs), that was moved away, or that keeps how something looked before a change. */
  let skip = 0;
  let number = false;
  let hidden = false;
  let struck = false;
  let up = false;
  const end = (): void => {
    const front = label(now);
    const line = now.line.trim() ? front + now.line : now.line;
    if (depth > 0) cell += (cell && line.trim() ? ' / ' : '') + line.trim();
    else page.add(line);
    now = outer.pop() ?? { line: '', bullet: false };
  };
  walk(xml, (tag, text) => {
    if (!tag) {
      if (words && skip === 0 && !number) {
        const said = up ? raised(unescape(text)) : unescape(text);
        now.line += hidden ? `[hidden: ${said}]` : struck && said.trim() ? `[struck out: ${said}]` : said;
      }
      return !page.full;
    }
    const { name, open, close, attrs } = tag;
    if (name === 'Fallback' || name === 'moveFrom' || name === 'rPrChange' || name === 'pPrChange') skip += open && !close ? 1 : close && !open ? -1 : 0;
    // The slide's own number is a field, not something written on it.
    if (name === 'fld') number = open && !close && attr(attrs, 'type') === 'slidenum';
    if (skip > 0) return !page.full;
    if (name === 't') words = open && !close;
    else if (name === 'r' && open) hidden = struck = up = false;
    else if (name === 'rPr' && open) {
      // PowerPoint writes these on the run itself.
      up = Number(attr(attrs, 'baseline') ?? 0) > 0;
      struck = attr(attrs, 'strike') !== undefined && isOn(attr(attrs, 'strike'));
    } else if (name === 'vanish' && open) hidden = isOn(attr(attrs, 'w:val'));
    else if ((name === 'strike' || name === 'dstrike') && open) struck = isOn(attr(attrs, 'w:val'));
    else if (name === 'vertAlign' && open) up = attr(attrs, 'w:val') === 'superscript';
    else if (name === 'noBreakHyphen' && open) now.line += '-';
    else if (name === 'sym' && open && attr(attrs, 'w:char')) now.line += sign(attrs);
    else if (name === 'tab' && open && /^\s*$/.test(attrs)) now.line += '\t';
    else if ((name === 'br' || name === 'cr') && open) now.line += depth > 0 ? ' ' : '\n';
    // A sum set as a formula: one half is (1)/(2), x with a raised 2 is x^(2).
    else if (name === 'num' && !(open && close)) now.line += open ? '(' : ')';
    else if (name === 'den' && !(open && close)) now.line += open ? '/(' : ')';
    else if (name === 'sup' && !(open && close)) now.line += open ? '^(' : ')';
    else if (name === 'pStyle' && open) now.style = attr(attrs, 'w:val');
    else if (name === 'numPr' && open) now.bullet = true;
    else if (name === 'numId' && open) now.num = attr(attrs, 'w:val');
    else if (name === 'ilvl' && open) now.level = Number(attr(attrs, 'w:val'));
    else if (name === 'p') {
      if (open) {
        outer.push(now);
        now = { line: '', bullet: false };
      }
      if (close) end();
    } else if (name === 'tbl') depth += open && !close ? 1 : close && !open ? -1 : 0;
    else if (name === 'tr' && open && !close && depth === 1) cells = [];
    else if (name === 'gridBefore' && open && depth === 1) cells?.push(...Array<string>(Math.min(60, Number(attr(attrs, 'w:val')) || 0)).fill(''));
    else if (name === 'gridSpan' && open && depth === 1) wide = Math.min(60, Number(attr(attrs, 'w:val')) || 1);
    else if (name === 'tc' && close && depth === 1) {
      // A cell over two columns takes the place of two, so what stands after it stays under its heading.
      cells?.push(cell, ...Array<string>(wide - 1).fill(''));
      cell = '';
      wide = 1;
    } else if (name === 'tr' && close && depth === 1) {
      page.add((cells ?? []).join(' | '));
      cells = undefined;
    }
    return !page.full;
  });
  if (now.line.trim()) end();
}

interface Level {
  start: number;
  format: string;
  text: string;
  style?: string;
}
const ROMAN: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function counted(n: number, format: string): string {
  let out = String(n);
  if (/Letter$/.test(format) && n > 0) out = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.min(20, Math.ceil(n / 26)));
  else if (/Roman$/.test(format) && n > 0 && n < 4000) {
    out = '';
    for (const [value, letters] of ROMAN) for (; n >= value; n -= value) out += letters;
  } else if (format === 'decimalZero') out = out.padStart(2, '0');
  return format.startsWith('upper') ? out.toUpperCase() : out;
}

/**
 * The numbers Word shows in front of headings, clauses and steps. They are not in the text: the file only says which list a paragraph
 * is in, and Word counts. Without them "what does clause 4.2 say?" has no answer in the file.
 */
function numbers(zip: Zip, numbering: string | undefined, styles: string | undefined): Label {
  const lists = new Map<string, Map<number, Level>>();
  const nums = new Map<string, { list: string; starts: Map<number, number> }>();
  const named = new Map<string, { num?: string; level?: number; from?: string }>();
  if (numbering) {
    let list = '';
    let num = '';
    let at = 0;
    walk(zip.read(numbering), ({ name, open, attrs } = { name: '', open: false, close: false, attrs: '' }) => {
      if (!open) {
        if (name === 'abstractNum') list = '';
        return;
      }
      const val = attr(attrs, 'w:val');
      const level = lists.get(list)?.get(at);
      if (name === 'abstractNum') lists.set((list = attr(attrs, 'w:abstractNumId') ?? ''), new Map());
      else if (name === 'num') nums.set((num = attr(attrs, 'w:numId') ?? ''), { list: '', starts: new Map() });
      else if (name === 'abstractNumId' && nums.has(num)) nums.get(num)!.list = val ?? '';
      else if (name === 'lvl' || name === 'lvlOverride') {
        at = Number(attr(attrs, 'w:ilvl'));
        if (name === 'lvl' && list) lists.get(list)?.set(at, { start: 1, format: 'decimal', text: '' });
      } else if (name === 'startOverride') nums.get(num)?.starts.set(at, Number(val));
      else if (!list || !level) return;
      else if (name === 'start') level.start = Number(val);
      else if (name === 'numFmt') level.format = val ?? 'decimal';
      else if (name === 'lvlText') level.text = val ?? '';
      else if (name === 'pStyle') level.style = val;
    });
  }
  if (styles && lists.size > 0) {
    let style: { num?: string; level?: number; from?: string } = {};
    walk(zip.read(styles), (tag) => {
      if (!tag?.open) return;
      if (tag.name === 'style') named.set(attr(tag.attrs, 'w:styleId') ?? '', (style = {}));
      else if (tag.name === 'basedOn') style.from = attr(tag.attrs, 'w:val');
      else if (tag.name === 'numId') style.num = attr(tag.attrs, 'w:val');
      else if (tag.name === 'ilvl') style.level = Number(attr(tag.attrs, 'w:val'));
    });
  }
  const counts = new Map<string, number[]>();
  const begun = new Set<string>();
  return (p) => {
    let { num, level } = p;
    // The style may name the list, or the style it is based on.
    for (let s = p.style, n = 0; s !== undefined && num === undefined && n < 20; n++) {
      const style = named.get(s);
      num = style?.num;
      if (num !== undefined) level ??= style?.level ?? [...(lists.get(nums.get(num)?.list ?? '') ?? [])].find(([, l]) => l.style === p.style)?.[0];
      s = style?.from;
    }
    if (num === undefined || num === '0') return '';
    const at = level ?? 0;
    const list = nums.get(num);
    const levels = lists.get(list?.list ?? '');
    const own = levels?.get(at);
    if (!list || !levels || !own) return '- ';
    const count = counts.get(list.list) ?? [];
    counts.set(list.list, count);
    const again = list.starts.get(at);
    if (again !== undefined && !begun.has(`${num} ${at}`)) count[at] = again;
    else count[at] = count[at] === undefined ? own.start : count[at] + 1;
    begun.add(`${num} ${at}`);
    count.length = at + 1;
    if (own.format === 'bullet') return '- ';
    if (own.format === 'none') return '';
    const front = own.text.replace(/%(\d)/g, (_, d: string) => {
      const l = Number(d) - 1;
      return counted((count[l] ??= levels.get(l)?.start ?? 1), levels.get(l)?.format ?? 'decimal');
    });
    return front.trim() ? `${front.trim()} ` : '';
  };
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
  const more = [...rels(zip, main).values()];
  const other = (type: string): string | undefined => more.find((r) => r.type.endsWith(`/${type}`))?.target;
  flow(zip.read(main), page, numbers(zip, other('numbering'), other('styles')));
  for (const [type, title] of [['header', 'Header'], ['footer', 'Footer'], ['footnotes', 'Footnotes'], ['endnotes', 'Endnotes'], ['comments', 'Comments']] as const) {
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
    const part = parts.get(partId(tag.attrs))?.target;
    if (!part) return;
    const xml = zip.read(part);
    n++;
    let hidden = false;
    walk(xml, (t) => {
      hidden = /^(?:0|false)$/.test(attr(t?.attrs ?? '', 'show') ?? '');
      return t === undefined;
    });
    page.title(`Slide ${n}${hidden ? ', hidden' : ''}`);
    flow(xml, page);
    for (const r of rels(zip, part).values()) {
      if (!r.type.endsWith('/notesSlide')) continue;
      const notes = new Page();
      flow(zip.read(r.target), notes);
      // The notes page repeats the slide's number as its last line.
      const lines = notes.text().split('\n');
      if (/^\d{1,4}$/.test(lines.at(-1)!)) lines.pop();
      const said = lines.join('\n').trim();
      if (said) page.add(`Notes: ${said}`);
    }
    return !page.full;
  });
}

/** A number is how many figures are always shown: format 00000 shows 123 as 00123. */
type Look = 'date' | 'time' | 'hours' | 'percent' | number | undefined;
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
      const built: Look = (id >= 14 && id <= 17) || id === 22 ? 'date' : id === 46 ? 'hours' : (id >= 18 && id <= 21) || id === 45 || id === 47 ? 'time' : id === 9 || id === 10 ? 'percent' : undefined;
      const zeros = /^0{2,30}$/.test(code) ? code.length : undefined;
      out.push(built ?? zeros ?? (/%/.test(code) ? 'percent' : /\[(?:h+|m+|s+)\]/i.test(code) ? 'hours' : /[yd]|mmm/i.test(code) ? 'date' : /[hs]/i.test(code) ? 'time' : undefined));
    }
  });
  return out;
}

function shown(raw: string, look: Look, from1904: boolean): string {
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n)) return raw;
  if (look === 'percent') return `${Number((n * 100).toFixed(4))}%`;
  if (look === 'hours') {
    // A length of time: 1.5 days is 36:00, as Excel shows it.
    const s = Math.round(Math.abs(n) * 86_400);
    const two = (x: number): string => String(x).padStart(2, '0');
    return `${n < 0 ? '-' : ''}${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}${s % 60 ? `:${two(s % 60)}` : ''}`;
  }
  if ((look === 'date' || look === 'time') && n >= 0 && n < 2_958_466) {
    // Day 60 of the 1900 count is 29 Feb 1900, a day that never was; days after it are one off.
    const days = from1904 ? n + 1462 : n < 60 ? n + 1 : n;
    const iso = new Date(Math.round((days - 25_569) * 86_400) * 1000).toISOString();
    const clock = iso.slice(11, 19).replace(/:00$/, '');
    if (look === 'time' && n < 1) return clock;
    return n % 1 === 0 ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${clock}`;
  }
  if (typeof look === 'number' && Number.isInteger(n) && n >= 0) return raw.padStart(look, '0');
  // 0.1 + 0.2 is kept as 0.30000000000000004; a person sees 0.3. Excel itself keeps 15 figures.
  return Number.isInteger(n) ? raw : String(Number(n.toPrecision(15)));
}

/** 3 is column C. */
const letter = (n: number): string => (n > 0 ? letter(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)) : '');

function sheets(zip: Zip, main: string, page: Page): void {
  const parts = rels(zip, main);
  const other = (type: string): string | undefined => [...parts.values()].find((r) => r.type.endsWith(`/${type}`))?.target;
  const strings: string[] = [];
  const shared = other('sharedStrings');
  if (shared) {
    let now = '';
    let words = false;
    let hint = false;
    let up = false;
    walk(zip.read(shared), (tag, text) => {
      if (!tag) return void (words && !hint && (now += up ? raised(unescape(text)) : unescape(text)));
      if (tag.name === 'r' && tag.open) up = false;
      else if (tag.name === 'vertAlign' && tag.open) up = attr(tag.attrs, 'val') === 'superscript';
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
  const all: { part: string; name: string; hidden: boolean }[] = [];
  walk(book, (tag) => {
    const part = tag?.name === 'sheet' && tag.open ? parts.get(partId(tag.attrs))?.target : undefined;
    if (part) all.push({ part, name: attr(tag!.attrs, 'name') ?? '', hidden: /hidden/i.test(attr(tag!.attrs, 'state') ?? '') });
  });
  let size = 0;
  all.forEach(({ part, name, hidden }, i) => {
    // Each sheet has its share of the room: a long log on the first sheet must not push out the summary on the second.
    const own = new Page(Math.floor((OFFICE_TEXT_MAX - size) / (all.length - i)));
    zip.cut = false;
    sheet(part, own);
    if (zip.cut) own.goesOn();
    size += own.length;
    page.title(`Sheet "${name}"${hidden ? ', hidden' : ''}; each line: row number, then its cells`);
    page.add(own.text() || '(nothing is written in its cells)');
  });
  zip.cut = false;

  function sheet(part: string, page: Page): void {
    let row = '';
    let hiddenRow = false;
    let far = '';
    let cells: string[] = [];
    let type = '';
    let style = 0;
    let value = '';
    let formula = '';
    let words = false;
    let sum = false;
    walk(zip.read(part), (t, text) => {
      if (!t) return void (words ? (value += unescape(text)) : sum && (formula += unescape(text)));
      if (t.name === 'col' && t.open && /^(?:1|true)$/.test(attr(t.attrs, 'hidden') ?? '')) {
        const [from, to] = [letter(Number(attr(t.attrs, 'min'))), letter(Number(attr(t.attrs, 'max')))];
        page.add(`(hidden in Excel: column${from === to ? ` ${from}` : `s ${from} to ${to}`})`);
      }
      if (t.name === 'row' && t.open) {
        row = attr(t.attrs, 'r') ?? String(Number(row || 0) + 1);
        cells = [];
        hiddenRow = /^(?:1|true)$/.test(attr(t.attrs, 'hidden') ?? '');
      }
      if (t.name === 'row' && t.close && cells.some((c) => c !== '')) page.add(`${row}${hiddenRow ? ' (hidden)' : ''}: ${Array.from(cells, (c) => c ?? '').join(' | ')}`);
      if (t.name === 'c' && t.open) {
        type = attr(t.attrs, 't') ?? 'n';
        style = Number(attr(t.attrs, 's') ?? 0);
        value = '';
        formula = '';
        const letters = /^[A-Z]{1,3}/.exec(attr(t.attrs, 'r') ?? '')?.[0];
        const col = letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : cells.length;
        // An empty cell between two others keeps its place, so columns line up; a far away one does not fill the line with bars.
        while (cells.length < col && cells.length < 60) cells.push('');
        far = letters && col > cells.length ? `[column ${letters}] ` : '';
      }
      if (t.name === 'v' || t.name === 't') words = t.open && !t.close;
      if (t.name === 'f') sum = t.open && !t.close;
      if (t.name === 'c' && t.close) {
        const v = type === 's' ? (strings[Number(value)] ?? '[words not read]') : type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE') : type === 'n' ? shown(value, look[style], from1904) : value;
        // A sum that no program has worked out yet has no value in the file: he sees the formula.
        const said = (v === '' && formula ? `=${formula}` : v).split('\n').map((l) => l.trim()).filter(Boolean).join(' / ');
        cells.push(said && far + said);
      }
      return !page.full;
    });
    for (const r of rels(zip, part).values()) {
      if (!r.type.endsWith('/drawing')) continue;
      const boxes = new Page();
      flow(zip.read(r.target), boxes);
      if (boxes.text()) page.add(`Text boxes on this sheet:\n${boxes.text()}`);
    }
  }
}

/** What is in the file and was not read, by name: without this line the model could say it isn't there. */
function notRead(kind: OfficeKind, parts: string[]): string {
  const count = (re: RegExp): number => parts.filter((p) => re.test(p)).length;
  const many = (n: number, one: string): string => (n === 0 ? '' : n === 1 ? `1 ${one}` : `${n} ${one}s`);
  const charts = count(/\/charts\/chart(?:Ex)?\d*\.xml$/i);
  const left = [
    many(count(/\/media\/[^/]+\.(?:png|jpe?g|gif|bmp|tiff?|emf|wmf|svg|webp)$/i), 'picture'),
    many(charts, 'chart'),
    many(count(/\/diagrams\/data\d*\.xml$/i), 'SmartArt drawing'),
    // A chart keeps its numbers in a workbook of its own; that is no file he put in.
    many(Math.max(0, count(/\/embeddings\/[^/]+$/i) - charts), 'file inside it'),
    many(count(/\.(?:mht|mhtml)$|\/afchunk[^/]*$/i), 'part in another format'),
    kind !== 'Word' && count(/\/(?:threaded)?comments?(?:\d*\.xml$|\/)/i) > 0 ? (kind === 'Excel' ? 'the comments on cells' : 'the comments on slides') : '',
  ].filter(Boolean);
  return left.length > 0 ? `[Not read in this file: ${left.join(', ')}.]` : '';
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
    const note = notRead(kind, [...zip.parts.keys()]);
    return { kind, text: (page.text() || '[No words in this file.]') + (note && `\n\n${note}`) };
  } catch {
    return undefined;
  }
}

/** The longest one file may take, and the memory it may use: a file made to be slow must not hold him up. */
const READ_MS = 10_000;
const READ_MB = 256;

/**
 * The same on a thread of its own, ended after READ_MS or when he says stop: whatever is in the file, the bot goes on answering.
 * 'slow' = it did not get through the file.
 */
export function readOffice(bytes: Uint8Array, signal?: AbortSignal, ms = READ_MS): Promise<OfficeText | undefined | 'slow'> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { officeFile: bytes }, stdout: false, stderr: false, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: READ_MB } });
    const end = (got: OfficeText | undefined | 'slow'): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      void worker.terminate();
      resolve(got);
    };
    const stop = (): void => end('slow');
    const timer = setTimeout(stop, ms);
    worker.once('message', (m: { read?: OfficeText }) => end(m.read));
    worker.once('error', stop);
    worker.once('exit', stop);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });
}

const given = isMainThread ? undefined : (workerData as { officeFile?: Uint8Array } | null)?.officeFile;
if (given) parentPort?.postMessage({ read: officeText(given) });
