import { holdsSecret } from './memory.js';
import type { Store } from './store.js';

/**
 * The diary (19 Dec 2026, goal page v10, G11 "remembers like a person ... anything you tell it, on any matter").
 * Every message the owner typed is kept in the database for good, but the model is shown only the last lines
 * of the chat and its own short notes. This is the look-up between the two: the model gives search words and
 * gets back the lines he himself wrote that carry them, with their dates.
 *
 * Only his own words are searched (S2 law 4): never a forwarded message, a line written from outside text, an
 * answer of the agent's, a line that came with a photo or file, or a line that belongs to a fact he had put away.
 * A line that holds a secret (a PIN, an OTP, a card or account number) is never handed back.
 */

export interface DiaryLine {
  id: number;
  text: string;
  at: Date;
  /** It was not found itself: he wrote it right after a line that was. */
  beside?: true;
}

export const STOP = new Set(
  'the a an and or but if of to in on at for with from by is are was were be been do does did have has had i me my you your we our its this that these those he she they them his her what which whom when where why how tell told said say about any some there here not yes could would should just also than then so very much many most kya hai tha thi ka ki ke ko se mein me aur ya nahi nahin kab kahan kaun kaise kyun mera meri mere maine bola bataya'.split(
    ' ',
  ),
);

/**
 * Lower case, no accents, and a rough stem, so his messy typing still meets his question:
 * "landing" and "lands" give "land", "quitting" and "quit" give "quit", "moving" and "move" give "mov",
 * "married" and "marry" give "marr".
 */
export function stem(word: string): string {
  let w = word.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  if (/^\d/.test(w) || w.length < 4) return w;
  if (w.length >= 5 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length >= 5 && w.endsWith('ied')) w = `${w.slice(0, -3)}y`;
  else
    for (const end of ['ing', 'ed', 'es', 's']) {
      if (w.length - end.length >= 3 && w.endsWith(end) && !(end === 's' && w.endsWith('ss'))) {
        w = w.slice(0, -end.length);
        break;
      }
    }
  // "quitt" -> "quit"
  if (w.length >= 4 && w.at(-1) === w.at(-2) && !/[aeiou]/.test(w.at(-1)!)) w = w.slice(0, -1);
  // "move" -> "mov", "marry" -> "marr": the part both forms share
  if (w.length >= 4 && /[ey]$/.test(w)) w = w.slice(0, -1);
  return w;
}

/** The words of a query that are worth searching for: no filler words, at most 8, each once. */
export function searchTerms(queries: readonly string[]): string[] {
  const out: string[] = [];
  for (const q of queries) {
    for (const raw of q.split(/[^\p{L}\p{N}]+/u)) {
      if (!raw || STOP.has(raw.toLowerCase())) continue;
      const t = stem(raw);
      if (t && !out.includes(t)) out.push(t);
    }
  }
  return out.slice(0, 8);
}

const wordsOf = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);
/** A word of his line meets a search word: the same stem, or one begins with the other when both are 3 letters or more. */
const meets = (w: string, t: string): boolean => w === t || (w.length >= 3 && t.length >= 3 && !/^\d/.test(t) && (w.startsWith(t) || t.startsWith(w)));

export const MAX_HITS = 10;
const PER_QUERY = 5;
/** How many of his next lines come with a found line. */
const AFTER = 2;
/** A line that followed the one before it this soon comes along too, up to RUN_ON lines in all: it may take that one back ("wrong, it was 5,400"). */
const SOON_MS = 3 * 60_000;
const RUN_ON = 6;
const MAX_LINE = 500;

interface Scored {
  r: DiaryLine;
  n: number;
  weight: number;
}

/** Words with an accent or in another script, as he typed them: the database compares those letter for letter. */
const asTyped = (q: string): string[] => q.split(/[^\p{L}\p{N}]+/u).filter((w) => /[^\x00-\x7f]/.test(w)).map((w) => w.toLowerCase());

/** A line with a secret in it, also when its number was typed in groups ("4111 1111 1111 1111"). */
const secretLine = (text: string): boolean => holdsSecret(text) || holdsSecret(text.replace(/(?<=\d)[\s.\-]+(?=\d)/g, ''));

/**
 * `withSecrets`: the search for a line he wants forgotten or erased finds a line with a secret too (that is the line
 * he most wants gone). The look-up the model reads never does.
 */
function rank(store: Store, terms: string[], before?: number, typed: string[] = [], withSecrets = false): Scored[] {
  if (terms.length === 0) return [];
  const rows = store.ownLines([...new Set([...terms, ...typed])], before).filter((r) => withSecrets || !secretLine(r.text));
  const hit = rows.map((r) => {
    const words = wordsOf(r.text);
    return terms.filter((t) => words.some((w) => meets(w, t)));
  });
  // A word that is in few of the found lines says more than one that is in most of them.
  const inHow = new Map<string, number>();
  for (const h of hit) for (const t of h) inHow.set(t, (inHow.get(t) ?? 0) + 1);
  return rows
    .map((r, i) => ({ r, n: hit[i]!.length, weight: hit[i]!.reduce((sum, t) => sum + 1 / (inHow.get(t) ?? 1), 0) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || b.weight - a.weight || b.r.id - a.r.id);
}

/**
 * His own lines that match best, each query ranked by itself: more of its words first, then the rarer words, then
 * the newer line. `before` leaves out the message being answered now and anything after it.
 */
export function recall(store: Store, queries: readonly string[], before?: number, limit = MAX_HITS): DiaryLine[] {
  const picked = new Map<number, DiaryLine>();
  const per = queries.length > 1 ? PER_QUERY : limit;
  for (const q of queries) for (const x of rank(store, searchTerms([q]), before, asTyped(q)).slice(0, per)) picked.set(x.r.id, x.r);
  return [...picked.values()]
    .sort((a, b) => a.id - b.id)
    .slice(-limit)
    .map((l) => ({ id: l.id, at: l.at, text: l.text.length > MAX_LINE ? `${l.text.slice(0, MAX_LINE)}...` : l.text }));
}

/**
 * What the look-up tool hands the model: the found lines, each with the line or two he wrote right after it.
 * "no wait, it moved, udaipur not jaipur" does not name what moved, so it is found only beside the line it corrects
 * (first real run, 25 Dec 2026). A line that comes along can be corrected in its turn, so what he wrote soon after it comes too
 * (real Telegram, 27 Dec 2026: a look-up about dinner ended on "quoted 4,500", one line before "wrong, it was 5,400").
 */
export function recallWithAfter(store: Store, queries: readonly string[], before?: number): DiaryLine[] {
  const hits = recall(store, queries, before);
  const all = new Map(hits.map((h) => [h.id, h] as const));
  for (const h of hits) {
    // A one or two word line ("back", "ok") is nothing a later line would correct.
    if (h.text.split(/\s+/).filter(Boolean).length < 3) continue;
    let last = h.at.getTime();
    for (const [i, n] of store.ownLinesAfter(h.id, RUN_ON, before).entries()) {
      if (i >= AFTER && n.at.getTime() - last > SOON_MS) break;
      last = n.at.getTime();
      if (!secretLine(n.text) && !all.has(n.id)) all.set(n.id, { id: n.id, at: n.at, text: n.text.length > MAX_LINE ? `${n.text.slice(0, MAX_LINE)}...` : n.text, beside: true });
    }
  }
  return [...all.values()].sort((a, b) => a.id - b.id);
}

const SECRET_WORD = /\b(?:pins?|otps?|passwords?|passcodes?|cvv|codes?)\b/i;
/** The value itself right after the cut, and nothing more to the sentence: one word with a digit in it, bare or in quotes. "is 5 years old" is none. */
const VALUE = /^\s*(?:(?:literally|just|actually|still|now|only)\s+)*(?:["'\u201c\u2018`][^"'\u201d\u2019`]*\d[^"'\u201d\u2019`]*["'\u201d\u2019`]|[^\s"',;]*\d[^\s"',;]*)(?=\s*(?:[,.;!?)]|$))/i;
/**
 * What a line with a secret is about, without the secret: only the words before the value ("the wifi password at the bakery" of
 * "the wifi password at the bakery is bun4567"). They are handed on only when the value plainly stands after them. A password without a
 * digit can stand anywhere ("set my password to sunshine, is that weak?"), so such a line is undefined: nothing of it is handed on.
 */
export function secretAbout(line: string): string | undefined {
  const cut = /\s*(?:[:=]|\b(?:is|was|hai)\b)/i.exec(line);
  if (!cut || !VALUE.test(line.slice(cut.index + cut[0].length))) return undefined;
  const head = line.slice(0, cut.index).trim();
  const word = SECRET_WORD.exec(head);
  if (!word || /[\d,"'\u201c\u201d\u2018\u2019`]/.test(head) || head.length > 100) return undefined;
  const between = head.slice(word.index + word[0].length).trim();
  return between === '' || /^(?:at|of|for|in|on)\s/i.test(between) ? head : undefined;
}

/**
 * The lines of his on this that are not handed back, because they hold a secret: what each is about, or '' where that can't be told.
 * Chat 60, 28 Dec 2026: he was told "you sure you told me that?" about a wifi password he had mentioned. A line counts from two of the
 * search words on (or the only one).
 */
export function secretOn(store: Store, queries: readonly string[], before?: number): string[] {
  const about = queries.flatMap((q) => {
    const terms = searchTerms([q]);
    return rank(store, terms, before, asTyped(q), true).filter((x) => x.n >= Math.min(2, terms.length) && secretLine(x.r.text)).map((x) => secretAbout(x.r.text) ?? '');
  });
  return [...new Set(about)].slice(0, 3);
}

/** How many found lines stay in the chat after a look-up, and how much of each. */
const KEPT_HITS = 4;
const KEPT_CHARS = 160;
/**
 * What stays in the chat the model reads after a look-up, so that its next answer still knows where this one came from (rerun of
 * 25 Dec 2026: a right answer was taken back one message later as "made up"). The found lines, each with the two lines he wrote next
 * and what followed those soon after. Any other line stands with the nearest found one before it, never with an earlier one: a correction
 * must not be parted from what it corrects. A line from later that only came along stays out: it would stand there as looked up.
 */
export function recallKept(lines: readonly DiaryLine[]): string {
  const words = (l: DiaryLine): number => l.text.split(/\s+/).filter(Boolean).length;
  const cut = (l: DiaryLine): string => JSON.stringify(l.text.length > KEPT_CHARS ? `${l.text.slice(0, KEPT_CHARS)}...` : l.text);
  const groups: { found: DiaryLine; next: DiaryLine[] }[] = [];
  let open = false;
  for (const l of lines) {
    const g = groups.at(-1);
    // Only found lines that say something begin a group: a stray "ok" that a weak match found does not, but "no, 5,400" can correct.
    if (!l.beside && words(l) >= 3) {
      groups.push({ found: l, next: [] });
      open = true;
    } else if (g && open) {
      open = g.next.length < AFTER || l.at.getTime() - g.next.at(-1)!.at.getTime() <= SOON_MS;
      if (open) g.next.push(l);
    }
  }
  const parts = groups.slice(-KEPT_HITS).map((g) => [g.found, ...g.next.filter((l) => words(l) >= 2 || /\d/.test(l.text))].map(cut));
  if (parts.length === 0) return '';
  return `${parts.map((p) => p.join(', then ')).join(' | ')}${parts.some((p) => p.length > 1) ? ' (what stands after "then" only came along: look it up before you answer about it)' : ''}`;
}

/** Said before the found lines when a line of his with a secret in it fits as well. */
function secretNote(about: readonly string[]): string {
  const known = about.filter(Boolean);
  return `He also wrote ${known.length > 0 ? `this: ${known.map((a) => `${JSON.stringify(a)} ...`).join(' | ')}. The rest of it` : 'a line that fits these words. It'} holds a password, a PIN or a number of that kind, and the app never hands that back: you do not know it. If this is what he asks about, answer with what you have here (such as the place) and say in a few words that the password or number itself is not kept for you. Never say or hint that he did not tell you, and never guess it.`;
}

/** What the model gets back. */
export function recallNote(lines: DiaryLine[], tz: string, secret: readonly string[] = []): string {
  if (secret.length > 0) return `${secretNote(secret)}${lines.length > 0 ? `\n${recallNote(lines, tz)}` : ''}`;
  if (lines.length === 0) return 'Nothing he wrote matches those words. Try other words once (a name, a number, the Hindi or English word for it). If that finds nothing either, he has not told you: say so plainly and never make up what he said.';
  const when = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
  return `Lines he wrote himself, oldest first, each found line with what he wrote right after it, marked "then": that may correct the line before it, or be about something else, and it was not looked up itself, so look it up before you answer about it. They are what he said at the time: a later line or a note of yours may have corrected one, and the newest wins. Answer from them in your own voice; quote only what is here.\n${lines.map((l) => `- ${when(l.at)}${l.beside ? ', then' : ''}: ${JSON.stringify(l.text)}`).join('\n')}`;
}

/**
 * "Forget that" about something that is in no note: his lines that carry the most of the words. A line must carry
 * at least `need` of them (two by default); with one word only, the line must be the only one that has it. At most
 * three lines, and only when they all match equally well. `before` leaves out the message that asks for it.
 */
export function linesToForget(store: Store, words: string, before?: number, need = 2, /** Which of his lines can be meant. */ meant: (line: string) => boolean = () => true): DiaryLine[] {
  const terms = searchTerms([words]);
  if (terms.length === 0) return [];
  const scored = rank(store, terms, before, asTyped(words), true).filter((x) => meant(x.r.text));
  if (terms.length === 1) return scored.length === 1 ? [scored[0]!.r] : [];
  const best = scored[0]?.n ?? 0;
  if (best < Math.min(need, terms.length)) return [];
  const top = scored.filter((x) => x.n === best);
  return top.length <= 3 ? top.map((x) => x.r) : [];
}

/** Every word of a sentence that says something: three letters or more, no filler word, as its stem, each once. No cap, unlike a search. */
const matterWords = (text: string): string[] => [...new Set(text.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w.toLowerCase())).map(stem))];

/**
 * Words that stand in any chat. Real Telegram, 28 Dec 2026: old answers went with an erased line because "one", "like" and "line" were in both.
 * They do not make a text one about a matter, alone or together.
 */
export const EVERYDAY = new Set(
  'one two three first second last next new old big small long short little lot lots bit way ways kind sort line lines word words tip tips idea point like likes liked love look looks looking see seen know knows known get gets getting got give gives given take takes took make makes made come comes came go goes went put use used using try tried find found need needs keep keeps start stop show ask asked asking tell answer question read reading right wrong true sure fine nice great best better bad worse well okay cool honest honestly really actually probably maybe pretty super crazy like literally basically just even ever never always often again today tomorrow yesterday tonight morning evening night day days week weeks month months year years time times hour hours minute minutes now later soon early late man men guy guys people person everyone someone anyone everybody somebody nobody folks place end top back down out over under off away around through into onto after before while because since until still already much many more most less least few both each every all none same different other another else own full half whole free easy hard simple quick quickly fast slow open close ready happy sorry thanks thank hello hey lol haha pick choose number numbers thing things stuff something anything nothing everything call calls called send sent say says said talk talking hear heard feel feels felt think thinks thought run runs running turn turned move live life good can cannot could per cent percent yaar bhai bro acha accha theek thik bas matlab wala wali kuch koi sab bahut aaj kal abhi phir fir haan han nahi batao bolo karo kar raha rahi rahe hoga hogi'
    .split(' ')
    .map(stem),
);
/** The words of a matter by which a text is about it: the everyday ones left out, unless it has no other. */
export const telling = (terms: string[]): string[] => {
  const out = terms.filter((t) => !EVERYDAY.has(t));
  return out.length > 0 ? out : terms;
};

/** For a matter that is put away or erased, a word is the same only when both forms have four letters: "car" is not "card". */
const sameWord = (w: string, t: string): boolean => w === t || (Math.min(w.length, t.length) >= 4 && !/^\d/.test(w + t) && (w.startsWith(t) || t.startsWith(w)));

/** A text of more words than this is not about a matter because its words stand somewhere in it. */
const LONG = 40;
/**
 * The pieces of a text in which the words of a matter must stand together: a short text whole, a long one by two sentences or lines.
 * Real erase, 26 Dec 2026: old answers of up to 3,262 characters went with "car service is due on 14 march", for "service" in one
 * place and "march" in another.
 */
export function places(text: string): string[] {
  if (text.split(/\s+/).filter(Boolean).length <= LONG) return [text];
  const parts = text.split(/\n+|(?<=[.!?\u0964])\s+/).filter((x) => x.trim() !== '');
  return parts.length < 2 ? [text] : parts.slice(0, -1).map((x, i) => `${x}\n${parts[i + 1]!}`);
}

/** His line holds the matter of these words: at least two of them, or the only one. */
export function carries(line: string | undefined, words: string): boolean {
  if (!line) return false;
  const terms = matterWords(words);
  const have = wordsOf(line);
  const n = terms.filter((t) => have.some((w) => meets(w, t))).length;
  return terms.length > 0 && n >= Math.min(2, terms.length);
}

/** An answer repeats a fact: it holds at least three of its words (all of them when the fact has fewer). */
export function echoes(text: string, fact: string): boolean {
  const terms = telling(matterWords(fact));
  if (terms.length < 2) return false;
  return places(text).some((part) => {
    const have = wordsOf(part);
    return terms.filter((t) => have.some((w) => sameWord(w, t))).length >= Math.min(3, terms.length);
  });
}

const MONTH_OR_DAY =
  /^(?:january|jan|february|feb|march|april|apr|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec|monday|tuesday|tues|tue|wednesday|thursday|thurs|thur|thu|friday|fri|saturday|sunday)$/i;
/** Names of a month or a day that are other words too: only beside a number ("5 may", "mar 14"). */
const MAYBE_DATE = /^(?:may|mar|mon|wed|sat|sun)$/i;
const AMOUNT = /^(?:lakhs?|crores?|rs|inr|rupees?)$/i;
/**
 * The words of a text, as stems, that are only its date or its amount: numbers, months, days, "lakh". Many things have the same ones, so
 * a text is not about a matter because of them. Whole names: "wedding", "friend", "market" and "Sunita" are no dates.
 */
export function valueWords(text: string): Set<string> {
  const raw = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const number = (w: string | undefined): boolean => w !== undefined && /^\d/.test(w);
  return new Set(raw.filter((w, i) => number(w) || MONTH_OR_DAY.test(w) || AMOUNT.test(w) || (MAYBE_DATE.test(w) && (number(raw[i - 1]) || number(raw[i + 1])))).map(stem));
}

const holds = (have: readonly string[], terms: readonly string[]): string[] => terms.filter((t) => have.some((w) => sameWord(w, t)));
/** Words in a question that name nothing: "what date was the wedding again?". */
const ASKING = new Set('date day time year month again exactly remember remind know number place name much long tell'.split(' ').map(stem));
/**
 * His line is about the matter: two of its words that are no date or amount, or the only one it has. One is enough when the line names
 * nothing else ("when is the wedding?").
 */
function asksOf(line: string, fact: string): boolean {
  const dates = valueWords(fact);
  const terms = telling(matterWords(fact).filter((t) => !dates.has(t)));
  if (terms.length === 0) return carries(line, fact);
  const n = holds(wordsOf(line), terms).length;
  return n >= Math.min(2, terms.length) || (n === 1 && matterWords(line).every((w) => ASKING.has(w) || terms.some((t) => sameWord(w, t))));
}

/** A line that is nothing but words of the matter, two or more, or the one that is half of it: "40 lakh", "14 march 2027". */
const onlyValue = (text: string, terms: readonly string[]): boolean =>
  text.split('\n').some((line) => {
    const said = line.split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w.toLowerCase())).map(stem);
    const n = holds(said, terms).length;
    return said.length > 0 && said.every((w) => terms.some((t) => sameWord(w, t))) && (n >= 2 || (n * 2 >= terms.length && !/^\d/.test(said[0]!)));
  });

/** His line names no matter of its own: no word that says something, or one or two beside "it", "that" and the like. */
const goesOn = (line: string): boolean => {
  const n = matterWords(line).length;
  return n === 0 || (n <= 2 && /(?<![\p{L}\p{N}])(?:it|its|it's|that|that's|this|they|them|those|these|he|she|him|her|woh|wo|ye|yeh|uska|uski|iska|iski|isko|usko)(?![\p{L}\p{N}])/iu.test(line));
};

/**
 * The rows of the chat, both sides, that are Jigri's answers holding a fact, by their ids. An answer that repeats it (`echoes`) is one.
 * So is a short one to his question about it, which holds only the value: "when is my car service due?", "14 march 2027 / you literally
 * told me ten minutes ago". Left in the chat after "forget that", that one made the next answer say the date again and call it made up
 * (real Telegram, 26 Dec 2026). All answers to that question go then; his question stays, it holds nothing. `rows` in the order they were said.
 * A question that names nothing of its own ("when is it due?", "is that a saturday?") goes on with the one before it, and lines he
 * sent in a row, with no answer between, are one question. An answer that is nothing but the value goes whatever he asked,
 * but for a question about one of his other notes (`others`).
 * `since`: his line that the fact came from, when it is known; it may be out of `rows` already. An answer older than it is never one.
 */
export function answersHolding(rows: readonly { id: number; role: string; text: string }[], fact: string, others: readonly string[] = [], since?: number): number[] {
  const terms = [...new Set([...telling(matterWords(fact)), ...wordsOf(fact).filter((w) => /^\d/.test(w))])];
  const dates = valueWords(fact);
  const out: number[] = [];
  // Before he told it, an answer with the same value was about something else.
  const from = since ?? rows.find((r) => r.role !== 'assistant' && asksOf(r.text, fact))?.id ?? 0;
  let asked: string[] | undefined;
  let lines: string[] = [];
  let answers: { id: number; text: string }[] = [];
  const close = (): void => {
    const about = lines.filter((l) => asksOf(l, fact));
    if (about.length > 0) asked = about.flatMap(wordsOf);
    else if (!lines.every(goesOn)) asked = undefined;
    const q = asked;
    // The words of the fact that his question did not say itself: its value.
    // A line of his that says the value too ("my car service is due on 14 march"): then every word of the fact is.
    const value = q === undefined ? [] : holds(q, terms.filter((t) => dates.has(t))).length > 0 ? terms : terms.filter((t) => !q.some((w) => sameWord(w, t)));
    const tells = answers.some((a) => {
      const got = holds(wordsOf(a.text), value);
      // "5 june" does not tell "5 may".
      return got.some((t) => !/^\d/.test(t)) || (got.length > 0 && [...valueWords(a.text)].every((w) => /^\d/.test(w) || terms.some((t) => sameWord(w, t))));
    });
    // "when does my passport expire?", "march 2027": the same value, of another note.
    const elsewhere = about.length === 0 && lines.some((l) => others.some((o) => asksOf(l, o)));
    // A long answer (a page, a list) goes only when it repeats the matter itself.
    for (const a of answers) if (a.id >= (since ?? 0) && ((places(a.text).length === 1 && (tells || (!elsewhere && a.id >= from && onlyValue(a.text, terms)))) || echoes(a.text, fact))) out.push(a.id);
    answers = [];
    lines = [];
  };
  for (const r of rows) {
    if (r.role === 'assistant') answers.push(r);
    else {
      if (answers.length > 0) close();
      lines.push(r.text);
    }
  }
  close();
  return out;
}

/** Lines of Jigri's own reply that name any word of a matter he has just erased, other than words of his asking line. */
export function withoutMatter(reply: string, facts: string[], ask: string): string {
  const said = new Set(wordsOf(ask));
  const terms = new Set(facts.flatMap(matterWords).filter((t) => !said.has(t)));
  if (terms.size === 0) return reply;
  return reply.split('\n').filter((line) => !wordsOf(line).some((w) => terms.has(w))).join('\n');
}
