import { erasesFor } from './memory.js';
import type { Fact, Store } from './store.js';
import { EVERYDAY, STOP, answersHolding, echoes, places, stem, telling, valueWords } from './recall.js';

// "Erase it for good" (his choice 4, 19 Dec 2026), made to hold in code (run 39, 25 Dec 2026: the note was erased while his
// own sentence had been put away as a second entry in the same step, and came back one message later).
// The app itself finds every copy of the matter, erases it, then reads the whole database once more. What it cannot
// erase is told to him by the app; the model's word is not relied on for either.

/**
 * The words of a text that say something, as stems, each once: no filler words; numbers of any length; a Hindi word whole,
 * with its vowel signs. The look-up's own word list cuts more, which is right for finding and wrong for deleting.
 */
export function words(text: string): string[] {
  const raw = text.replace(/(\d),(?=\d)/g, '$1').split(/[^\p{L}\p{M}\p{N}]+/u);
  return [...new Set(raw.filter((w) => (/\d/.test(w) || [...w].length >= 3 || /[^\x00-\x7f]/.test(w)) && !FILLER.has(w.toLowerCase())).map(stem))];
}
const FILLER = new Set([...STOP, ...'between just really actually still also then than now not but very much such what who whom said says told tell telling been being has had have was were are will would could should can may might must did does done its it\'s let lets okay yeah yes please good thing things think thinking thought want wants wanted maybe might considering plan plans planning going gonna remember'.split(' '), ...'में है हैं हूँ हूं हो था थी थे से का की के को ने पर और या भी ही तो यह वह ये वो मैं मेरा मेरी मेरे मुझे आप तुम कि एक रहा रही रहे'.split(' ')]);

/** The same word: one stem, or one begins with the other when the shorter has four letters or more. Numbers only when equal. */
const same = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && !/\d/.test(a + b) && (a.startsWith(b) || b.startsWith(a)));

/** How many of the matter's words the text holds, and how many the matter has. */
function share(text: string, matter: string): { n: number; of: number } {
  const terms = words(matter);
  const have = words(text);
  return { n: terms.filter((t) => have.some((w) => same(w, t))).length, of: terms.length };
}
/** The same without the everyday words of the matter ("one", "like"), unless it has no other. */
const shareOwn = (text: string, matter: string): { n: number; of: number } => share(text, telling(words(matter)).join(' '));
const holdsAll = (text: string, matter: string): boolean => {
  const s = share(text, matter);
  return s.of > 0 && s.n === s.of;
};
/** Enough of the matter is in the text for the text to be about it: half of its words and three of them, or all when it has fewer. */
const enough = (text: string, matter: string): boolean => {
  const s = shareOwn(text, matter);
  return s.of > 0 && s.n >= Math.min(3, s.of) && s.n >= s.of * 0.5;
};

/** His line, found by the words he named it by, holds most of them. Said with an entry's words: that entry is it. */
export const holdsMost = (text: string, by: string): boolean => {
  const s = share(text, by);
  return s.of > 0 && s.n >= Math.min(2, s.of) && s.n >= s.of * 0.6;
};

/** His one line that a note without its message was made from: three of the note's words or more, and most of them. */
export const isSourceOf = (line: string, note: string): boolean => {
  const s = share(line, note);
  return s.n >= 3 && s.n >= s.of * 0.6;
};

/** The words of a matter that are not its date or its amount: "18 lakh" and "14 march" alone are in many things. */
const ownWords = (matter: string): string => {
  const value = valueWords(matter);
  const own = words(matter).filter((w) => !value.has(w));
  return telling(own).join(' ');
};
/** The text holds one of them. */
const named1 = (text: string, matter: string): boolean => share(text, ownWords(matter)).n > 0;
/** Not by its date alone: two of them, or the only one. */
const beyondDate = (text: string, matter: string): boolean => {
  const s = share(text, ownWords(matter));
  return s.of === 0 || s.n >= Math.min(2, s.of);
};

/** Alike enough to tell him of it, though not to erase it unasked: as `enough`, and two words when the matter has only three. */
const near = (text: string, matter: string): boolean => {
  const s = shareOwn(text, matter);
  return named1(text, matter) && beyondDate(text, matter) && (enough(text, matter) || (s.of === 3 && s.n === 2));
};

/** Two notes are one matter when they have the same words, both ways. "40 lakh from HDFC" and "15 lakh from HDFC" are two. */
const sameNote = (a: string, b: string): boolean => holdsAll(a, b) && holdsAll(b, a);

/**
 * A line of his is a copy when it says the matter and nothing else: no word in it is new. A line that adds something
 * ("my wife priya's birthday is june 4" beside "Wife is Priya") is his: it is not deleted, he is told that it is there.
 */
const isCopy = (line: string, m: Matter): boolean =>
  ([...m.all, ...m.said].some((x) => sameNote(line, x)) || m.named.some((x) => enough(line, x) && holdsAll([x, ...m.all].join(' '), line) && share(x, line).n * 2 > words(line).length)) && words(line).length > 0;

/** The same for words of Jigri's own (a planned follow-up, a kept question): also when two words of the matter are half of the text. */
const sideCopy = (all: string, m: Matter): boolean => places(all).some((text) => sideCopy1(text, m));
const sideCopy1 = (text: string, m: Matter): boolean =>
  m.named.some((x) => (named1(text, x) || ownWords(x) === '') && (enough(text, x) || (share(text, x).n >= 2 && share(x, text).n * 2 >= words(text).length))) || m.all.some((x) => sameNote(text, x));

/** The words of an entry that keeps none of his own: a PIN is never written into a note, not even a put-away one. */
export const NO_WORDS = 'Something he asked to have forgotten.';
/** An entry that is his whole sentence, kept because it was in no note. */
const isSentence = (f: Fact): boolean => f.fact === NO_WORDS || (f.said !== undefined && f.said.slice(0, 300) === f.fact);
const sameSaid = (a: Fact, b: Fact): boolean => a.said !== undefined && a.said === b.said;

/** What was erased: `named` is the matter itself (the notes, or his sentence when there is no note), `all` every entry's words and his messages they were made from. */
export interface Matter {
  named: string[];
  all: string[];
  /** His messages whole, also where only a part of one is the matter. */
  said: string[];
  /** The first of his chat lines it was in: an answer of Jigri's soon after it is about it on one word, and an older one never is. */
  from?: number;
  /** When he wrote it. */
  at?: string;
}

/** The parts of a message that can be matters of their own: "i am quitting, and my flat number is B-204" has two. */
const clauses = (message: string): string[] => message.split(/[.;!?,\n\u0964]+|\b(?:and|but|aur|also)\b(?=\s+(?:my|i|the|we|our|his|her|mera|meri|mere)\b)/i).filter((c) => words(c).length > 0);
/** Which part of his message these words come from; 0 when it has only one, undefined when they are in none. */
function clauseOf(message: string, text: string): number | undefined {
  const parts = clauses(message);
  if (parts.length <= 1) return 0;
  const n = parts.map((c) => share(c, text).n);
  const best = Math.max(...n);
  return best === 0 ? undefined : n.indexOf(best);
}

/**
 * Every entry, in use or put away, that is the same matter as one he had erased: with the same words, or made from the
 * same part of the same message of his. One message can hold two matters, and the other one stays. `by`: the words his
 * line was named by. `whole`: his ask names nothing ("now erase it for good"), so it means all that this part of his message
 * said; when it does ("erase my salary for good") another note of that part stays. `unsure`: notes from the same message whose part of it cannot be told; they stay, and he is told.
 */
export function sameEntries(named: readonly Fact[], all: readonly Fact[], by: readonly string[] = [], whole = true): { gone: Fact[]; unsure: Fact[] } {
  const out = new Map(named.map((f) => [f.id, f] as const));
  const unsure = new Map<number, Fact>();
  for (const f of named) {
    if (f.fact === NO_WORDS) continue;
    const part = f.said === undefined ? undefined : clauseOf(f.said, isSentence(f) ? by.join(' ') : f.fact);
    for (const o of all) {
      if (out.has(o.id) || o.fact === NO_WORDS) continue;
      if (sameNote(o.fact, f.fact)) out.set(o.id, o);
      else if (sameSaid(o, f)) {
        const other = isSentence(o) ? part : clauseOf(f.said!, o.fact);
        if (isSentence(o) || (part !== undefined && part === other && (isSentence(f) ? by.length === 0 || by.some((b) => enough(b, o.fact) || share(o.fact, b).n > 0) || whole : whole))) out.set(o.id, o);
        else if (part === undefined || other === undefined || part === other) unsure.set(o.id, o);
      }
    }
  }
  return { gone: [...out.values()], unsure: [...unsure.values()].filter((f) => !out.has(f.id)) };
}

/** He only asks ("what did the plumber want for the geyser?"): nothing is told in it. With a number in it, something may be. */
export const onlyAsks = (line: string): boolean => {
  const t = line.trim();
  if (/\d/.test(t)) return false;
  const q = /^\W*(?:(?:hey|ok|and|so|btw|wait|yaar|bhai|jigri)\W+)*(?:when|what(?!\s+(?:if|an?|should|would)\b)|where|who|which|how\s+(?:much|many|long|old|did|do|does|was|is|were|are)|kab|kya(?!\s+(?:main|mai|mein|mujhe|hum)\b)|kahan|kaun|kitn[aei])\b/i;
  if (!q.test(t)) return false;
  return /^[^.!;\n]*\?+\s*$/.test(t) || (/^[^.!;,\n]*$/.test(t) && /^\W*(?:\w+\W+){0,3}(?:did|does|do|was|is|were|are)\b/i.test(t));
};

/** He orders something forgotten, erased or brought back. Such a line is never the thing meant, not even an earlier ask that was refused. */
export const isOrder = (line: string): boolean =>
  /^\W*(?:(?:ok|okay|hey|please|pls|and|now|no|so|yaar|bhai|jigri|can\s+you|just)\W+)*(?:forget|erase|delete|remove|wipe|bring\s+back|mita\w*|hata\w*|bhool\s+ja\w*)\b/i.test(line) || erasesFor(line) !== 'none';

const FIXES = /^\W*(?:no|nope|nah|nahi+n?|wait|sorry|wrong|actually|correction|i\s+mean(?:t)?|galat|scratch\s+that|make\s+(?:that|it)|my\s+(?:bad|mistake)|oh\s+(?:no|wait|sorry))\b|^\W*it\s+(?:was|is)\b.*\b(?:actually|sorry|not)\b|^\s*\S+\s*\*\s*$/i;
const FIX_WORDS = new Set('wrong sorry actually correction mean meant galat scratch make mistake wait nope nah'.split(' ').map(stem));
/** The line has the look of one that puts another right ("wrong, it was 5,400"): it names no matter of its own. */
const looksFix = (line: string): boolean => FIXES.test(line) && !/\?\s*$/.test(line) && !onlyAsks(line) && !isOrder(line) && ownOf(line).length <= 3;
const ownOf = (line: string): string[] => words(line).filter((w) => !FIX_WORDS.has(w) && !/\d/.test(w) && !valueWords(line).has(w) && !EVERYDAY.has(w));
const SAYS_WRONG = /\b(?:wrong|correction|i\s+mean(?:t)?|galat|scratch\s+that|make\s+(?:that|it)|my\s+(?:bad|mistake))\b|\*\s*$/i;
/** The small words of a correction. Any other word is something of its own ("9 pm already", "at the door"). */
const FIX_GLUE = new Set("no nope nah nahi nahin wait oh sorry wrong actually correction galat scratch that that's thats this make made i mean meant my bad mistake it its it's was is were are the a an in on at for of to not and said says hai tha thi moved shifted changed".split(' '));
const VALUE_UNIT = /^(?:am|pm|lakhs?|crores?|rs|inr|rupees?|k|percent|%)$/i;
/** What kind of value each number of a text is: a clock time, a date, a percentage, a number of something ("5 people"), or a bare number or amount with its count of digits. */
function kinds(text: string): string[] {
  const out: string[] = [];
  const t = text.replace(/(\d),(?=\d)/g, '$1');
  for (const n of t.matchAll(/(?<![\d.:])(\d+(?:[.:]\d+)?)(?:\s*(%|[\p{L}]+))?/gu)) {
    const next = (n[2] ?? '').toLowerCase();
    if (/^(?:am|pm|baje|oclock)$/.test(next) || n[1]!.includes(':')) out.push('time');
    else if (next === '%' || next === 'percent' || (next === 'per' && /^\s+cent/i.test(t.slice(n.index + n[0].length)))) out.push('percent');
    else if (/^(?:st|nd|rd|th)$/.test(next) || (next !== '' && [...valueWords(`${n[1]} ${next}`)].some((w) => !/^\d/.test(w)) && !VALUE_UNIT.test(next))) out.push('date');
    else if (/^(?:lakhs?|crores?|k)$/.test(next)) out.push(`amount ${next[0]}`);
    else if (next === '' || STOP.has(next) || FIX_GLUE.has(next) || VALUE_UNIT.test(next) || (next.length < 3 && !/^(?:kg|km|cm|mm|gb|mb|tb|hr|hrs)$/.test(next))) out.push(`number ${n[1]!.split('.')[0]!.length}`);
    else out.push(`of ${stem(next)}`);
  }
  return out;
}
const sameKind = (a: string, b: string): boolean => a === b || (a.startsWith('number ') && b.startsWith('number ') && Math.abs(Number(a.slice(7)) - Number(b.slice(7))) <= 1);
const numbers = (text: string): string[] => text.replace(/(\d),(?=\d)/g, '$1').match(/\d+(?:[.:]\d+)?/g) ?? [];
/**
 * His next line surely puts `told` right. It is deleted with it, so in any doubt it is not one (the checker, 28 Dec 2026: "no, 9 pm" after a price):
 * it holds nothing but small words, words of `told` and the other value, of the same kind as the old one. `asked`: Jigri had asked him
 * something in between, so the line may be the answer to that: then it must name what it is about, or say that something was wrong.
 */
const fixes = (line: string, told: string, asked: string): boolean => {
  if (!looksFix(line)) return false;
  const told1 = words(told);
  const known = (w: string): boolean => told1.some((t) => same(w, t));
  const raw = line.toLowerCase().replace(/(\d),(?=\d)/g, '$1').split(/[^\p{L}\p{M}\p{N}'%:.]+/u).map((w) => w.replace(/^[.:']+|[.:']+$/g, '')).filter(Boolean);
  const other = raw.filter((w) => !FIX_GLUE.has(w) && !/^\d/.test(w) && !VALUE_UNIT.test(w));
  const fresh = other.filter((w) => !known(stem(w)));
  const names = other.length > fresh.length && other.some((w) => known(stem(w)) && !EVERYDAY.has(stem(w)));
  // An answer to "and the painter?" can start with "wrong" too, so a number must name what it is of.
  if (asked !== '' && !names && (/\d/.test(line) || !SAYS_WRONG.test(line) || /\d|\b(?:how|when|which|what|who|where|kab|kitn\w*|kya|kaun)\b/i.test(asked))) return false;
  if (/\d/.test(line)) {
    if (fresh.length > 0) return false;
    const old = numbers(told);
    const now = numbers(line).filter((n) => !old.includes(n));
    const was = kinds(told);
    return now.length === 1 && kinds(line).every((k) => was.some((x) => sameKind(k, x)));
  }
  // The other value in a word: "udaipur not jaipur", "wrong, it was blue". A day or a month only for one.
  const day = (t: string): boolean => [...valueWords(t)].some((w) => !/^\d/.test(w));
  if (fresh.length !== 1 || (day(fresh[0]!) && !day(told))) return false;
  const not = /\bnot\s+(?:the\s+|a\s+|in\s+|on\s+|at\s+)?([\p{L}\p{M}]+)/iu.exec(line);
  if (not !== null) return known(stem(not[1]!)) && !EVERYDAY.has(stem(not[1]!));
  // "wrong, it was blue" does not put a price right.
  return !/\d/.test(told) && SAYS_WRONG.test(line) && /\b(?:it(?:'?s|\s+(?:was|is))|mean(?:t)?|make)\b/i.test(line);
};
/** It may be one, and he is told that it stays: it starts like a correction and has a number, a word of `told`, or "wrong" in it. */
const mayFix = (line: string, told: string): boolean =>
  FIXES.test(line) && !onlyAsks(line) && !isOrder(line) && !ASKS_JIGRI.test(line.replace(/^\W*(?:(?:no|wait|sorry|actually|oh)\W+)*(?:make\s+(?:it|that)\b)?/i, '')) && (SAYS_WRONG.test(line) || (/\d/.test(line) && /\d/.test(told)) || words(line).some((w) => !EVERYDAY.has(w) && words(told).some((t) => same(w, t))));
/** Jigri asks him for something, with a question mark or without. */
const ASKS_HIM = /\?|(?:^|[.!,\n]\s*)(?:(?:so|and|btw|but|ok)\s+)*(?:(?:how|when|what|who|where)(?:['\u2019]?s)?|which|why|did|do|does|is|are|was|were|will|kab|kya|kitn\w*|kaun|kahan)\b|\b(?:tell\s+me|let\s+me\s+know|batao?|and\s+(?:you|yours?)|[hw]bu|aur\s+(?:tum|aap|tu))\b/i;
const FIX_MS = 10 * 60_000;
/**
 * The lines of his that belong to one he wants erased: those right after it that put it right, and when it is such a line itself, the one it
 * puts right. Real Telegram, 28 Dec 2026: he was told that a price was erased, and "wrong, it was ..." still stood in the chat.
 * `doubt`: the next line, when it may be one but not surely. It stays, and he is told so.
 */
export function withFixes(line: { id: number }, own: readonly { id: number; text: string; at: Date }[], answers: readonly { id: number; text: string }[] = []): { go: { id: number; text: string }[]; doubt?: { id: number; text: string } } {
  const at = own.findIndex((l) => l.id === line.id);
  if (at < 0) return { go: [] };
  const soon = (a: number, b: number): boolean => own[b]!.at.getTime() - own[a]!.at.getTime() <= FIX_MS;
  const asked = (a: number, b: number): string => answers.filter((r) => r.id > own[a]!.id && r.id < own[b]!.id && ASKS_HIM.test(r.text)).map((r) => r.text).join('\n');
  let first = at;
  while (first > 0 && soon(first - 1, first) && fixes(own[first]!.text, own[first - 1]!.text, asked(first - 1, first))) first--;
  // The line before a correction is the one it puts right only when it tells something.
  if (first < at && (onlyAsks(own[first]!.text) || isOrder(own[first]!.text))) first = at;
  const told = (last: number): string => own.slice(first, last + 1).map((l) => l.text).join(' ');
  let last = at;
  while (last + 1 < own.length && soon(last, last + 1) && fixes(own[last + 1]!.text, told(last), asked(last, last + 1))) last++;
  const next = own[last + 1];
  return { go: own.slice(first, last + 1), ...(next && soon(last, last + 1) && mayFix(next.text, told(last)) ? { doubt: next } : {}) };
}

/** The words of his ask that name the thing: "the plumber quote" of "erase the plumber quote for good". */
export const namedIn = (ask: string): string => ask.split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => words(w).length > 0 && !ASK_WORDS.has(stem(w)) && !/^(?:good|thing|wali|wala|baat)$/i.test(w)).join(' ');

/**
 * The part of his message that is the matter. "old colleague Ritu moved to acme. one line on what a vlan is" holds a matter and a question
 * to Jigri: the words of the question do not name the matter. `by`: how he named it, the best first. A message that cannot be told apart stays whole.
 */
export function matterPart(message: string, by: readonly string[]): string {
  const parts = message.split(/(?<=[.!?;\u0964])\s+|\n+/).filter((p) => words(p).length > 0);
  if (parts.length < 2) return message;
  const best = by.map((b) => parts.map((p) => shareOwn(p, b).n)).find((n) => Math.max(...n) > 0);
  const top = best === undefined ? 0 : Math.max(...best);
  // What he told can go on in the next sentence ("tried that place. 6 on 10, too much ghee"): only what asks Jigri for something is left out.
  const mine = parts.filter((p, i) => (top > 0 && best![i] === top) || !ASKS_JIGRI.test(p));
  return mine.length > 0 ? mine.join(' ') : message;
}
/** A sentence that asks Jigri for something of its own: a question, "one line on ...", "a or b, pick one", "explain ...". */
const ASKS_JIGRI =
  /\?\s*$|^\W*(?:(?:and|also|so|btw|ok|hey|now|please|pls)\W+)*(?:what|when|where|who|which|why|how|is|are|can|could|do|does|did|should|kya|kab|kaun|kahan|kaise|batao|explain|tell|give|show|write|make|draw|list|find|check|suggest|pick|choose|summari[sz]e|translate|remind|set|define)\b|\b(?:one|two|a|1|2|ek)\s+(?:short\s+|quick\s+)?(?:line|tip|word|sentence|liner)s?\b|\bin\s+(?:one|a|two)\s+(?:line|word|sentence)s?\b|\bpick\s+(?:one|a)\b|\bshort\s+(?:please|answer)\b/i;

/** `lines`: his chat lines out under an entry. `by`: the words he named the matter by, the best first. */
export function matterOf(entries: readonly Fact[], lines: (id: number) => { id: number; text: string; at: string }[], by: readonly string[] = []): Matter {
  const facts = entries.filter((f) => !isSentence(f)).map((f) => f.fact);
  const part = (message: string): string => matterPart(message, [...facts, ...by]);
  // His lines that put it right hold only the new value: it stands beside the words they are about.
  const fixed = (f: Fact): string => lines(f.id).filter((l) => looksFix(l.text)).map((l) => l.text.split(/\s+/).filter((w) => words(w).some((x) => !FIX_WORDS.has(x))).join(' ')).join(' ');
  const text = (f: Fact): string[] => {
    const own = f.fact === NO_WORDS ? lines(f.id).map((l) => l.text).filter((t, i) => i === 0 || !looksFix(t)).map(part) : [isSentence(f) ? part(f.said ?? f.fact) : f.fact];
    return own.flatMap((t) => (fixed(f) === '' || holdsAll(t, fixed(f)) ? [t] : [t, `${t} ${fixed(f)}`]));
  };
  const notes = entries.filter((f) => !isSentence(f));
  const first = entries.flatMap((f) => lines(f.id)).sort((a, b) => a.id - b.id)[0];
  return {
    named: (notes.length > 0 ? notes : entries).flatMap(text),
    all: [...new Set(entries.flatMap((f) => [...text(f), ...(f.said === undefined || looksFix(f.said) ? [] : [part(f.said)])]))],
    said: [...new Set(entries.flatMap((f) => [...(f.said === undefined ? [] : [f.said]), ...lines(f.id).map((l) => l.text)]))],
    ...(first ? { from: first.id, at: first.at } : {}),
  };
}

/** What else his erased messages said, that no note of his keeps: he is told that it went too, but not of a question he had asked beside it. `by`: the words he named the matter by. */
export function alsoGone(gone: readonly Fact[], m: Matter, stays: readonly Fact[], by: readonly string[]): string[] {
  const said = [...new Set(gone.flatMap((f) => (f.said === undefined ? [] : [f.said])))];
  return said.flatMap((message) => {
    const matter = [...by, ...m.named.filter((x) => !message.includes(x))];
    const parts = clauses(message);
    // Note and message in two languages: which part was erased cannot be told, so nothing is said of the rest.
    if (matter.length === 0 || parts.length < 2 || !parts.some((c) => matter.some((x) => share(c, x).n > 0))) return [];
    return parts.filter((c) => words(c).length >= 2 && !ASKS_JIGRI.test(c) && !matter.some((x) => share(c, x).n > 0) && !stays.some((f) => enough(c, f.fact) || enough(f.fact, c))).map((c) => c.trim());
  });
}

/**
 * He only asked for it: "when is my car service due?" names what the note was about and not what it said, so it is no copy. Only a
 * question that asks when, what, where, who or how much, with at most half of the matter's words in it and none of its numbers.
 */
const asksOnly = (text: string, matter: string): boolean => {
  if (onlyAsks(text)) return true;
  if (!/\?\s*$/.test(text) || !/^\W*(?:(?:hey|ok|and|so|btw|yaar|bhai)\W+)*(?:when|what|where|who|which|how (?:much|many|long|old)|kab|kya|kahan|kaun|kitn[aei])\b/i.test(text)) return false;
  const have = words(text);
  const shared = words(matter).filter((t) => have.some((w) => same(w, t)));
  return shared.length * 2 <= words(matter).length && !shared.some((w) => /\d/.test(w));
};

/** How many chat rows count as the talk about it. */
const RECENT = 40;
/** Kept copies of what was said: a question with buttons, an open question of his, the last check-in, a reminder's words after it went out. */
const COPIES = ['choices', 'open_threads', 'open_loop', 'checkin_last_text', 'self_sent', 'reminders:fired', 'reminders:undo', 'poll_waited'];

const parsed = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
};
/** Every piece of text in a kept value. */
function leaves(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => [k, ...leaves(x)]);
}
/** The text without its sentences and lines on a matter: `on` says that a place is about it, `names` which of its lines are. */
function withoutLines(text: string, on: (place: string) => boolean, names: (line: string) => boolean): string {
  const parts = text.split(/(\n+|(?<=[.!?\u0964])\s+)/);
  const lines = parts.filter((_, i) => i % 2 === 0);
  const out = new Set<number>();
  lines.forEach((l, i) => {
    if (on(l)) out.add(i);
    else if (i + 1 < lines.length && !on(lines[i + 1]!) && on(`${l}\n${lines[i + 1]!}`)) for (const k of [i, i + 1]) if (names(lines[k]!)) out.add(k);
  });
  if (out.size === 0) return text;
  // Each line that stays keeps the break that stood after it.
  return lines.map((l, i) => (out.has(i) ? '' : `${l}${parts[i * 2 + 1] ?? ''}`)).join('').trimEnd();
}
/** The value without the entries that name the matter; undefined when nothing is left of it. */
function without(v: unknown, about: (text: string) => boolean): unknown {
  if (Array.isArray(v)) return v.filter((x) => !leaves(x).some(about));
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    if (Object.values(o).some((x) => typeof x === 'string' && about(x))) return undefined;
    return Object.fromEntries(Object.entries(o).filter(([k, x]) => !about(k) && (Array.isArray(x) || !leaves(x).some(about))).map(([k, x]) => [k, Array.isArray(x) ? without(x, about) : x]));
  }
  return typeof v === 'string' && about(v) ? undefined : v;
}

/** His ask names nothing of its own: "now erase it for good". */
export const namesNothing = (ask: string): boolean => words(ask).every((w) => ASK_WORDS.has(w));
const ASK_WORDS = new Set('erase delete remove wipe forget rid clear forever permanently completely properly memory message copy copies everything anything actually again bro yaar isko usko ise use woh yeh hamesha liye mita mitao hata hatao bhool dena kar karo'.split(' ').map(stem));

/** What is kept of his message when it named what he wanted erased. In brackets: a look-up in his own lines never finds it. */
export const ERASE_ASKED = '[He asked you to erase something for good.]';
/** What is kept of an earlier order of his to forget, bring back or erase the matter, once it is erased. */
export const ORDER_KEPT = '[He asked you to forget or bring back something.]';
const ORDER = /\b(?:forget|erase|delete|remove|wipe|bring|restore|undo|bhool|mita\w*|hata\w*|wapas)\b/i;
const ORDER_WORDS = new Set('bring brought back restore undo asked ask wapas lao laao'.split(' ').map(stem));
/** His line only orders the matter away or back ("bring back that car thing i told you to forget"): every word is the order's or the matter's, so nothing of his own is in it. */
const onlyOrders = (text: string, m: Matter): boolean => {
  if (!ORDER.test(text) || !m.all.some((x) => named1(text, x))) return false;
  const matter = m.all.flatMap(words);
  return words(text).every((w) => ASK_WORDS.has(w) || ORDER_WORDS.has(w) || matter.some((t) => same(w, t)));
};

/** The text holds any word of the matter. */
export const names = (text: string, m: Matter): boolean => m.named.some((x) => share(text, x).n > 0);

/** Beginnings of the matter's words, so the database hands over only texts that can hold it. Two words that are the same share their first three letters. */
function pieces(m: Matter): string[] {
  const out = [...new Set([...m.all, ...m.said].flatMap(words).map((w) => (/\d/.test(w) ? w : w.slice(0, 3))))];
  // The database compares other scripts letter for letter, and a number can be typed with commas: then every text is read.
  return out.every((w) => /^[\x20-\x7e]+$/.test(w) && !/[%_]/.test(w) && !/^\d{4,}$/.test(w)) ? out : [];
}

/**
 * Erases the copies outside the entries themselves: chat lines of both sides, kept questions, follow-ups, the log.
 * `spare`: his message that asks for it.
 */
export function eraseCopies(store: Store, m: Matter, spare?: number): void {
  const look = pieces(m);
  const side = (t: string): boolean => sideCopy(t, m);
  // An answer of Jigri's in the chat that names two words of the matter goes: no word of his is lost with it, and it would be repeated.
  const answer = (t: string): boolean => side(t) || m.all.some((x) => (named1(t, x) || ownWords(x) === '') && shareOwn(t, x).n >= Math.min(words(x).length <= 8 ? 2 : 3, telling(words(x)).length || 1));
  // Away from the talk about it, and in a long answer, only one that says most of it in one place, by more than its date: a page
  // of 14 Dec that holds "service" and "march" is not about a car service told on 26 Dec (real erase, 26 Dec 2026: eight old answers went).
  const most = (p: string, x: string): boolean => {
    const s = shareOwn(p, x);
    return s.n >= Math.min(3, s.of) && s.n >= s.of * 0.6 && beyondDate(p, x);
  };
  const repeats = (t: string): boolean => places(t).some((p) => m.all.some((x) => words(x).length > 0 && most(p, x)));
  // And the answers to a question of his about it, which hold only its value ("14 march 2027").
  const told = new Set(m.named.flatMap((x) => answersHolding(store.rowsWith([]), x, store.facts().map((f) => f.fact).filter((f) => !m.named.includes(f)), m.from)));
  // His line that is the source of another note in use stays with that note.
  const kept = new Set(store.facts().flatMap((f) => (f.said ? [f.said] : [])));
  // Soon after his line, and in the part of the chat that the model still reads, one word is enough ("you said you might go
  // work with your friend"). Those are Jigri's own lines; what he wrote is never deleted on one word.
  const rows = store.rowsWith([]).slice(-RECENT);
  const recent = rows.length > 0 ? rows[0]!.id : 0;
  const inTalk = (id: number): boolean => (m.from === undefined ? id >= recent : id > m.from && (id >= recent || id <= m.from + RECENT));
  // A word that is in some of Jigri's older answers is one of this chat's everyday words: alone it says nothing.
  const before = m.from === undefined ? [] : store.rowsWith([]).filter((r) => r.role === 'assistant' && r.id < m.from!).map((r) => words(r.text));
  const rare = m.all.map((x) => words(ownWords(x)).filter((t) => before.filter((have) => have.some((w) => same(w, t))).length < 3).join(' '));
  const near1 = (r: { id: number; text: string }): boolean => rare.some((x) => share(r.text, x).n > 0);
  // A long text of Jigri's (a morning brief) loses the lines on the matter only.
  const cut = (r: { id: number; text: string }): void => {
    const on = (p: string): boolean => m.all.some((x) => words(x).length > 0 && (most(p, x) || (named1(p, x) && echoes(p, x))));
    const next = withoutLines(r.text, on, (p) => m.all.some((x) => named1(p, x)));
    if (next === r.text) return;
    if (words(next).length < 3) store.deleteRow(r.id);
    else store.rewriteRow(r.id, next);
  };
  for (const r of store.rowsWith(look)) {
    // What Jigri said before he told it is not about it.
    if (r.role === 'assistant' && m.from !== undefined && r.id < m.from) continue;
    if (r.role === 'assistant' && places(r.text).length > 1) cut(r);
    else if (r.role === 'assistant' ? told.has(r.id) || (!inTalk(r.id) ? repeats(r.text) : answer(r.text) || near1(r)) : r.id !== spare && isCopy(r.text, m) && !kept.has(r.text.replace(/\s+/g, ' ').trim())) store.deleteRow(r.id);
  }
  // His earlier orders about it say nothing more, but they name it: only that he ordered something is kept.
  for (const r of store.rowsWith([])) if (r.role === 'user' && r.id !== spare && onlyOrders(r.text, m)) store.rewriteRow(r.id, ORDER_KEPT);
  // A note that stays (one sentence, two matters) no longer carries the sentence with the erased one in it.
  for (const f of [...store.facts(), ...store.awayFacts()]) if (f.said !== undefined && (m.all.includes(f.said) || m.said.includes(f.said) || (!enough(f.fact, m.named[0] ?? '') && m.named.some((x) => words(x).length > 1 && holdsAll(f.said!, x))))) store.clearSaid(f.id);
  // A check-in planned in the days after it, on one word of it: it would ask him about what he had erased.
  if (m.at !== undefined) store.eraseFollowupsBetween(m.at, new Date(Date.parse(m.at) + 3 * 86_400_000).toISOString(), (t) => m.all.some((x) => named1(t, x)));
  for (const key of COPIES) {
    const raw = store.getKv(key);
    if (raw === undefined || !leaves(parsed(raw)).some(side)) continue;
    const next = without(parsed(raw), side);
    if (next === undefined) store.deleteKv(key);
    else store.setKv(key, typeof next === 'string' ? next : JSON.stringify(next));
  }
  store.eraseSideTexts((t) => leaves(parsed(t)).some(side), look);
}

/** Where a copy can still stand, in words for him. Anything unknown is a stored copy all the same. */
const PLACE: Record<string, string> = {
  messages: 'a line in our chat',
  jobs: 'a reminder',
  watchers: 'something I watch for you',
  proposals: 'an approval card',
  tasks: 'a note on open work',
  work: 'a message I am still answering',
};
const PLACE_KV: Record<string, string> = { traps: 'a price alert', skills: 'something you taught me' };

/**
 * Reads every text of every table and names the places where the matter, or something much like it, still stands.
 * Empty: no copy was found. `spare`, `ask`: his message that asks for it, in the chat and in the list of messages in hand.
 */
export function leftOf(store: Store, m: Matter, spare?: number, ask?: string): string[] {
  const out = new Set<string>();
  for (const t of store.everyText(pieces(m))) {
    if (t.table === 'messages' && t.rowid === spare) continue;
    for (const text of leaves(parsed(t.text))) {
      if (t.table === 'work' && ask !== undefined && text.trim() === ask.trim()) continue;
      if (!m.all.some((x) => places(text).some((p) => holdsAll(p, x))) && !m.named.some((x) => (t.table === 'memory' ? enough(text, x) : t.table === 'jobs' ? named1(text, x) : places(text).some((p) => near(p, x)) && !(t.table === 'messages' && asksOnly(text, x))))) continue;
      if (t.table === 'memory') out.add(t.away ? 'something else you told me to forget' : 'a note about you');
      else if (t.table === 'kv') out.add(PLACE_KV[t.key ?? ''] ?? 'a setting');
      else out.add(PLACE[t.table] ?? 'my records');
    }
  }
  // What he wrote in the talk after it, on one word of it ("rohit said he will pay by march"), and a note made from that. Not
  // deleted, as it can hold something new; a question of his ("what was i planning about my job?") holds nothing.
  if (m.from !== undefined) {
    const later = store.rowsWith([]).filter((r) => r.role === 'user' && r.id > m.from! && r.id <= m.from! + RECENT && r.id !== spare && r.text !== ERASE_ASKED && !/\?\s*$/.test(r.text) && !onlyAsks(r.text) && m.all.some((x) => named1(r.text, x)));
    if (later.length > 0) out.add(PLACE.messages!);
    const notes = [...store.facts(), ...store.awayFacts()].filter((f) => f.said !== undefined && later.some((r) => r.text.replace(/\s+/g, ' ').trim() === f.said));
    if (notes.length > 0) out.add('a note about you');
  }
  return [...out];
}
