/**
 * Links the owner can tap (feel milestone M4).
 *
 * The rule the app keeps, whatever the model writes: a link is shown as a link only if it
 * stood, character for character, in the web reader's result for this very turn. Every other
 * link in a reply written from outside text (a web page, a mail, a photo, a file) is taken
 * out or made untappable. The model never chooses what becomes tappable.
 */

/** At most this many links under a web answer. */
export const MAX_SOURCES = 3;
const MAX_URL_CHARS = 300;

const LINK_CHARS = String.raw`[^\s<>"'` + '`' + String.raw`\\]`;
/**
 * Every shape a chat app may turn into a link, in one pattern so a link is read once, whole:
 * - scheme: anything with a scheme and two slashes (https://, http://, tg://, ftp://)
 * - mailto: a mailto: address
 * - www: "www.site.com/page" without a scheme
 * - a bare site name with an optional path: "site.com", "sub.site.co.in/page"
 */
const LINK = new RegExp(
  [
    String.raw`(?<scheme>[a-z][a-z0-9+.-]{0,30}:\/\/${LINK_CHARS}+)`,
    String.raw`(?<mailto>mailto:${LINK_CHARS}+)`,
    String.raw`(?<![\p{L}\p{N}@./:_-])(?<www>www\.${LINK_CHARS}+)`,
    String.raw`(?<![\p{L}\p{N}@./:_-])(?<labels>(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+)(?<ending>\p{L}[\p{L}\p{N}-]*)(?![\p{L}\p{N}@-])(?<path>\/${LINK_CHARS}*)?`,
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
 * Longer endings that are file types, not sites: "report.pdf" stays as it is. Any other
 * ending of three letters or more is treated as a site, because new site endings appear
 * all the time and a missed one would be a tappable link.
 */
const FILE_ENDINGS = new Set(
  `pdf txt doc docx xls xlsx ppt pptx csv tsv json xml html htm jpg jpeg png gif bmp svg webp heic mp3 mp4 m4a wav ogg oga opus
   mkv avi webm tsx jsx css scss yaml yml log exe msi apk ipa rar tar tgz bat ps1 sql ini cfg conf env lock toml rtf odt ods
   epub ics vcf eml`
    .split(/\s+/)
    .filter(Boolean),
);

function isSiteEnding(ending: string): boolean {
  const end = ending.toLowerCase();
  if (end.length < 2) return false;
  if (end.length === 2) return COUNTRY_ENDINGS.has(end);
  return !FILE_ENDINGS.has(end);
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
  const first: string[] = [];
  const rest: string[] = [];
  for (const line of readerText.split('\n')) {
    const source = /^\s*sources?\s*:/i.test(line);
    const fact = /^\s*[-*\u2022]\s.*\|\s*\S+\s*$/.test(line);
    if (!source && !fact) continue;
    // On a fact line only the last column is the link.
    const part = source ? line : line.slice(line.lastIndexOf('|') + 1);
    for (const m of part.matchAll(SCHEME_URL)) {
      const url = trimEnd(m[0]);
      if (isPlainLink(url)) (source ? first : rest).push(url);
    }
  }
  return [...new Set([...first, ...rest])];
}

function hostOf(url: string): string {
  return (/^https:\/\/([^/?#]*)/.exec(url)?.[1] ?? '').toLowerCase().replace(/^www\./, '');
}

/** "site.com" with the dots made harmless: no chat app links "site[.]com". */
function defang(host: string): string {
  return host.replace(/\./g, '[.]');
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
    if (g.scheme !== undefined) {
      const url = trimEnd(raw);
      const tail = raw.slice(url.length);
      if (ok.has(url)) {
        if (!cited.includes(url)) cited.push(url);
        return lift ? tail : raw;
      }
      return name(url) + tail;
    }
    if (g.mailto !== undefined) return '';
    if (g.www !== undefined) {
      const url = trimEnd(raw);
      return name(url) + raw.slice(url.length);
    }
    const ending = g.ending ?? '';
    if (!isSiteEnding(ending)) return raw;
    const host = `${g.labels ?? ''}${ending}`;
    if (!g.path && okHosts.has(host.toLowerCase().replace(/^www\./, ''))) return raw;
    // The path of a link that is not allowed is not kept: it is where a trap would be.
    return defang(host) + (g.path ? g.path.slice(trimEnd(g.path).length) : '');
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

/**
 * The same guard for the raw model reply, before the app reads its directives: links that are
 * not allowed go (also inside a REMIND, SEND_MAIL or ADD_EVENT line), allowed ones stay where
 * they are, and nothing else is touched.
 */
export function guardRawReply(reply: string, allowed: readonly string[] = [], keepName = false): string {
  return scrub(reply, allowed, keepName, false).text;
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
      if (/^\s*(?:[-*•]|\d+[.)])?\s*(?:(?:sources?|links?|source links?|read more|more)\s*[:\-]?)?\s*[,;|-]*\s*$/i.test(line) && line.trim() !== '') return false;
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
  if (!g.text) return '';
  const shown = allowed.slice(0, MAX_SOURCES);
  if (shown.length === 0) return g.text;
  return `${g.text}\n\nSources:\n${shown.join('\n')}`;
}

/** For text the app passes on where no link is wanted at all (the morning brief's weather, speech). */
export function withoutLinks(text: string): string {
  return guardLinks(text).text;
}
