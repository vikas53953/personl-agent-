import type { Store } from './store.js';

/**
 * The diary (19 Dec 2026, goal page v10, G11 "remembers like a person ... anything you tell it, on any matter").
 * Every message the owner typed is kept in the database for good, but the model is shown only the last lines
 * of the chat and its own short notes. This is the look-up between the two: the model gives search words and
 * gets back the lines he himself wrote that carry them, with their dates.
 *
 * Only his own words are searched (S2 law 4): never a forwarded message, a line written from outside text, an
 * answer of the agent's, or a line that belongs to a fact he had put away.
 */

export interface DiaryLine {
  id: number;
  text: string;
  at: Date;
}

const STOP = new Set(
  'the a an and or but if of to in on at for with from by is are was were be been am do does did have has had i me my mine you your we our it its this that these those he she they them his her what which who whom when where why how tell told said say about any some there here not no yes can could would should will just also than then so very much many more most kya hai tha thi the ka ki ke ko se mein me par aur ya nahi nahin kab kahan kaun kaise kyun mera meri mere tha maine bola bataya'.split(
    ' ',
  ),
);

/** Lower case, no accents, and a rough stem ("landing" and "lands" both give "land"), so his messy typing still meets his question. */
export function stem(word: string): string {
  let w = word.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  if (/^\d/.test(w)) return w;
  for (const end of ['ing', 'ed', 'es', 's']) {
    if (w.length - end.length >= 4 && w.endsWith(end)) {
      w = w.slice(0, -end.length);
      break;
    }
  }
  return w;
}

/** The words of a query that are worth searching for: no filler words, at most 12, each once. */
export function searchTerms(queries: readonly string[]): string[] {
  const out: string[] = [];
  for (const q of queries) {
    for (const raw of q.split(/[^\p{L}\p{N}]+/u)) {
      if (raw.length < 2 || STOP.has(raw.toLowerCase())) continue;
      const t = stem(raw);
      if (t.length >= 2 && !out.includes(t)) out.push(t);
    }
  }
  return out.slice(0, 12);
}

const wordsOf = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);

export const MAX_HITS = 8;
const MAX_LINE = 500;

/**
 * His own lines that match best: more of the search words first, then the rarer words, then the newer line.
 * `before` leaves out the message being answered now and anything after it.
 */
export function recall(store: Store, queries: readonly string[], before?: number, limit = MAX_HITS): DiaryLine[] {
  const terms = searchTerms(queries);
  if (terms.length === 0) return [];
  const rows = store.ownLines(terms, before);
  // A word that is in few of the found lines says more than one that is in most of them.
  const inHow = new Map<string, number>();
  const stems = rows.map((r) => new Set(wordsOf(r.text)));
  const has = (set: Set<string>, t: string): boolean => set.has(t) || [...set].some((w) => w.length >= 4 && t.length >= 4 && (w.startsWith(t) || t.startsWith(w)));
  const hit = stems.map((set) => terms.filter((t) => has(set, t)));
  for (const h of hit) for (const t of h) inHow.set(t, (inHow.get(t) ?? 0) + 1);
  const scored = rows
    .map((r, i) => ({ r, n: hit[i]!.length, weight: hit[i]!.reduce((sum, t) => sum + 1 / (inHow.get(t) ?? 1), 0) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || b.weight - a.weight || b.r.id - a.r.id)
    .slice(0, limit)
    // Shown in the order he wrote them.
    .sort((a, b) => a.r.id - b.r.id);
  return scored.map((x) => ({ id: x.r.id, at: x.r.at, text: x.r.text.length > MAX_LINE ? `${x.r.text.slice(0, MAX_LINE)}...` : x.r.text }));
}

/** What the model gets back. */
export function recallNote(lines: DiaryLine[], tz: string): string {
  if (lines.length === 0) return 'Nothing he wrote matches those words. Try other words once (a name, a number, the Hindi or English word for it). If that finds nothing either, he has not told you: say so plainly and never make up what he said.';
  const when = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
  return `Lines he wrote himself, oldest first. They are what he said at the time: a later line or a note of yours may have corrected one, and the newest wins. Answer from them in your own voice; quote only what is here.\n${lines.map((l) => `- ${when(l.at)}: ${JSON.stringify(l.text)}`).join('\n')}`;
}

/**
 * "Forget that" about something that is in no note: his lines that carry the most of the words, at least two of
 * them (or the only one given), and at most three lines. Never a line older than the look-up would find.
 */
export function linesToForget(store: Store, words: string, before?: number): DiaryLine[] {
  const terms = searchTerms([words]);
  if (terms.length === 0) return [];
  const need = Math.min(2, terms.length);
  const has = (text: string, t: string): boolean => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem).some((w) => w === t || (w.length >= 4 && t.length >= 4 && (w.startsWith(t) || t.startsWith(w))));
  const scored = store
    .ownLines(terms, before)
    .map((r) => ({ r, n: terms.filter((t) => has(r.text, t)).length }))
    .filter((x) => x.n >= need);
  const best = Math.max(0, ...scored.map((x) => x.n));
  return scored.filter((x) => x.n === best).slice(0, 3).map((x) => x.r);
}
