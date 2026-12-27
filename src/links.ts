/**
 * Links the owner can tap (feel milestone M4).
 *
 * The rule the app keeps, whatever the model writes: a link is shown as a link only if it
 * stood, character for character, in the web reader's result for this very turn. Every other
 * link in a reply written from outside text (a web page, a mail, a photo, a file) is taken
 * out or made untappable. The model never chooses what becomes tappable.
 */
import { findDirectives } from './agent/directives.js';

/** At most this many links under a web answer. */
export const MAX_SOURCES = 3;
/** A web answer whose claims stand on more pages than MAX_SOURCES shows that many more, up to this. */
export const MOST_SOURCES = 5;
const MAX_URL_CHARS = 300;

const LINK_CHARS = String.raw`[^\s<>"'` + '`' + String.raw`\\]`;
/**
 * Every shape a chat app may turn into a link, in one pattern so a link is read once, whole:
 * - scheme: anything with a scheme and two slashes (https://, http://, tg://, ftp://)
 * - mailto: a mailto: address
 * - www: "www.site.com/page" without a scheme
 * - a bare site name with an optional path: "site.com", "sub.site.co.in/page"
 */
/** A full stop, or one of the wide full stops that chat apps and browsers also read as a dot. */
const DOT = String.raw`[.。．｡]`;
const WORD = String.raw`[\p{L}\p{N}\p{M}]`;
/** Not in the middle of a word, an e-mail address or a longer name. */
const START = String.raw`(?<![\p{L}\p{N}\p{M}@]|[\p{L}\p{N}\p{M}][.-])`;
const LINK = new RegExp(
  [
    String.raw`(?<scheme>[a-z][a-z0-9+.-]{0,30}:\/\/${LINK_CHARS}+)`,
    String.raw`(?<mailto>mailto:${LINK_CHARS}+)`,
    String.raw`${START}(?<www>www${DOT}${LINK_CHARS}+)`,
    // A number address counts only with a port or a path: "192.168.1.1/admin", not "1.2.3.4".
    String.raw`${START}(?<ip>\d{1,3}(?:\.\d{1,3}){3})(?=[:/])(?<iprest>${LINK_CHARS}*)`,
    String.raw`${START}(?<labels>(?:${WORD}(?:(?:${WORD}|-)*${WORD})?${DOT})+)(?<ending>[\p{L}\p{M}](?:${WORD}|-)*)(?!${WORD}|[@-])(?<path>\/${LINK_CHARS}*)?`,
  ].join('|'),
  'giu',
);
const SCHEME_URL = new RegExp(String.raw`[a-z][a-z0-9+.-]{0,30}:\/\/${LINK_CHARS}+`, 'giu');

/** Every two-letter ending that is a real country ending. Chat apps link all of them ("notes.md", "bit.ly"). */
const COUNTRY_ENDINGS = new Set(
  `ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ca cc cd cf cg ch
   ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gd ge gf gg gh gi gl gm
   gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la
   lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np
   nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st su
   sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Longer endings that are certainly sites. The full official list is long and grows, so an
 * ending that is not here is judged by how it is written (see `isSite`).
 */
const KNOWN_ENDINGS = new Set(
  `com org net edu gov mil int info biz name pro mobi app dev page web site online store shop blog news live life world today
   link click top xyz club vip win bid loan work cloud tech digital media email support zone space fun icu cyou cfd sbs rest
   quest monster buzz cam bond art one bet game games tube video ink wiki plus team review reviews press travel asia africa
   london nyc tokyo finance money bank pay cash credit insure health care academy agency company group global network systems
   solutions services software website design studio center guide help guru ninja expert tips tools school college university
   law legal chat social community events city town house homes land estate market markets trade trading exchange capital fund
   gold coin crypto bitcoin eth nft dao sale deals discount promo gift free prize lotto casino poker porn sex xxx adult dating
   zip mov bar pub cafe pizza food kitchen run fit yoga photo photos pics gallery film movie music radio show fan fans
   test example invalid localhost onion aero coop jobs museum post tel cat google apple amazon microsoft youtube inc llc ltd`
    .split(/\s+/)
    .filter(Boolean),
);

/** Endings that are file types, not sites: "report.pdf" stays as it is. */
const FILE_ENDINGS = new Set(
  `pdf txt doc docx xls xlsx ppt pptx csv tsv json xml html htm jpg jpeg png gif bmp svg webp heic mp3 mp4 m4a wav ogg oga opus
   mkv avi webm tsx jsx css scss yaml yml log exe msi apk ipa rar tar tgz bat ps1 sql ini cfg conf env lock toml rtf odt ods
   epub ics vcf eml php parquet`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Is "name.ending" something a chat app would make tappable?
 * - a real country ending, or a known site ending: yes, however it is written
 * - an ending in another script ("пример.рф", "example.भारत"): yes
 * - a file type: no
 * - any other ending: yes when it has a path or is written all in small letters, as site
 *   names are. "hai.Kal" and "Dr.Sharma" (a full stop with no space after it) are left alone.
 */
function isSite(ending: string, hasPath: boolean): boolean {
  const end = ending.toLowerCase();
  if ([...end].length < 2) return false;
  if (!/^[a-z0-9-]+$/.test(end)) return true;
  if (end.length === 2) return COUNTRY_ENDINGS.has(end);
  if (KNOWN_ENDINGS.has(end)) return true;
  if (FILE_ENDINGS.has(end)) return false;
  return hasPath || ending === end;
}

/** Punctuation that ends a sentence, not a link. A closing bracket goes only when it has no opening one inside. */
function trimEnd(url: string): string {
  let u = url;
  for (;;) {
    const last = u.at(-1) ?? '';
    if (/[.,;:!?'"*_~|>]/.test(last)) u = u.slice(0, -1);
    else if (last === ')' && count(u, '(') < count(u, ')')) u = u.slice(0, -1);
    else if (last === ']' && count(u, '[') < count(u, ']')) u = u.slice(0, -1);
    else if (last === '}' && count(u, '{') < count(u, '}')) u = u.slice(0, -1);
    else return u;
  }
}

function count(s: string, ch: string): number {
  return s.split(ch).length - 1;
}

/**
 * A link plain enough to show: https, an ordinary named host, no login part, no port, no
 * odd characters. Anything else is never made tappable, wherever it came from.
 */
export function isPlainLink(url: string): boolean {
  if (url.length > MAX_URL_CHARS || !/^https:\/\/[\x21-\x7e]+$/.test(url)) return false;
  if (/[\[\]<>"'`\\^{}|]/.test(url)) return false;
  // The part before the first slash, question mark or hash must be a bare host: no "@", no port.
  const authority = /^https:\/\/([^/?#]*)/.exec(url)?.[1] ?? '';
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i.test(authority)) return false;
  if (/(^|\.)xn--/i.test(authority)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && parsed.port === '' && parsed.hostname === authority.toLowerCase();
}

/**
 * The links the reader gave this turn that may be shown, best first: those on its
 * "Sources:" line, then those at the end of its fact lines. Each one is a piece of the
 * reader's text, unchanged. A link anywhere else in the result (in the answer line, or in a
 * note about a page that tried to give instructions) is not a source and is never shown.
 */
export function readerLinks(readerText: string): string[] {
  return [...new Set(readerItems(readerText).map((i) => i.url))];
}

/** One link of the reader's, with the site name the reader wrote before it on its "Sources:" line ('' when it wrote none). */
interface ReaderItem {
  url: string;
  name: string;
}

/** readerLinks with the names kept: the "Sources:" items first, then the fact lines. A link may stand in it twice. */
function readerItems(readerText: string): ReaderItem[] {
  const first: ReaderItem[] = [];
  const rest: ReaderItem[] = [];
  const MARK = String.raw`(?:[-*\u2022\u2013]|\d+[.)])`;
  // A real reader does not always keep the exact shape: a bold label, numbered facts, the
  // sources as a list under a bare "Sources:" line. Those are read too; nothing else is.
  const label = /^[\s*_#>-]*sources?\b[\s*_]*:[\s*_]*/i;
  const item = new RegExp(String.raw`^\s*(?:${MARK}\s+\S|<?https:\/\/\S+>?\s*$)`);
  let listed = false; // inside the list under a bare "Sources:" line
  for (const raw of readerText.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const head = label.exec(line);
    const source = head !== null || (listed && item.test(line) && !/^\W*note\b/i.test(line));
    // A fact line is "fact | as of ... | link": the date column must be there.
    const fact = !source && /\|\s*as of\b[^|]*\|[^|]*$/i.test(line);
    if (head) listed = line.slice(head[0].length).trim() === '';
    else if (listed && line.trim() !== '' && !source) listed = false;
    if (!source && !fact) continue;
    // On a fact line only the last column holds the link, and only its first one counts.
    const found = [...(source ? line : line.slice(line.lastIndexOf('|') + 1)).matchAll(SCHEME_URL)];
    for (const m of source ? found : found.slice(0, 1)) {
      // On a sources line a link counts only as an item: at the start, after a comma, or in
      // brackets after the site's name. A link in the middle of a sentence is not a source.
      const before = (source ? line : '').slice(0, m.index).replace(label, '');
      const item = (before.split(/[,;|]/).at(-1) ?? '').replace(/^\s*(?:[-*\u2022\u2013]|\d+[.)])\s*/, '').replace(/[\s(<\[:\u2013-]+$/, '');
      if (source && item.split(/\s+/).filter(Boolean).length > 3) continue;
      const url = trimEnd(m[0]);
      if (isPlainLink(url)) (source ? first : rest).push({ url, name: item });
    }
  }
  return [...first, ...rest];
}

function hostOf(url: string): string {
  return (/^https:\/\/([^/?#]*)/.exec(url)?.[1] ?? '').toLowerCase().replace(/^www\./, '');
}

/** "site.com" with the dots made harmless: no chat app links "site[.]com". */
function defang(host: string): string {
  return host.replace(/[.\u3002\uff0e\uff61]/g, '[.]');
}

function hostOfAny(link: string): string {
  return (/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/?#@]*@)?([^/?#:]*)/i.exec(link)?.[1] ?? '').replace(/\.+$/, '');
}

export interface Guarded {
  /** The reply with every link that is not allowed taken out or made untappable. */
  text: string;
  /** Allowed links the model wrote itself, in its order. */
  cited: string[];
}

/**
 * The one pass every guard below uses. `allowed` are this turn's reader links; with none
 * (mail, photo, file) no link survives as a link.
 * - An allowed link is reported in `cited`; `lift` also takes it out of the text, for the
 *   Sources block.
 * - Any other link with a scheme, or starting with www., goes: `keepName` leaves its site
 *   name behind in the untappable form "site[.]com" (for mail and files, where the owner may
 *   want to know which site a message points at); otherwise nothing is left.
 * - A bare site name stays only if it is the site of an allowed link and has no path.
 * A link never holds a quote or a backslash, so a directive's JSON stays valid.
 */
function scrub(text: string, allowed: readonly string[], keepName: boolean, lift: boolean): Guarded {
  const ok = new Set(allowed);
  const okHosts = new Set(allowed.map(hostOf));
  const cited: string[] = [];
  const name = (link: string) => {
    const host = hostOfAny(link);
    return keepName && host ? defang(host) : '';
  };
  const out = text.replace(LINK, (raw: string, ...rest: unknown[]) => {
    const g = rest.at(-1) as Record<string, string | undefined>;
    const after = text[(rest.at(-3) as number) + raw.length] ?? '';
    if (g.scheme !== undefined) {
      const url = trimEnd(raw);
      const tail = raw.slice(url.length);
      if (ok.has(url)) {
        if (!cited.includes(url)) cited.push(url);
        return lift ? tail : raw;
      }
      return name(url) + tail;
    }
    // A mailto: is a mail address, and mail addresses stay as they are.
    if (g.mailto !== undefined) return raw;
    if (g.ip !== undefined) return defang(g.ip);
    if (g.www !== undefined) {
      const url = trimEnd(raw);
      return name(url) + raw.slice(url.length);
    }
    const ending = g.ending ?? '';
    if (!isSite(ending, Boolean(g.path))) return raw;
    const host = `${g.labels ?? ''}${ending}`;
    // A source's own site may be named, but only bare: no path, port, query or fragment after it.
    if (!g.path && !/[:?#]/.test(after) && okHosts.has(host.toLowerCase().replace(/^www\./, ''))) return raw;
    // Written without a scheme it may be plain words ("M.Tech/B.Tech"), so the rest is kept, with its dots made harmless too.
    const path = g.path ? trimEnd(g.path) : '';
    return defang(host) + defang(path) + (g.path ?? '').slice(path.length);
  });
  return { text: out, cited };
}

/**
 * Takes links out of an answer written from outside text and tidies what they leave behind.
 * Allowed links are lifted out and returned in `cited`.
 */
export function guardLinks(text: string, allowed: readonly string[] = [], keepName = false): Guarded {
  const s = scrub(text, allowed, keepName, true);
  return { text: tidy(s.text), cited: s.cited };
}

/** What stands in a preview where a link was written. */
export const HELD_LINK = '\u2026';
/** A mail address or an @name: a chat app makes both tappable. */
const AT_NAME = /[\p{L}\p{N}._%+-]{0,64}@[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu;

/**
 * Live writing: the words of an answer that is still being written, with nothing in them that a chat app could turn into a link.
 * Which links he may tap is decided on the finished answer, so until then each one is only "\u2026", its site name too. The last word is
 * left out while it could still grow into a link ("evil.c"). A subnet ("10.0.0.0/24") and a file name ("report.pdf") stay.
 */
export function holdLinks(soFar: string): string {
  let from = soFar.length;
  while (from > 0 && !/\s/.test(soFar[from - 1]!)) from--;
  const text = /[.\u3002\uff0e\uff61:/@]/.test(soFar.slice(from)) ? soFar.slice(0, from) : soFar;
  return text
    .replace(LINK, (raw: string, ...rest: unknown[]) => {
      const g = rest.at(-1) as Record<string, string | undefined>;
      const url = trimEnd(raw);
      if (g.ip !== undefined && /^\/\d{1,2}$/.test(url.slice(g.ip.length))) return raw;
      if (g.ending !== undefined && !isSite(g.ending, Boolean(g.path))) return raw;
      return HELD_LINK + raw.slice(url.length);
    })
    .replace(AT_NAME, HELD_LINK);
}

/**
 * The same guard for the raw model reply, before the app reads its directives: links that are
 * not allowed go (also inside a REMIND, SEND_MAIL or ADD_EVENT line), allowed ones stay where
 * they are, and nothing else is touched.
 */
export function guardRawReply(reply: string, allowed: readonly string[] = [], keepName = false): string {
  const guard = (s: string) => scrub(s, allowed, keepName, false).text;
  // A directive's JSON can spell a link with escapes ("https:\/\/x", "x\u002ecom") that only
  // becomes a link once the app parses it. So each directive is parsed, its strings are
  // guarded, and it is written back; the card shows what was guarded.
  let out = '';
  let at = 0;
  for (const d of findDirectives(reply)) {
    let json: string;
    try {
      json = JSON.stringify(deep(JSON.parse(d.json), guard));
    } catch {
      json = guard(d.json);
    }
    out += `${guard(reply.slice(at, d.start))}[[${d.name} ${json}]]`;
    at = d.end;
  }
  return out + guard(reply.slice(at));
}

function deep(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map((x) => deep(x, f));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x, f)]));
  return v;
}

/** Plain links that already stand in the given text (what the owner typed or was shown). */
export function plainLinksIn(text: string): string[] {
  return [...new Set([...text.matchAll(SCHEME_URL)].map((m) => trimEnd(m[0])).filter(isPlainLink))];
}

/** The "Sources:" block under a web answer, or nothing when the reader gave no usable link. */
export function sourcesBlock(allowed: readonly string[], most: number = MAX_SOURCES): string {
  const shown = allowed.slice(0, most);
  return shown.length === 0 ? '' : `Sources:\n${shown.join('\n')}`;
}

/** Second-level endings that are not a site's own name: in "imd.gov.in" the name is "imd". */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'nic', 'res', 'gen', 'ind']);

/** The name a site goes by, taken from its address: "tech.yahoo.com" is "yahoo", "www.bbc.co.uk" is "bbc". */
function siteLabel(host: string): string {
  const labels = host.split('.').slice(0, -1);
  if (labels.length > 1 && SECOND_LEVEL.has(labels.at(-1)!)) labels.pop();
  return labels.at(-1) ?? '';
}

const lettersOf = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Where an answer first names a site, as a count of words from its start, or -1 when it does not.
 * A name is matched as whole words, written together or apart: "the-decoder" is found in
 * "the decoder", "Business Standard" in "business standard". Names under 3 letters are not looked for.
 */
function namedAt(words: readonly string[], names: readonly string[]): number {
  let at = -1;
  for (const name of names) {
    const want = lettersOf(name);
    if ([...want].length < 3) continue;
    for (let i = 0; i < words.length && (at < 0 || i < at); i++) {
      let joined = '';
      for (let n = 0; n < 4 && i + n < words.length && joined.length < want.length; n++) joined += words[i + n];
      if (joined === want) at = i;
    }
  }
  return at;
}

/**
 * The links for the Sources block of an answer written from one or more searches, best first
 * (the block shows the first MAX_SOURCES). Every link in it is one of readerLinks() of one of
 * `readerTexts`, unchanged: this only decides the order, never what may be shown.
 *
 * - First the sites the answer itself names, in the order it names them. A site is named by the
 *   name in its address ("techcrunch") or by the name the reader gave it on its "Sources:" line.
 * - Then the others, the best link of each search before the second of any: with three searches
 *   the block is not filled by the first search alone.
 * - One link per site before a second link of any site.
 *
 * With `namedOnly`, an answer that names its sites gets one link of each of those and no other: beside a line on one story
 * a page the line does not name is a page on something else (26 Dec 2026: a fuel price page under a cricket line).
 */
export function pickSources(answer: string, readerTexts: readonly string[], namedOnly = false): string[] {
  const lists = readerTexts.map(readerItems);
  const names = new Map<string, Set<string>>();
  const order: string[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const it = l[i];
      if (!it) continue;
      if (!names.has(it.url)) {
        names.set(it.url, new Set([siteLabel(hostOf(it.url))]));
        order.push(it.url);
      }
      if (it.name) names.get(it.url)!.add(it.name);
    }
  }
  const words = answer.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const at = new Map(order.map((url) => [url, namedAt(words, [...names.get(url)!])]));
  const cited = order.filter((u) => at.get(u)! >= 0).sort((a, b) => at.get(a)! - at.get(b)!);
  const only = namedOnly && cited.length > 0;
  const ranked = only ? cited : [...cited, ...order.filter((u) => at.get(u)! < 0)];
  const seen = new Set<string>();
  const firsts: string[] = [];
  const seconds: string[] = [];
  for (const url of ranked) {
    const host = hostOf(url);
    if (seen.has(host)) seconds.push(url);
    else {
      seen.add(host);
      firsts.push(url);
    }
  }
  return only ? firsts : [...firsts, ...seconds];
}

/** A fact line of the reader: what it says and the page it came from. */
const FACT_LINE = /^(.*?)\|\s*as of\b[^|]*\|([^|]*)$/i;
const TIMES: Record<string, number> = { k: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, t: 1e12, trillion: 1e12, lakh: 1e5, crore: 1e7, cr: 1e7 };
const FIGURE = /(?<![\p{L}\p{N}.:])([$\u20b9\u20ac\u00a3]?)(\d(?:[\d,]*\d)?(?:\.\d+)?)\s?(%|percent\b|per cent\b|(?:million|billion|trillion|lakh|crore|mn|bn|cr|[kmbt])\b)?(?![\p{N}:])/giu;

/** A figure and the size of its last written digit: "$1.7b" is 1.7e9 to the nearest 1e8. */
export interface Figure {
  n: number;
  step: number;
}

/** The figures of a text that say something: money, shares, and numbers of three digits or more. Days, clock times and years do not. */
export function figuresOf(text: string): Figure[] {
  const out: Figure[] = [];
  for (const [, money, digits, unit = ''] of text.matchAll(FIGURE)) {
    const n = Number(digits!.replace(/,/g, ''));
    const year = !money && !unit && !digits!.includes(',') && n >= 1900 && n <= 2100;
    if (!Number.isFinite(n) || year || !(money || unit || digits!.includes('.') || n >= 100)) continue;
    const times = TIMES[unit.toLowerCase()] ?? 1;
    out.push({ n: n * times, step: times / 10 ** (digits!.split('.')[1]?.length ?? 0) });
  }
  return out;
}

/** Is `told` the page's figure? Rounded to the digits it is told with (19.35% told as 19%, 48,900 as $49k), or a hundredth away at most. */
export const sameFigure = (told: Figure, page: Figure): boolean => {
  const off = Math.abs(told.n - page.n);
  return off <= Math.max(Math.abs(told.n), Math.abs(page.n)) * 0.01 || (told.step > page.step && off <= (told.step / 2) * 1.000001);
};
export const contentWords = (text: string): Set<string> => new Set(text.toLowerCase().split(/[^\p{L}]+/u).filter((w) => [...w].length >= 5).map((w) => w.replace(/(?:ing|ed|es|s)$/, '')));

/** The reader's fact lines that have a page of their own, a link that may be shown. */
function factsOf(readerText: string): { text: string; url: string }[] {
  return readerText.split('\n').flatMap((line) => {
    const m = FACT_LINE.exec(line.replace(/\r$/, ''));
    const link = m ? trimEnd([...m[2]!.matchAll(SCHEME_URL)][0]?.[0] ?? '') : '';
    return m && link && isPlainLink(link) ? [{ text: m[1]!, url: link }] : [];
  });
}

/**
 * The reader's result without what no page is named for. In real Telegram on 26 Dec an answer said "one says inflows drove the rally,
 * another says december saw about $1.7b of net outflows", and none of the pages linked under it said so. Above "Facts:" a sentence goes
 * when a figure in it stands in no fact line with a page, or when it says that sources disagree while the facts are from one page only.
 * Everything else stays as written, and a result with no such fact line is left alone.
 */
export function onlySourced(readerText: string): string {
  const facts = factsOf(readerText);
  const lines = readerText.split('\n');
  const from = lines.findIndex((l) => /^[\s*_#>-]*facts\b[\s*_]*:/i.test(l));
  if (facts.length === 0 || from <= 0) return readerText;
  const known = facts.flatMap((f) => figuresOf(f.text));
  const pages = new Set(facts.map((f) => f.url)).size;
  const holds = (sentence: string): boolean =>
    figuresOf(sentence).every((n) => known.some((k) => sameFigure(n, k))) &&
    (pages > 1 || !/\b(?:disagree\w*|differ|conflict\w*|(?:one|another) (?:source |site |page )?says)\b/i.test(sentence));
  const top = lines
    .slice(0, from)
    .map((l) => l.split(/(?<=[.!?;])\s+/).filter(holds).join(' '))
    .filter((l, i) => l !== '' || lines[i]!.trim() === '');
  return [...top, ...lines.slice(from)].join('\n');
}

/**
 * The links under a web answer: the page of every fact the answer uses, then pickSources' own order up to MAX_SOURCES. A fact is used when
 * the answer has one of its figures, or most of its longer words; a site the answer names is linked as well. A page is left out only when each fact it holds has another page shown,
 * so a claim in the answer is never without its page. More than MAX_SOURCES are shown only when the answer's facts need them.
 */
export function sourcesFor(answer: string, readerTexts: readonly string[]): string[] {
  const ranked = pickSources(answer, readerTexts);
  const figures = figuresOf(answer);
  const words = contentWords(answer);
  const facts = readerTexts.flatMap(factsOf).filter((f) => ranked.includes(f.url));
  const uses = (f: { text: string }): boolean => {
    const own = [...contentWords(f.text)];
    return figuresOf(f.text).some((n) => figures.some((a) => sameFigure(a, n))) || (own.length >= 2 && own.filter((w) => words.has(w)).length * 2 > own.length);
  };
  // What a page is needed for: each figure of the answer it holds, and each fact without a figure that the answer tells.
  const needs = new Map<string, Set<string>>();
  for (const f of facts.filter(uses)) {
    const hit = figures.filter((a) => figuresOf(f.text).some((n) => sameFigure(a, n)));
    const keys = hit.length > 0 ? hit.map((a) => String(a.n)) : [f.text];
    needs.set(f.url, new Set([...(needs.get(f.url) ?? []), ...keys]));
  }
  // A site the answer names by name is linked too ("coingecko had btc around $49,300"), its best page.
  const said = answer.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const nameOf = new Map<string, string[]>();
  for (const it of readerTexts.flatMap(readerItems)) if (it.name) nameOf.set(it.url, [...(nameOf.get(it.url) ?? []), it.name]);
  const hosts = new Set<string>();
  for (const url of ranked) {
    const host = hostOf(url);
    if (hosts.has(host) || namedAt(said, [siteLabel(host), ...(nameOf.get(url) ?? [])]) < 0) continue;
    hosts.add(host);
    needs.set(url, new Set([...(needs.get(url) ?? []), `site ${host}`]));
  }
  const open = new Set([...needs.values()].flatMap((s) => [...s]));
  const must: string[] = [];
  while (open.size > 0 && must.length < MOST_SOURCES) {
    const gain = (u: string): number => [...(needs.get(u) ?? [])].filter((k) => open.has(k)).length;
    const best = ranked.reduce((a, b) => (gain(b) > gain(a) ? b : a));
    if (gain(best) === 0) break;
    must.push(best);
    for (const k of needs.get(best)!) open.delete(k);
  }
  const fill = ranked.filter((u) => !must.includes(u)).slice(0, Math.max(0, MAX_SOURCES - must.length));
  return ranked.filter((u) => must.includes(u) || fill.includes(u));
}

/** One named link in a message: `offset` and `length` count UTF-16 units, as chat apps do. */
export interface NamedLink {
  offset: number;
  length: number;
  url: string;
}

/**
 * A message that is exactly the app's Sources block, as short named links: "Sources: site.com · other.org",
 * each name tappable and opening the full link of its line. The name is the link's own site, worked out
 * here, so a name can never point anywhere but its own site. Anything that is not exactly the block
 * (a line more, a link that is not plain) gives undefined, and the message goes out as written.
 */
export function namedSources(text: string): { text: string; links: NamedLink[] } | undefined {
  const rows = text.split('\n');
  if (rows[0] !== 'Sources:' || rows.length < 2 || rows.length > MOST_SOURCES + 1) return undefined;
  const urls = rows.slice(1);
  if (!urls.every(isPlainLink)) return undefined;
  let out = 'Sources: ';
  const links: NamedLink[] = [];
  for (const [i, url] of urls.entries()) {
    const host = new URL(url).hostname;
    const name = host.split('.').length > 2 ? host.replace(/^www\./, '') : host;
    if (i > 0) out += ' \u00b7 ';
    links.push({ offset: out.length, length: name.length, url });
    out += name;
  }
  return { text: out, links };
}

/** What a removed link leaves behind: empty brackets, a dangling label, doubled spaces. */
function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/\[([^\]\n]*)\]\(\s*\)/g, '$1')
        .replace(/\(\s*\)|\[\s*\]|<\s*>/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+([.,;:!?])/g, '$1')
        .replace(/[ \t]+$/g, ''),
    )
    .filter((line, i, all) => {
      // A list mark or a "Sources:" label with nothing after it is dropped; so is a second empty line in a row.
      const t = line.trim();
      if (t !== '' && /^(?:[-*•]|\d+[.)])?[\s,;|-]*(?:(?:sources?|links?|source links?|read more|more)[\s:,;|-]*)?$/i.test(t)) return false;
      return !(line.trim() === '' && (all[i - 1] ?? '').trim() === '');
    })
    .join('\n')
    .trim();
}

/**
 * The answer the owner sees for a web lookup: the model's words with every link taken out,
 * then a "Sources:" block of 1 to 3 plain links, each from this turn's reader result, in the
 * reader's own order. The model has no say in which are shown. With no usable link in the
 * reader's result there is no block.
 */
export function withSources(answer: string, readerText: string): string {
  const allowed = readerLinks(readerText);
  const g = guardLinks(answer, allowed);
  // An answer that was only a source link ("yeh lo: <link>") still gets the block.
  if (!g.text && g.cited.length === 0) return '';
  return [g.text, sourcesBlock(allowed)].filter(Boolean).join('\n\n');
}

/** For text the app passes on where no link is wanted at all (the morning brief's weather, speech). */
export function withoutLinks(text: string): string {
  return guardLinks(text).text;
}
