import type { WebReader, WebResult } from './types.js';
import { formatTime } from './time.js';
import { readerLinks } from './links.js';

/**
 * A faster way to the news (25 Dec 2026): the app itself reads a public news feed, and no model is needed for the
 * lookup. The usual search took 14 to 20 s for a news question on his PC; a feed is one small download.
 *
 * Off unless AGENT_NEWS_FEED=google: the subject of his news question then goes to one more outside service (the
 * feed's site), which is his choice. The feed's own notice allows it "within a personal feed reader for personal,
 * non-commercial use" only.
 *
 * What comes back is text written by strangers, like any search result: the caller marks it as such. Only the
 * headline, the publisher's name, the feed's own date and the feed's own link are used; the item's description
 * (page text with links of its own) never is.
 */

const HOST = 'news.google.com';
// 37 characters before the id and 5 after it: with 255 the whole link stays under the 300 the app shows as a source.
const LINK = /^https:\/\/news\.google\.com\/rss\/articles\/[A-Za-z0-9_-]{1,255}(?:\?oc=\d{1,3})?$/;
const FRESH_MS = 3 * 24 * 3600_000;
const MAX_ITEMS = 6;
const MAX_QUERY = 80;
const TIMEOUT_MS = 4000;
/** A real feed of 100 items is about 140 KB. */
const MAX_BYTES = 600_000;
const MAX_ITEM_CHARS = 20_000;
const MAX_SCANNED = 120;

/** Words that make a lookup a news lookup. */
const NEWS = /(?<![\p{L}\p{N}])(?:news|headlines?|khabar)(?![\p{L}\p{N}])/iu;
/** A lookup that needs more than headlines, or asks for a figure, goes the usual way. */
const MORE = /\b(?:compare|comparison|versus|vs|why|how|explain|analysis|history|price|prices|rate|rates|score|scores|result|results|version|error|weather|forecast)\b/i;
/** Another time than now: today's headlines would be the wrong answer. */
const OTHER_TIME = /\b(?:yesterday|tomorrow|last|previous|ago|past|since|this\s+(?:week|month|year)|kal|parso|pichhle)\b/i;
/** Taken out of the words sent to the feed: they say "news" and "now", not the subject. */
const FILLER = /(?<![\p{L}\p{N}])(?:news|headlines?|khabar|latest|today|todays|today's|now|current|recent|breaking|about|aaj|ki|ka|ke)(?![\p{L}\p{N}])/giu;
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
/** A date in words: "25 December 2026", "Dec 25th", "5 March". A bare number stays: it may be the subject ("Nifty 50"). */
const DATE = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH})\b(?:,?\s+(20\d\d))?|\b(${MONTH})\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(20\d\d))?`, 'gi');
const YEAR = /\b(?:19|20)\d\d\b/g;

function today(now: Date, tz: string): { d: number; m: number; y: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { d: get('day'), m: get('month'), y: get('year') };
}

/**
 * The subject of a news lookup, as sent to the feed. Undefined: not a plain news lookup about now, or one with no
 * subject; the usual search answers it. A date in the lookup must be today's.
 */
export function feedQuery(lookup: string, now: Date, tz: string): string | undefined {
  if (lookup.length > 400 || !NEWS.test(lookup) || MORE.test(lookup) || OTHER_TIME.test(lookup)) return undefined;
  const t = today(now, tz);
  let rest = lookup;
  for (const m of lookup.matchAll(DATE)) {
    const day = Number(m[1] ?? m[5]);
    const month = MONTH_NAMES.indexOf((m[2] ?? m[4])!.slice(0, 3).toLowerCase()) + 1;
    const year = m[3] ?? m[6];
    if (day !== t.d || month !== t.m || (year !== undefined && Number(year) !== t.y)) return undefined;
    rest = rest.replace(m[0], ' ');
  }
  for (const y of rest.match(YEAR) ?? []) {
    if (Number(y) !== t.y) return undefined;
    rest = rest.replace(y, ' ');
  }
  const subject = rest.replace(FILLER, ' ').replace(/[^\p{L}\p{M}\p{N}&.$%+' -]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (subject.length < 2) return undefined;
  return subject.slice(0, MAX_QUERY).trim();
}

/** The feed's address for a subject: one fixed site, the words encoded, the last two days. */
export function feedAddress(subject: string): string {
  const u = new URL(`https://${HOST}/rss/search`);
  u.searchParams.set('q', `${subject} when:2d`);
  u.searchParams.set('hl', 'en-IN');
  u.searchParams.set('gl', 'IN');
  u.searchParams.set('ceid', 'IN:en');
  return u.href;
}

export interface FeedItem {
  title: string;
  source: string;
  link: string;
  at: Date;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Entities turned and CDATA marks taken off. Found by position, so a broken body costs no more than its length. */
function unescapeXml(raw: string): string {
  let s = raw;
  if (s.includes('<![CDATA[')) {
    let out = '';
    let at = 0;
    for (;;) {
      const open = s.indexOf('<![CDATA[', at);
      if (open < 0) break;
      const close = s.indexOf(']]>', open + 9);
      if (close < 0) break;
      out += s.slice(at, open) + s.slice(open + 9, close);
      at = close + 3;
    }
    s = out + s.slice(at);
  }
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  });
}

/** One line of plain words: nothing that could close the app's marks, start a directive or split a fact line. */
function plainWords(s: string, max: number): string {
  return unescapeXml(s.slice(0, 2000))
    .replace(/<[^<>]{0,200}>/g, ' ')
    .replace(/[<>|\[\]{}`\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** What stands between <name ...> and </name> in one item, found by position. */
function tag(item: string, tagName: string): string | undefined {
  const name = tagName.toLowerCase();
  const lower = item.toLowerCase();
  let open = lower.indexOf(`<${name}`);
  while (open >= 0 && !/[\s>]/.test(lower[open + name.length + 1] ?? '')) open = lower.indexOf(`<${name}`, open + 1);
  if (open < 0) return undefined;
  const start = lower.indexOf('>', open);
  if (start < 0) return undefined;
  const end = lower.indexOf(`</${name}>`, start + 1);
  return end < 0 ? undefined : item.slice(start + 1, end);
}

/** Words that could pass for an address or for the label of a sources line: such an item is left out whole. */
const ADDRESS_LIKE = /:\/\/|\bwww\.|[\p{L}\p{N}-]\.[a-z]{2,}\//iu;
const SOURCES_LABEL = /^\W*sources?\b\W*:/i;
/** A publisher's name: letters, digits, spaces and a few marks; "Bloomberg.com" and "The Hindu" pass. */
const SOURCE_NAME = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .&'+-]{0,39}$/u;

/** At most three words, as the app's sources line takes a name: "The Times of India" is "Times of India". */
function shortName(name: string): string {
  const words = name.replace(/^the\s+/i, '').split(' ').filter(Boolean);
  return words.slice(0, 3).join(' ');
}

/** A date that says its own zone ("... GMT", "... +0000"): one without would be read in the PC's zone. */
const ZONED = /(?:\b(?:GMT|UTC?|Z)|[+-]\d{2}:?\d{2})\s*$/i;

/** The feed's items: fresh ones with a date of their own and a link of the feed's own site, in the feed's order. */
export function parseFeed(xml: string, now: Date, max = MAX_ITEMS): FeedItem[] {
  const body = xml.slice(0, MAX_BYTES);
  const lower = body.toLowerCase();
  const out: FeedItem[] = [];
  const seen = new Set<string>();
  let at = 0;
  for (let scanned = 0; scanned < MAX_SCANNED && out.length < max; scanned++) {
    const open = lower.indexOf('<item>', at);
    if (open < 0) break;
    const close = lower.indexOf('</item>', open + 6);
    if (close < 0) break;
    at = close + 7;
    if (close - open > MAX_ITEM_CHARS) continue;
    const one = body.slice(open + 6, close);
    const link = unescapeXml(tag(one, 'link') ?? '').trim();
    const date = unescapeXml(tag(one, 'pubDate') ?? '').trim();
    const when = new Date(date);
    if (!LINK.test(link) || date.length > 40 || !ZONED.test(date) || Number.isNaN(when.getTime())) continue;
    const age = now.getTime() - when.getTime();
    if (age > FRESH_MS || age < -300_000) continue;
    const named = plainWords(tag(one, 'source') ?? '', 60);
    let title = plainWords(tag(one, 'title') ?? '', 220);
    if (named && title.toLowerCase().endsWith(` - ${named.toLowerCase()}`)) title = title.slice(0, -(named.length + 3)).trim();
    title = title.slice(0, 160).trim();
    const source = shortName(named);
    if (!SOURCE_NAME.test(source) || ADDRESS_LIKE.test(named)) continue;
    if (title.length < 8 || ADDRESS_LIKE.test(title) || SOURCES_LABEL.test(title) || /\bas of\b/i.test(title)) continue;
    if (seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push({ title, source, link, at: when.getTime() > now.getTime() ? now : when });
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "8:10 am IST, 25 Dec 2026": the feed's own date of the item, in his time zone. */
function asOf(at: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-IN', { timeZone: tz, day: 'numeric', month: 'numeric', year: 'numeric', timeZoneName: 'short' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${formatTime(at, tz)} ${get('timeZoneName')}, ${get('day')} ${MONTHS[Number(get('month')) - 1]} ${get('year')}`;
}

/** The feed's items in the shape a search answer has (answer line, fact lines, sources). Undefined with fewer than two. */
export function feedText(items: FeedItem[], subject: string, tz: string, now: Date): string | undefined {
  if (items.length < 2) return undefined;
  const sources: FeedItem[] = [];
  for (const i of items) if (sources.length < 3 && !sources.some((s) => s.source === i.source)) sources.push(i);
  if (sources.length < 2) return undefined;
  const text = [
    `Newest headlines on "${plainWords(subject, MAX_QUERY).replace(/"/g, "'")}" from a news feed, the main ones first (read at ${asOf(now, tz)}). These are headlines only: no article was read.`,
    'Facts:',
    ...items.map((i) => `- ${i.title} (${i.source}) | as of ${asOf(i.at, tz)} | ${i.link}`),
    `Sources: ${sources.map((s) => `${s.source} (${s.link})`).join(', ')}`,
  ].join('\n');
  // The last guard: read back the way the app reads a search answer, every source must be a link the feed's own site gave.
  const links = readerLinks(text);
  const given = new Set(items.map((i) => i.link));
  return links.length >= 2 && links.every((l) => LINK.test(l) && given.has(l)) ? text : undefined;
}

export interface NewsFeedOptions {
  tz: string;
  now?: () => Date;
  /** The download. Injected in tests, so they need no network. */
  fetch?: (address: string, signal: AbortSignal) => Promise<string>;
  /** Fixed words and numbers only. */
  audit?: (line: string) => void;
  timeoutMs?: number;
}

async function download(address: string, signal: AbortSignal): Promise<string> {
  const r = await fetch(address, { signal, redirect: 'error', credentials: 'omit', headers: { accept: 'application/rss+xml, application/xml;q=0.9', 'user-agent': 'Mozilla/5.0 (compatible; personal feed reader)' } });
  if (!r.ok || !r.body) {
    await r.body?.cancel().catch(() => undefined);
    throw new Error(`status ${r.status}`);
  }
  // Read piece by piece and stopped at the cap: a body of any size (or one that unpacks to it) is never held whole.
  const stream = r.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await stream.read();
    if (done) break;
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (bytes >= MAX_BYTES) {
      await stream.cancel().catch(() => undefined);
      break;
    }
  }
  return text.slice(0, MAX_BYTES);
}

/** A reader that answers a news lookup from the feed, and hands everything else, and every failure, to the usual one. */
export class NewsFeedReader implements WebReader {
  constructor(
    private readonly usual: WebReader,
    private readonly o: NewsFeedOptions,
  ) {}

  async search(query: string, signal?: AbortSignal): Promise<WebResult> {
    const now = (this.o.now ?? (() => new Date()))();
    const subject = feedQuery(query, now, this.o.tz);
    if (subject === undefined) return this.usual.search(query, signal);
    // A caller that has stopped already: nothing leaves the PC for it.
    if (signal?.aborted) throw new Error('stopped');
    const began = Date.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? TIMEOUT_MS);
    const onStop = () => ctl.abort();
    signal?.addEventListener('abort', onStop, { once: true });
    let why = 'failed';
    try {
      const xml = await (this.o.fetch ?? download)(feedAddress(subject), ctl.signal);
      const items = parseFeed(xml, now);
      const text = feedText(items, subject, this.o.tz, now);
      if (signal?.aborted) throw new Error('stopped');
      if (text) {
        this.o.audit?.(`news feed read in ${Date.now() - began} ms, ${items.length} headlines`);
        return { text, trace: 'news feed' };
      }
      why = 'too few headlines';
    } catch {
      // any fault of the feed: the usual search answers instead
    } finally {
      clearTimeout(timer);
      ctl.abort(); // a download still open is let go
      signal?.removeEventListener('abort', onStop);
    }
    if (signal?.aborted) throw new Error('stopped');
    this.o.audit?.(`news feed not used (${why}); the usual search instead`);
    return this.usual.search(query, signal);
  }
}
