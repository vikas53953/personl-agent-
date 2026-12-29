import type { Store } from './store.js';

/**
 * Page v10, C4 (trap and poll, like SNMP). A trap he set and a real emergency are sent at once.
 * Everything else Jigri would have texted first waits here and goes out as one part of the morning brief
 * (his pick of 19 Dec 2026: once a day).
 */

export interface Waited {
  text: string;
  at: number;
  /** His brief is off: replies that asked something else while this line was offered. */
  passed?: number;
}

/**
 * Vikas, 26 Dec 2026: an evening brief beside the morning one. Each has its own time and its own "off"; what both share
 * (the news he follows, the city, the questions that wait) is told in whichever comes first. The time is the app's pick.
 */
export const EVENING_TIME = 'evening_time';
/**
 * The time while he has set none. Off for now (27 Dec 2026): the evening brief goes live unsent until its last test chats
 * are right. AGENT_EVENING_BRIEF=1 turns the default on. A time he asks for himself always counts.
 */
export const defaultEvening = (): string => (process.env.AGENT_EVENING_BRIEF?.trim() === '1' ? '21:00' : 'off');

/** An evening brief's time, 24 hours: "16:00" to "23:00". Returns "HH:MM", or undefined. */
export function validEveningTime(s: string): string | undefined {
  const t = /^(\d{2}):(\d{2})$/.exec(s.trim());
  const mins = Number(t?.[1]) * 60 + Number(t?.[2]);
  return t && Number(t[2]) <= 59 && mins >= 16 * 60 && mins <= 23 * 60 ? t[0] : undefined;
}

/** True when no brief comes at all, so a question that waits is asked in the chat instead. */
export function briefsOff(store: Store): boolean {
  return store.getKv('brief_time') === 'off' && (store.getKv(EVENING_TIME) ?? defaultEvening()) === 'off';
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

/** Held lines that are no longer to be asked: he has told how it went, had the matter forgotten, or switched follow-ups off. Says how many went. */
export function dropWaited(store: Store, now: Date, gone: (w: Waited) => boolean): number {
  const all = readWaited(store, now);
  const left = all.filter((w) => !gone(w));
  if (left.length === all.length) return 0;
  store.setKv(KEY, JSON.stringify(left));
  return all.length - left.length;
}

const PASSES = 3;
const SMALL = new Set('the and you your did how was were are for that this with what when which has have had from now not but out get got its hai tha thi kya aur kaisi kaisa kaise raha rahi rahe gaya gayi'.split(' '));
const words = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? []).filter((w) => !SMALL.has(w));

/**
 * His brief is off and a held line was offered to the reply. It goes once a question in the reply names the same thing.
 * Another question ("which date?") leaves it for his next message; after three of those it goes, so it cannot be asked for days.
 */
export function offeredWaited(store: Store, one: Waited, reply: string, now: Date): void {
  // He is texted like a friend, so a question may come without its mark ("so how'd the CIO thing go").
  const asks = (reply.match(/[^.!?\n]+\??/g) ?? []).filter((q) => /\?|\b(how|how'd|kaisi|kaisa|kaise)\b/i.test(q));
  if (asks.length === 0) return;
  const about = new Set(words(one.text));
  const asked = asks.some((q) => words(q).some((w) => about.has(w)));
  const passed = (one.passed ?? 0) + 1;
  const all = readWaited(store, now);
  const same = (w: Waited): boolean => w.text === one.text && w.at === one.at;
  if (!asked && passed < PASSES) return void store.setKv(KEY, JSON.stringify(all.map((w) => (same(w) ? { ...w, passed } : w))));
  store.setKv(KEY, JSON.stringify(all.filter((w) => !same(w))));
  store.audit('job', asked ? 'poll: a held line was asked in the chat, his brief is off' : `poll: a held line was offered ${PASSES} times and not asked, his brief is off`);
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
