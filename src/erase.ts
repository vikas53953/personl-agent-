import type { Fact, Store } from './store.js';
import { matterWords, meets, wordsOf } from './recall.js';

// "Erase it for good" (his choice 4, 19 Dec 2026), made to hold in code (run 39, 25 Dec 2026: the note was erased while his
// own sentence had been put away as a second entry in the same step, and came back one message later).
// The app itself finds every copy of the matter, erases it, then reads the whole database once more. What it cannot
// erase is told to him by the app; the model's word is not relied on for either.

/** How much of the matter a text holds: how many of its words, and how many it has. */
function share(text: string, matter: string): { n: number; of: number } {
  const terms = matterWords(matter);
  const have = wordsOf(text);
  return { n: terms.filter((t) => have.some((w) => meets(w, t))).length, of: terms.length };
}

/** The text is about this very matter: at least two of its words, and four in five of them. A changed value ("march", now "may") is not. */
export function sameMatter(text: string, matter: string): boolean {
  const s = share(text, matter);
  return s.of >= 2 && s.n >= 2 && s.n >= s.of * 0.8;
}

/**
 * A line of his is a copy of the matter when it says the matter and little else. One that has the same words in it but is
 * about something else ("book a cab for priya, my sister is moving her stuff ...") is not deleted: he is told that it is there.
 */
const isCopy = (line: string, matter: string): boolean => {
  if (!sameMatter(line, matter)) return false;
  const own = share(matter, line);
  return own.n >= own.of * 0.5;
};

/** It may be about the matter: too much alike to call everything gone, not enough to erase it unasked. */
export function likeMatter(text: string, matter: string): boolean {
  const s = share(text, matter);
  return s.of >= 2 && s.n >= Math.min(3, s.of) && s.n >= s.of * 0.5;
}

/** An entry that is his whole sentence, kept because it was in no note. */
const isSentence = (f: Fact): boolean => f.said !== undefined && f.said.slice(0, 300) === f.fact;
const sameSaid = (a: Fact, b: Fact): boolean => a.said !== undefined && a.said === b.said;

/**
 * Every entry, in use or put away, that is the same matter as one he had erased. From a note to his sentence and to a
 * note that says the same. From his sentence to a note only when that is the one note made from it, and no note was
 * named: one sentence can hold two matters, and the other one stays. Another matter he had put away stays put away.
 */
export function sameEntries(named: readonly Fact[], all: readonly Fact[]): Fact[] {
  const out = new Map(named.map((f) => [f.id, f] as const));
  const notes = named.filter((f) => !isSentence(f));
  for (const f of notes) for (const o of all) if (!out.has(o.id) && ((isSentence(o) && (sameSaid(o, f) || sameMatter(o.fact, f.fact))) || (!isSentence(o) && sameMatter(o.fact, f.fact) && sameMatter(f.fact, o.fact)))) out.set(o.id, o);
  if (notes.length === 0)
    for (const f of named) {
      const from = all.filter((o) => !out.has(o.id) && !isSentence(o) && (sameSaid(o, f) || sameMatter(f.fact, o.fact)));
      if (from.length === 1) out.set(from[0]!.id, from[0]!);
    }
  return [...out.values()];
}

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

/** What was erased: `named` is the matter itself (the notes, or his sentence when there is no note), `all` every entry's words. */
export interface Matter {
  named: string[];
  all: string[];
}
export function matterOf(entries: readonly Fact[]): Matter {
  const notes = entries.filter((f) => !isSentence(f));
  return { named: (notes.length > 0 ? notes : entries).map((f) => f.fact), all: entries.map((f) => f.fact) };
}

/** What is kept of his message when it named what he wanted erased. In brackets: a look-up in his own lines never finds it. */
export const ERASE_ASKED = '[He asked you to erase something for good.]';
/** The text holds any word of the matter. */
export const names = (text: string, m: Matter): boolean => m.named.some((x) => share(text, x).n > 0);

/** Beginnings of the matter's words, so the database hands over only texts that can hold it. Two words that meet share their first three letters. */
function pieces(matters: readonly string[]): string[] {
  const out = [...new Set(matters.flatMap(matterWords).map((w) => (/^\d/.test(w) ? w : w.slice(0, 3))))];
  // The database compares other scripts letter for letter: then every text is read.
  return out.every((w) => /^[\x20-\x7e]+$/.test(w) && !/[%_]/.test(w)) ? out : [];
}

/**
 * Erases the copies outside the entries themselves: chat lines of both sides, kept questions, follow-ups, the log.
 * `spare`: his message that asks for it; it stays unless it holds the matter itself (that is decided before this).
 */
export function eraseCopies(store: Store, m: Matter, spare?: number): void {
  const look = pieces(m.all);
  const about = (t: string): boolean => m.all.some((x) => sameMatter(t, x));
  // An answer of Jigri's that names two words of the matter is about it: no word of his is lost with it. With a long sentence, three.
  const answerAbout = (t: string): boolean => about(t) || m.named.some((x) => share(t, x).n >= (matterWords(x).length <= 8 ? 2 : 3));
  // His line that is the source of another note in use stays with that note.
  const kept = new Set(store.facts().flatMap((f) => (f.said ? [f.said] : [])));
  for (const r of store.rowsWith(look)) {
    if (r.role === 'assistant' ? answerAbout(r.text) : r.id !== spare && m.all.some((x) => isCopy(r.text, x)) && !kept.has(r.text.replace(/\s+/g, ' ').trim())) store.deleteRow(r.id);
  }
  // A note that stays (one sentence, two matters) no longer carries the sentence with the erased one in it.
  for (const f of [...store.facts(), ...store.awayFacts()]) if (f.said !== undefined && !about(f.fact) && m.named.some((x) => sameMatter(f.said!, x))) store.clearSaid(f.id);
  for (const key of COPIES) {
    const raw = store.getKv(key);
    if (raw === undefined || !leaves(parsed(raw)).some(answerAbout)) continue;
    const next = without(parsed(raw), answerAbout);
    if (next === undefined) store.deleteKv(key);
    else store.setKv(key, typeof next === 'string' ? next : JSON.stringify(next));
  }
  store.eraseSideTexts(answerAbout, look);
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
  for (const t of store.everyText(pieces(m.all))) {
    if (t.table === 'messages' && t.rowid === spare) continue;
    for (const text of leaves(parsed(t.text))) {
      if (t.table === 'work' && ask !== undefined && text.trim() === ask.trim()) continue;
      if (!m.all.some((x) => sameMatter(text, x)) && !m.named.some((x) => likeMatter(text, x))) continue;
      if (t.table === 'memory') out.add(t.away ? 'something else you told me to forget' : 'a note about you');
      else if (t.table === 'kv') out.add(PLACE_KV[t.key ?? ''] ?? 'a setting');
      else out.add(PLACE[t.table] ?? 'my records');
    }
  }
  return [...out];
}
