import type { Fact, Store } from './store.js';
import { STOP, answersHolding, places, stem, valueWords } from './recall.js';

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
const holdsAll = (text: string, matter: string): boolean => {
  const s = share(text, matter);
  return s.of > 0 && s.n === s.of;
};
/** Enough of the matter is in the text for the text to be about it: half of its words and three of them, or all when it has fewer. */
const enough = (text: string, matter: string): boolean => {
  const s = share(text, matter);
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
  return words(matter).filter((w) => !value.has(w)).join(' ');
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
  const s = share(text, matter);
  return named1(text, matter) && beyondDate(text, matter) && (enough(text, matter) || (s.of === 3 && s.n === 2));
};

/** Two notes are one matter when they have the same words, both ways. "40 lakh from HDFC" and "15 lakh from HDFC" are two. */
const sameNote = (a: string, b: string): boolean => holdsAll(a, b) && holdsAll(b, a);

/**
 * A line of his is a copy when it says the matter and nothing else: no word in it is new. A line that adds something
 * ("my wife priya's birthday is june 4" beside "Wife is Priya") is his: it is not deleted, he is told that it is there.
 */
const isCopy = (line: string, m: Matter): boolean =>
  (m.all.some((x) => sameNote(line, x)) || m.named.some((x) => enough(line, x) && holdsAll([x, ...m.all].join(' '), line) && share(x, line).n * 2 > words(line).length)) && words(line).length > 0;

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
  /** The first of his chat lines it was in: an answer of Jigri's soon after it is about it on one word. */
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

/** `lines`: his chat lines out under an entry. */
export function matterOf(entries: readonly Fact[], lines: (id: number) => { id: number; text: string; at: string }[]): Matter {
  const text = (f: Fact): string[] => (f.fact === NO_WORDS ? lines(f.id).map((l) => l.text) : [f.fact]);
  const notes = entries.filter((f) => !isSentence(f));
  const first = entries.flatMap((f) => lines(f.id)).sort((a, b) => a.id - b.id)[0];
  return {
    named: (notes.length > 0 ? notes : entries).flatMap(text),
    all: [...new Set(entries.flatMap((f) => [...text(f), ...(f.said === undefined ? [] : [f.said])]))],
    ...(first ? { from: first.id, at: first.at } : {}),
  };
}

/** What else his erased messages said, that no note of his keeps: he is told that it went too. `by`: the words he named the matter by. */
export function alsoGone(gone: readonly Fact[], m: Matter, stays: readonly Fact[], by: readonly string[]): string[] {
  const said = [...new Set(gone.flatMap((f) => (f.said === undefined ? [] : [f.said])))];
  return said.flatMap((message) => {
    const matter = [...by, ...m.named.filter((x) => !sameNote(x, message))];
    const parts = clauses(message);
    // Note and message in two languages: which part was erased cannot be told, so nothing is said of the rest.
    if (matter.length === 0 || parts.length < 2 || !parts.some((c) => matter.some((x) => share(c, x).n > 0))) return [];
    return parts.filter((c) => words(c).length >= 2 && !matter.some((x) => share(c, x).n > 0) && !stays.some((f) => enough(c, f.fact) || enough(f.fact, c))).map((c) => c.trim());
  });
}

/**
 * He only asked for it: "when is my car service due?" names what the note was about and not what it said, so it is no copy. Only a
 * question that asks when, what, where, who or how much, with at most half of the matter's words in it and none of its numbers.
 */
const asksOnly = (text: string, matter: string): boolean => {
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
  const out = [...new Set(m.all.flatMap(words).map((w) => (/\d/.test(w) ? w : w.slice(0, 3))))];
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
  const answer = (t: string): boolean => side(t) || m.all.some((x) => (named1(t, x) || ownWords(x) === '') && share(t, x).n >= Math.min(words(x).length <= 8 ? 2 : 3, words(x).length || 1));
  // Away from the talk about it, and in a long answer, only one that says most of it in one place, by more than its date: a page
  // of 14 Dec that holds "service" and "march" is not about a car service told on 26 Dec (real erase, 26 Dec 2026: eight old answers went).
  const most = (p: string, x: string): boolean => {
    const s = share(p, x);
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
  const near1 = (r: { id: number; text: string }): boolean => m.all.some((x) => named1(r.text, x));
  for (const r of store.rowsWith(look)) {
    if (r.role === 'assistant' ? told.has(r.id) || (places(r.text).length > 1 || !inTalk(r.id) ? repeats(r.text) : answer(r.text) || near1(r)) : r.id !== spare && isCopy(r.text, m) && !kept.has(r.text.replace(/\s+/g, ' ').trim())) store.deleteRow(r.id);
  }
  // His earlier orders about it say nothing more, but they name it: only that he ordered something is kept.
  if (m.from !== undefined) for (const r of store.rowsWith([])) if (r.role === 'user' && r.id > m.from && r.id <= m.from + RECENT && r.id !== spare && onlyOrders(r.text, m)) store.rewriteRow(r.id, ORDER_KEPT);
  // A note that stays (one sentence, two matters) no longer carries the sentence with the erased one in it.
  for (const f of [...store.facts(), ...store.awayFacts()]) if (f.said !== undefined && (m.all.includes(f.said) || (!enough(f.fact, m.named[0] ?? '') && m.named.some((x) => words(x).length > 1 && holdsAll(f.said!, x))))) store.clearSaid(f.id);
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
    const later = store.rowsWith([]).filter((r) => r.role === 'user' && r.id > m.from! && r.id <= m.from! + RECENT && r.id !== spare && r.text !== ERASE_ASKED && !/\?\s*$/.test(r.text) && m.all.some((x) => named1(r.text, x)));
    if (later.length > 0) out.add(PLACE.messages!);
    const notes = [...store.facts(), ...store.awayFacts()].filter((f) => f.said !== undefined && later.some((r) => r.text.replace(/\s+/g, ' ').trim() === f.said));
    if (notes.length > 0) out.add('a note about you');
  }
  return [...out];
}
