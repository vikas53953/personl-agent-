import type { WebReader, WebResult } from './types.js';
import { formatTime } from './time.js';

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
const LINK = /^https:\/\/news\.google\.com\/rss\/articles\/[A-Za-z0-9_-]{1,260}(?:\?oc=\d{1,3})?$/;
const FRESH_MS = 3 * 24 * 3600_000;
const MAX_ITEMS = 6;
const MAX_QUERY = 80;
const TIMEOUT_MS = 4000;
const MAX_BYTES = 2_000_000;

/** Words that make a lookup a news lookup. */
const NEWS = /\b(?:news|headlines?|latest|khabar|updates?)\b/i;
/** A lookup that needs more than headlines goes the usual way. */
const MORE = /\b(?:compare|comparison|versus|vs|why|how|explain|analysis|price of|history)\b/i;
/** Taken out of the words sent to the feed: they say "news" and "now", not the subject. */
const FILLER = /\b(?:news|headlines?|latest|khabar|updates?|today|todays|today's|now|current|recent|breaking|top|about|on|of|the|for|in|this|week|aaj|ki|ka|ke|20\d\d|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi;

/** A day of the month beside its month ("25 December", "Dec 25th"); a bare number stays, it may be the subject ("Nifty 50"). */
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const DAY = new RegExp(String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?=${MONTH}\b)|(?<=\b${MONTH}\s+)\d{1,2}(?:st|nd|rd|th)?\b`, 'gi');

/** The subject of a news lookup, as sent to the feed. Undefined: not a news lookup, or one with no subject. */
export function feedQuery(lookup: string): string | undefined {
  if (!NEWS.test(lookup) || MORE.test(lookup)) return undefined;
  const subject = lookup.replace(DAY, ' ').replace(FILLER, ' ').replace(/[^\p{L}\p{N}&.$%+' -]/gu, ' ').replace(/\s+/g, ' ').trim();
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

function unescapeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (all, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    });
}

/** One line of plain words: nothing that could close the app's marks, start a directive or split a fact line. */
function plainWords(s: string, max: number): string {
  return unescapeXml(s)
    .replace(/<[^>]{0,200}>/g, ' ')
    .replace(/[<>|\[\]{}`\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

const tag = (item: string, name: string): string | undefined => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(item)?.[1];

/** The feed's items: fresh ones with a date of their own and a link of the feed's own site, in the feed's order. */
export function parseFeed(xml: string, now: Date, max = MAX_ITEMS): FeedItem[] {
  const out: FeedItem[] = [];
  const seen = new Set<string>();
  for (const m of xml.slice(0, MAX_BYTES).matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const body = m[1]!;
    const link = unescapeXml(tag(body, 'link') ?? '').trim();
    const at = new Date(unescapeXml(tag(body, 'pubDate') ?? '').trim());
    if (!LINK.test(link) || Number.isNaN(at.getTime())) continue;
    const age = now.getTime() - at.getTime();
    if (age > FRESH_MS || age < -3600_000) continue;
    const source = plainWords(tag(body, 'source') ?? '', 40).replace(/[(),;]/g, ' ').replace(/\s+/g, ' ').trim();
    let title = plainWords(tag(body, 'title') ?? '', 220);
    if (source && title.toLowerCase().endsWith(` - ${source.toLowerCase()}`)) title = title.slice(0, -(source.length + 3)).trim();
    title = title.slice(0, 160).trim();
    if (!source || title.length < 8 || source.split(' ').length > 3 || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push({ title, source, link, at });
  }
  // In the feed's own order: it puts the main stories of the last days first, and a tiny site's newest post is not the news.
  return out.slice(0, max);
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
  return [
    `Newest headlines on "${plainWords(subject, MAX_QUERY).replace(/"/g, "'")}" from a news feed, the main ones first (read at ${asOf(now, tz)}). Headlines only: no article was read, so say nothing the headlines do not say.`,
    'Facts:',
    ...items.map((i) => `- ${i.title} (${i.source}) | as of ${asOf(i.at, tz)} | ${i.link}`),
    `Sources: ${sources.map((s) => `${s.source} (${s.link})`).join(', ')}`,
  ].join('\n');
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
  const r = await fetch(address, { signal, redirect: 'error', headers: { accept: 'application/rss+xml, application/xml;q=0.9', 'user-agent': 'Mozilla/5.0 (compatible; personal feed reader)' } });
  if (!r.ok) throw new Error(`status ${r.status}`);
  return (await r.text()).slice(0, MAX_BYTES);
}

/** A reader that answers a news lookup from the feed, and hands everything else, and every failure, to the usual one. */
export class NewsFeedReader implements WebReader {
  constructor(
    private readonly usual: WebReader,
    private readonly o: NewsFeedOptions,
  ) {}

  async search(query: string, signal?: AbortSignal): Promise<WebResult> {
    const subject = feedQuery(query);
    if (subject === undefined) return this.usual.search(query, signal);
    const now = (this.o.now ?? (() => new Date()))();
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
      if (text) {
        this.o.audit?.(`news feed read in ${Date.now() - began} ms, ${items.length} headlines`);
        return { text, trace: 'news feed' };
      }
      why = 'too few headlines';
    } catch {
      // any fault of the feed: the usual search answers instead
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onStop);
    }
    if (signal?.aborted) throw new Error('stopped');
    this.o.audit?.(`news feed not used (${why}); the usual search instead`);
    return this.usual.search(query, signal);
  }
}
