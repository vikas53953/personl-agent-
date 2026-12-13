import type { Fact } from './store.js';
import { formatWhen } from './time.js';

const REMEMBER = /\[\[REMEMBER\s+(\{.*?\})\s*\]\]/gs;
const FORGET = /\[\[FORGET\s+(\{.*?\})\s*\]\]/gs;
const MAX_FACT = 300;
const MAX_PER_REPLY = 5;
export const MAX_FACTS = 200;

export interface MemoryChanges {
  /** The reply with every memory directive removed. */
  text: string;
  remember: string[];
  /**
   * M5: the facts, among `remember`, that the model marked `"quiet":true` (noticed in passing, not
   * asked for). A fact written twice counts only when every copy of it is marked.
   */
  quiet: string[];
  /** Facts to delete, already resolved from their list numbers. */
  forget: Fact[];
  rejected: number;
  /** M5: how many of `rejected` were REMEMBER lines marked quiet. */
  rejectedQuiet: number;
  /** How many of `rejected` were REMEMBER lines of any kind. */
  rejectedRemember: number;
}

/** M5: a REMEMBER line the model marked as noticed in passing. Read from the raw line, so a broken one counts too. */
const QUIET_MARK = /"quiet"\s*:\s*true/;

/**
 * The model asks to save or delete a fact by writing [[REMEMBER {...}]] or
 * [[FORGET {...}]]. The app validates and applies it. Call this only for
 * replies to the owner's own words: text from mail or the web must never be
 * able to write memory (spec F2-5).
 */
export function extractMemory(reply: string, facts: Fact[]): MemoryChanges {
  const remember: string[] = [];
  const quiet: string[] = [];
  const forget: Fact[] = [];
  const loud = new Set<string>();
  let rejected = 0;
  let rejectedQuiet = 0;
  let rejectedRemember = 0;

  for (const m of reply.matchAll(FORGET)) {
    const n = parse(m[1])?.n;
    const fact = typeof n === 'number' && Number.isInteger(n) ? facts[n - 1] : undefined;
    if (fact && !forget.includes(fact)) forget.push(fact);
    else rejected++;
  }
  for (const m of reply.matchAll(REMEMBER)) {
    const o = parse(m[1]);
    const raw = o?.fact;
    const fact = typeof raw === 'string' ? tidyFact(raw.replace(/[\u0000-\u001f]/g, ' ').trim().replace(/\s+/g, ' ')) : '';
    const marked = o ? o.quiet === true : QUIET_MARK.test(m[1] ?? '');
    if (fact && fact.length <= MAX_FACT && remember.length < MAX_PER_REPLY) {
      remember.push(fact);
      if (!marked) loud.add(fact);
      else if (!quiet.includes(fact)) quiet.push(fact);
    } else {
      rejected++;
      rejectedRemember++;
      if (marked) rejectedQuiet++;
    }
  }
  const text = reply.replace(REMEMBER, '').replace(FORGET, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text, remember, quiet: quiet.filter((f) => !loud.has(f)), forget, rejected, rejectedQuiet, rejectedRemember };
}

/**
 * A fact as it is kept and shown: without "Owner's", "The owner" or "The user" in front, first
 * letter in upper case. "Owner's favourite number is 47." reads "Favourite number is 47."
 * Facts stored before this rule are shown the same way, so /memory never talks about "Owner".
 */
export function tidyFact(fact: string): string {
  const rest = fact.replace(/^\s*(the\s+)?(owner|user)(['\u2019]s)?\s+/i, '');
  if (!rest) return fact;
  return rest === fact ? fact : rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** His own words ask for it to be kept ("yaad rakhna", "remember that", "note kar lo"). Anything else the model saves is a quiet save. */
const ASKS_TO_KEEP =
  /\b(remember|don'?t forget|do not forget|never forget|note (this|that|it|down|kar\w*)|save (this|that|it)|keep (this|that|it) in mind|yaad (rakh|rakkh)\w*|bhool\w*\s+mat|mat\s+bhool\w*|likh (l[oe]|lena|lo)|note kar\w*|save kar\w*|chete rakh\w*)/i;

export function asksToKeep(ownerText: string): boolean {
  return ASKS_TO_KEEP.test(ownerText.replace(/[\u2019`]/g, "'"));
}

/** M5: a fact with one of these in it is never saved without the owner seeing it. */
const SECRET = /\b(pins?|otps?|passwords?|passcodes?|cvv|aadhaa?r|pan|card\s+number|account\s+number)\b|\d{6,}/i;

/** M5: what `quietSaves` settles for one reply. */
export interface QuietSaves {
  /** The facts to save, each once. */
  remember: string[];
  /** Those among them saved without a "Saved:" line. */
  hidden: string[];
  /** True for a fact, or a leftover REMEMBER line, whose refusal the owner is not told about. */
  silent(factOrLine: string): boolean;
  /** Refused lines the owner is told about. */
  rejected: number;
}

/**
 * M5 quiet saves, for a reply written from the owner's own words. A fact is saved once however
 * often the reply has it. With `on` (the chat holds no outside text and the message was not
 * forwarded) a fact marked quiet is saved without a line, and:
 * - one that holds a secret (a PIN, an OTP, a card or account number, six or more digits in a
 *   row) is dropped without a word and never stored;
 * - one the list already has (compared in lower case) is skipped without a word;
 * - a quiet line that is refused (too long, broken, the sixth in a reply, memory full) earns no
 *   error line;
 * - when the same reply forgets something, it is a correction, so the new fact shows its line.
 * Without `on` every fact is an ordinary one: its line shows and its refusal is told.
 */
export function quietSaves(mem: MemoryChanges, stored: Fact[], on: boolean, asked = true): QuietSaves {
  const once = [...new Set(mem.remember)];
  // He did not ask for anything to be kept, and nothing is forgotten (so it is no correction):
  // every save in this reply is a quiet one, whether or not the model marked it.
  const all = !asked && mem.forget.length === 0;
  if (!on) {
    if (!all) return { remember: once, hidden: [], silent: () => false, rejected: mem.rejected };
    // Outside text is in the chat the model read, so nothing is saved unseen (law 4), and he did
    // not ask for a save: the noticed facts are dropped without a word.
    return { remember: [], hidden: [], silent: (x) => !/^\[\[FORGET\b/.test(x), rejected: mem.rejected - mem.rejectedRemember };
  }
  const same = (s: string) => s.trim().toLowerCase();
  const known = new Set(stored.filter((f) => !mem.forget.includes(f)).map((f) => same(tidyFact(f.fact))));
  const quiet = new Set(all ? once : mem.quiet);
  const remember = once.filter((f) => !quiet.has(f) || (!SECRET.test(f) && !known.has(same(f))));
  return {
    remember,
    hidden: mem.forget.length > 0 ? [] : remember.filter((f) => quiet.has(f)),
    silent: (x) => quiet.has(x) || (/^\[\[REMEMBER\b/.test(x) && (all || QUIET_MARK.test(x))),
    rejected: mem.rejected - (all ? mem.rejectedRemember : mem.rejectedQuiet),
  };
}

/**
 * M5: the reply without its REMEMBER lines marked quiet. A turn that holds outside text never
 * saves anything; a fact the model only noticed in passing is then just dropped, with no
 * second model call and no line telling the owner that memory is off.
 */
export function withoutQuiet(text: string): string {
  const drop = (line: string) => (QUIET_MARK.test(line) ? '' : line);
  return text.replace(/\[\[REMEMBER\b.*?\]\]/gs, drop).replace(/\[\[REMEMBER\b(?:(?!\[\[|\]\])[\s\S])*$/, drop);
}

function parse(json: string | undefined): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(json ?? '');
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** What the owner sees for /memory. */
export function memoryList(facts: Fact[], tz: string): string {
  if (facts.length === 0) return "I don't remember anything about you yet. Tell me something and I will keep it.";
  const lines = facts.map((f, i) => `${i + 1}. ${tidyFact(f.fact)} (learned ${formatWhen(f.learnedAt, tz).split(',')[0]})`);
  return `${lines.join('\n')}\nTo remove one, send: /memory forget ${facts.length}`;
}

/** What the model is given each turn, with the same numbers the owner sees. */
export function memoryNote(facts: Fact[]): string {
  if (facts.length === 0) return 'What you remember about the owner: nothing yet.';
  return `What you remember about the owner:\n${facts.map((f, i) => `${i + 1}. ${tidyFact(f.fact)}`).join('\n')}`;
}
