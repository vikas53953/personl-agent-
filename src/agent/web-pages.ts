// Which page a fact of the web reader stands on, checked against the text the reader really got.
// A WebSearch gives back a list of links and then a summary in which most sentences name no page, so the reader had to guess the page of
// a figure: on 27 Dec 2026 a true "down 46.1%" went out with a link that did not hold it, and the same story got another site each time.
import { contentWords, figuresOf, isPlainLink, sameFigure } from '../links.js';

export interface WebRead {
  /** The pages that were opened, with what was read from each. */
  pages: { url: string; text: string }[];
  /** All the text the searches gave back. */
  searched: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const textOf = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (isObj(x) && typeof x.text === 'string' ? x.text : '')).join('\n') : '');
const siteOf = (url: string): string => (/^https?:\/\/([^/?#]*)/i.exec(url)?.[1] ?? '').toLowerCase().replace(/^www\./, '');
/** One page under its usual spellings: with or without "www.", a closing slash or a mark after "#". */
const same = (url: string): string => url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/#.*$/, '').replace(/\/$/, '');

/** What comes back, as an ordinary result, for a page that did not open or that only points to another address. */
const REFUSED = /^\s*(?:the server returned HTTP \d{3}|redirect detected|(?:claude code is )?unable to fetch|error\b)/i;

/** Reads the output of the reader's process: each tool call and what came back for it. */
export function webRead(stdout: string): WebRead {
  const calls = new Map<string, { name: string; url: string }>();
  const pages: WebRead['pages'] = [];
  const searched: string[] = [];
  for (const line of stdout.split('\n')) {
    if (!/"tool_(?:use|result)"/.test(line)) continue;
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObj(o) || (o.type !== 'assistant' && o.type !== 'user') || !isObj(o.message) || !Array.isArray(o.message.content)) continue;
    for (const c of o.message.content as unknown[]) {
      if (!isObj(c)) continue;
      if (c.type === 'tool_use' && typeof c.id === 'string' && typeof c.name === 'string') calls.set(c.id, { name: c.name, url: isObj(c.input) && typeof c.input.url === 'string' ? c.input.url : '' });
      if (c.type !== 'tool_result' || c.is_error === true || typeof c.tool_use_id !== 'string') continue;
      const call = calls.get(c.tool_use_id);
      if (call?.name === 'WebSearch') searched.push(textOf(c.content));
      const got = textOf(c.content);
      if (call?.name === 'WebFetch' && call.url && !REFUSED.test(got)) pages.push({ url: call.url, text: got });
    }
  }
  return { pages, searched: searched.join('\n') };
}

/**
 * What came back for a page is a small model's own words, and those also say what is NOT on it: "the page doesn't mention that bitcoin
 * fell 46.1%". Such a clause holds the very words of the fact it denies, so it is taken out before anything is looked for.
 */
const DENIES = new RegExp(
  String.raw`\b(?:page|article|content|text|site|source|snapshot|excerpt|summary|result)s?\b.*\b(?:not|no|none|never|without|lacks?|omits?|cannot|\w+n['\u2019]t)\b` +
    String.raw`|\b(?:(?:do|does|did|is|are|was|were|can|could|has|have) ?not|cannot|\w+n['\u2019]t)\s+(?:\w+\s+){0,2}(?:mention|includ|contain|show|provid|stat|say|said|list|giv|specif|appear|available|find|found|see|report|cover|confirm|present|refer)\w*` +
    String.raw`|\b(?:no|without|nothing)\s+(?:\w+\s+){0,2}(?:mention|information|data|reference|detail|figure|sign|evidence|about)\w*`,
  'i',
);
const ABOUT_PAGE = /\b(?:page|article|content|text|source|snapshot|excerpt)s?\s+(?:\w+\s+)?(?:(?:do|does|did)(?: not|n['\u2019]t)|never|cannot|can['\u2019]?t)\s+(?:\w+\s+)?(?:mention|includ|contain|stat|say|list|giv|report|cover|confirm|provid|show)\w*/i;
export function withoutDenials(text: string, denies: RegExp = DENIES): string {
  return text
    .split(/(?<=[.!?;])\s+|\n|[()]|,?\s+(?:but|though|although|however|while|whereas)\b,?\s*|\s+and\s+(?=(?:it |the page )?(?:lists?|shows?|says|gives|reports|states|puts|names|only|starts?)\b)/i)
    .filter((c) => !denies.test(c))
    .join('\n');
}

/** Does the text say the fact? All its figures are there, and enough of its longer words: half of them, a third beside a figure. */
function says(given: string, fact: string): boolean {
  // A fact that says itself what is missing ("no score yet, starts at 19:00") is looked for in all of the text.
  // But a clause that is about the page ("the page doesn't mention ...") denies, whatever the fact says.
  const text = /\b(?:not|no|none|never|without)\b|n['\u2019]t\b/i.test(fact) ? withoutDenials(given, ABOUT_PAGE) : withoutDenials(given);
  const figures = figuresOf(fact);
  const there = figuresOf(text);
  if (!figures.every((f) => there.some((t) => sameFigure(f, t)))) return false;
  const own = [...contentWords(fact)];
  const words = contentWords(text);
  return own.filter((w) => words.has(w)).length >= own.length / (figures.length > 0 ? 3 : 2);
}

/** Does a line of the search summary that names the site say the fact? The list of links names every site and says nothing. */
function summarySays(searched: string, url: string, fact: string): boolean {
  const labels = siteOf(url).split('.');
  const name = labels.length > 1 ? labels.at(-2)! : '';
  const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return (
    [...name].length >= 3 &&
    summaryOf(searched)
      .split('\n')
      .some((l) => letters(l).includes(letters(name)) && says(l, fact))
  );
}

const summaryOf = (searched: string): string => searched.split('\n').filter((l) => !/^\s*(?:Links:|Web search results)/i.test(l)).join('\n');
const FACT = /^(.*?)(\|\s*as of\b[^|]*\|)([^|]*)$/i;
const FACTS = /^[\s*_#>-]*facts\b[\s*_]*:/i;
/** Beside a fact when no page could be opened at all: it goes on without a link, and he is told so. */
export const NO_PAGE = 'only in the search summary, no page opened';
const NOTHING = 'Nothing reliable found.';
const SOURCES = /^[\s*_#>-]*sources?\b[\s*_]*:/i;

const factOf = (m: RegExpExecArray): string => m[1]!.replace(/^\s*(?:[-*\u2022\u2013]|\d+[.)])\s*/, '');
const linkOf = (m: RegExpExecArray): string => /https?:\/\/[^\s<>)\]]+/.exec(m[3]!)?.[0] ?? '';

/** The page a fact line stands on: its own when that says it, else an opened page that does. */
function pageOf(m: RegExpExecArray, read: WebRead): string | undefined {
  const fact = factOf(m);
  const url = linkOf(m);
  if (url !== '' && (read.pages.some((p) => same(p.url) === same(url) && says(p.text, fact)) || summarySays(read.searched, url, fact))) return url;
  return read.pages.find((p) => isPlainLink(p.url) && says(p.text, fact))?.url;
}

/**
 * The reader's result with every fact beside a page that says it. A fact whose own page does not say it gets the opened page that does;
 * a fact on no page is left out, with the sentences above that tell it and the sources nothing stands on any more.
 * When no linked fact has a page (the sites refused, or none that opened has the answer), the facts the search summary says go on marked NO_PAGE, with no link.
 * With no fact line under "Facts:" nothing was found. A result in another shape, or a run whose tool results can't be read, is left as it is.
 */
export function onlyFromPages(text: string, read: WebRead): { text: string; moved: number; dropped: number } {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  if (read.pages.length === 0 && read.searched === '') return { text, moved: 0, dropped: 0 };
  // "Facts: - None. The search summary mentioned ..." with "Nothing reliable found." under it told headlines no page was opened for.
  if (!lines.some((l) => FACT.test(l))) {
    const none = lines.some((l) => FACTS.test(l)) || /nothing reliable found/i.test(text);
    return { text: none ? NOTHING : text, moved: 0, dropped: 0 };
  }
  const summary = summaryOf(read.searched);
  const paged = lines.some((l) => {
    const m = FACT.exec(l);
    return m !== null && linkOf(m) !== '' && pageOf(m, read) !== undefined;
  });
  const kept: string[] = [];
  const gone: string[] = [];
  const urls = new Set<string>();
  let moved = 0;
  let loose = 0;
  let inFacts = false;
  const body = lines.flatMap((line) => {
    const m = FACT.exec(line);
    if (FACTS.test(line)) inFacts = true;
    else if (SOURCES.test(line)) inFacts = false;
    if (!m) {
      // An item among the facts with no date and no page is no fact.
      if (!inFacts || !/^\s*(?:[-*\u2022\u2013]|\d+[.)])\s/.test(line)) return [line];
      loose++;
      return [];
    }
    const fact = factOf(m);
    const page = pageOf(m, read);
    if (page === undefined && !paged && says(summary, fact)) {
      kept.push(fact);
      return [`${m[1]}${m[2]} ${NO_PAGE}`];
    }
    if (page === undefined) {
      gone.push(fact);
      return [];
    }
    kept.push(fact);
    urls.add(page);
    if (page === linkOf(m)) return [line];
    moved++;
    return [`${m[1]}${m[2]} ${page}`];
  });
  if (kept.length === 0) return { text: NOTHING, moved: 0, dropped: gone.length + loose };
  if (paged && moved + gone.length === 0) return { text: loose > 0 ? body.join('\n') : text, moved, dropped: loose };
  const share = (sentence: Set<string>, fact: string): number => [...contentWords(fact)].filter((w) => sentence.has(w)).length;
  const tellsGone = (sentence: string): boolean => {
    const words = contentWords(sentence);
    const most = (facts: string[]): number => Math.max(0, ...facts.map((f) => share(words, f)));
    return gone.length > 0 && most(gone) >= 2 && most(gone) > most(kept);
  };
  const head = body.findIndex((l) => FACTS.test(l));
  const top = body.slice(0, Math.max(0, head)).flatMap((l) => {
    const left = l.split(/(?<=[.!?;])\s+/).filter((s) => !tellsGone(s)).join(' ');
    return left === '' && l.trim() !== '' ? [] : [left];
  });
  const rest = body.slice(Math.max(0, head)).filter((l) => !SOURCES.test(l) && !/^\s*(?:[-*\u2022]\s*)?(?:[^|]{0,60}\()?https?:\/\/\S+\)?,?\s*$/.test(l));
  while (rest.at(-1)?.trim() === '') rest.pop();
  if (urls.size === 0) return { text: [...top, ...rest].join('\n'), moved, dropped: gone.length + loose };
  return { text: [...top, ...rest, `Sources: ${[...urls].map((u) => `${siteOf(u)} (${u})`).join(', ')}`].join('\n'), moved, dropped: gone.length + loose };
}
