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
  /** Facts to delete, already resolved from their list numbers. */
  forget: Fact[];
  rejected: number;
}

/**
 * The model asks to save or delete a fact by writing [[REMEMBER {...}]] or
 * [[FORGET {...}]]. The app validates and applies it. Call this only for
 * replies to the owner's own words: text from mail or the web must never be
 * able to write memory (spec F2-5).
 */
export function extractMemory(reply: string, facts: Fact[]): MemoryChanges {
  const remember: string[] = [];
  const forget: Fact[] = [];
  let rejected = 0;

  for (const m of reply.matchAll(FORGET)) {
    const n = parse(m[1])?.n;
    const fact = typeof n === 'number' && Number.isInteger(n) ? facts[n - 1] : undefined;
    if (fact && !forget.includes(fact)) forget.push(fact);
    else rejected++;
  }
  for (const m of reply.matchAll(REMEMBER)) {
    const raw = parse(m[1])?.fact;
    const fact = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f]/g, ' ').trim().replace(/\s+/g, ' ') : '';
    if (fact && fact.length <= MAX_FACT && remember.length < MAX_PER_REPLY) remember.push(fact);
    else rejected++;
  }
  const text = reply.replace(REMEMBER, '').replace(FORGET, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text, remember, forget, rejected };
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
  const lines = facts.map((f, i) => `${i + 1}. ${f.fact} (learned ${formatWhen(f.learnedAt, tz).split(',')[0]})`);
  return `${lines.join('\n')}\nTo remove one, send: /memory forget ${facts.length}`;
}

/** What the model is given each turn, with the same numbers the owner sees. */
export function memoryNote(facts: Fact[]): string {
  if (facts.length === 0) return 'What you remember about the owner: nothing yet.';
  return `What you remember about the owner:\n${facts.map((f, i) => `${i + 1}. ${f.fact}`).join('\n')}`;
}
