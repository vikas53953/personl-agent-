import type { Store } from './store.js';

/**
 * Page v10, C4 (trap and poll, like SNMP). A trap he set and a real emergency are sent at once.
 * Everything else Jigri would have texted first waits here and goes out as one part of the morning brief
 * (his pick of 19 Dec 2026: once a day).
 */

export interface Waited {
  text: string;
  at: number;
}

const KEY = 'poll_waited';
const MAX = 20;
const KEEP_MS = 3 * 86_400_000;

export function readWaited(store: Store, now: Date): Waited[] {
  try {
    const v = JSON.parse(store.getKv(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as Waited[]).filter((w) => typeof w?.text === 'string' && now.getTime() - w.at <= KEEP_MS) : [];
  } catch {
    return [];
  }
}

export function addWaited(store: Store, text: string, now: Date): void {
  const all = readWaited(store, now).filter((w) => w.text !== text);
  all.push({ text: text.slice(0, 300), at: now.getTime() });
  store.setKv(KEY, JSON.stringify(all.slice(-MAX)));
  store.audit('job', 'poll: a line of its own was held for the morning brief');
}

/** Drops what a brief has carried: everything that waited up to `upTo`. */
export function clearWaited(store: Store, upTo: Date): void {
  const left = readWaited(store, upTo).filter((w) => w.at > upTo.getTime());
  store.setKv(KEY, JSON.stringify(left));
}

/** One line that was asked in the chat instead, because his brief is off. */
export function dropWaited(store: Store, one: Waited, now: Date): void {
  store.setKv(KEY, JSON.stringify(readWaited(store, now).filter((w) => w.text !== one.text || w.at !== one.at)));
  store.audit('job', 'poll: a held line was asked in the chat, his brief is off');
}

const NEWS = 'news_topics';
export const NEWS_MAX = 6;

/** The news he follows, as he named it in chat (his pick of 19 Dec 2026). */
export function newsTopics(store: Store): string[] {
  try {
    const v = JSON.parse(store.getKv(NEWS) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string').slice(0, NEWS_MAX) : [];
  } catch {
    return [];
  }
}

/** Letters in any script, digits, spaces and a few signs: a topic is search words, never an address. */
export function validTopic(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s.normalize('NFKC').replace(/\s+/g, ' ').trim();
  return t.length >= 2 && t.length <= 40 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} &+'-]*$/u.test(t) ? t : undefined;
}

export function setNewsTopics(store: Store, topics: string[]): void {
  store.setKv(NEWS, JSON.stringify(topics.slice(0, NEWS_MAX)));
}
