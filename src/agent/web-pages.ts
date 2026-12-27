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
      if (call?.name === 'WebFetch' && call.url) pages.push({ url: call.url, text: textOf(c.content) });
    }
  }
  return { pages, searched: searched.join('\n') };
}

/** Does the text say the fact? All its figures are there, and enough of its longer words: half of them, a third beside a figure. */
function says(text: string, fact: string): boolean {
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
    searched
      .split('\n')
      .filter((l) => !/^\s*(?:Links:|Web search results)/i.test(l))
      .some((l) => letters(l).includes(letters(name)) && says(l, fact))
  );
}

const FACT = /^(.*?)(\|\s*as of\b[^|]*\|)([^|]*)$/i;
const SOURCES = /^[\s*_#>-]*sources?\b[\s*_]*:/i;

/**
 * The reader's result with every fact beside a page that says it. A fact whose own page does not say it gets the opened page that does;
 * a fact on no page is left out, with the sentences above that tell it and the sources nothing stands on any more.
 * A result with no fact lines, or a run whose tool results can't be read, is left as it is.
 */
export function onlyFromPages(text: string, read: WebRead): { text: string; moved: number; dropped: number } {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  if ((read.pages.length === 0 && read.searched === '') || !lines.some((l) => FACT.test(l))) return { text, moved: 0, dropped: 0 };
  const kept: string[] = [];
  const gone: string[] = [];
  const urls = new Set<string>();
  let moved = 0;
  const body = lines.flatMap((line) => {
    const m = FACT.exec(line);
    if (!m) return [line];
    const fact = m[1]!.replace(/^\s*(?:[-*\u2022\u2013]|\d+[.)])\s*/, '');
    const url = /https?:\/\/[^\s<>)\]]+/.exec(m[3]!)?.[0] ?? '';
    const own = read.pages.filter((p) => same(p.url) === same(url));
    let page = url !== '' && (own.some((p) => says(p.text, fact)) || summarySays(read.searched, url, fact)) ? url : undefined;
    if (page === undefined) {
      page = read.pages.find((p) => isPlainLink(p.url) && says(p.text, fact))?.url;
      if (page !== undefined) moved++;
    }
    if (page === undefined) {
      gone.push(fact);
      return [];
    }
    kept.push(fact);
    urls.add(page);
    return [page === url ? line : `${m[1]}${m[2]} ${page}`];
  });
  if (kept.length === 0) return { text: 'Nothing reliable found.', moved: 0, dropped: gone.length };
  if (moved + gone.length === 0) return { text, moved, dropped: 0 };
  const share = (sentence: Set<string>, fact: string): number => [...contentWords(fact)].filter((w) => sentence.has(w)).length;
  const tellsGone = (sentence: string): boolean => {
    const words = contentWords(sentence);
    const most = (facts: string[]): number => Math.max(0, ...facts.map((f) => share(words, f)));
    return gone.length > 0 && most(gone) >= 2 && most(gone) > most(kept);
  };
  const head = body.findIndex((l) => /^[\s*_#>-]*facts\b[\s*_]*:/i.test(l));
  const top = body.slice(0, Math.max(0, head)).flatMap((l) => {
    const left = l.split(/(?<=[.!?;])\s+/).filter((s) => !tellsGone(s)).join(' ');
    return left === '' && l.trim() !== '' ? [] : [left];
  });
  const rest = body.slice(Math.max(0, head)).filter((l) => !SOURCES.test(l) && !/^\s*(?:[-*\u2022]\s*)?(?:[^|]{0,60}\()?https?:\/\/\S+\)?,?\s*$/.test(l));
  while (rest.at(-1)?.trim() === '') rest.pop();
  return { text: [...top, ...rest, `Sources: ${[...urls].map((u) => `${siteOf(u)} (${u})`).join(', ')}`].join('\n'), moved, dropped: gone.length };
}
