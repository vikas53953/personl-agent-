import type { InboundMessage } from './types.js';
import { TELEGRAM_REACTIONS } from './channels/telegram.js';
import { findDirectives } from './agent/directives.js';

/**
 * The emoji put on the owner's message the moment it arrives, picked from his own words by
 * plain rules so it lands before the model has even started. Every emoji here is on
 * Telegram's allowed list. First match wins, so the order is the priority.
 */
const RULES: [RegExp, string][] = [
  // He asks for quiet or a pause: a salute, no noise.
  [/\b(do not reply|don'?t reply|no reply|wait|ruko|ruk ja|thehro|chup)\b/, '🫡'],
  [/\b(remind|reminder|yaad\s+(dila|kara|karva|rakh)|alarm|snooze|chete\s+kara)/, '✍'],
  [/\b(remember|note (this|that|down)|save (this|that)|yaad rakh|likh lo|likh le)\b/, '✍'],
  [/\b(thanks|thank you|thank u|thx|ty|shukriya|dhanyavaa?d|dhanwaad|meharbani)\b/, '🙏'],
  [/\b(congrat\w*|badhai|mubarak\w*|vadhaiyan|happy birthday|anniversary|promotion|i won|jeet gaye|jit gaye|pass ho gaya|got the job)\b/, '🎉'],
  [/\b(sad|upset|tired|thak gaya|thak gayi|stress\w*|tension|pareshan|dukhi|udaas|sick|bimar|bukhar|neend nahi|can'?t sleep|cannot sleep|lonely|akela|worried|dard|pain|hurt)\b/, '🤗'],
  [/\b(died|passed away|guzar gaye|expired|accident|lost my)\b/, '😢'],
  [/\b(haha+|hehe+|lol|lmao|rofl|joke|chutkula|mazak|funny)\b/, '🤣'],
  [/\b(love (it|you|this)|awesome|amazing|great|superb|perfect|brilliant|nice one|well done|good job|shabaa?sh|badhiya|vadhiya|kamaal|zabardast|wah)\b/, '❤'],
  [/\b(search|look up|google|find out|latest|news|khabar|weather|mausam|score|price|rate|bhav|stock|nifty|sensex|bitcoin|btc|mail|email|inbox|calendar|meeting|schedule|kab hai|check)\b/, '👀'],
  [/\b(urgent|asap|jaldi|zaroori|abhi ke abhi|right now|emergency)\b/, '🔥'],
  [/^\s*(hi+|hey+|hello+|helo|namaste|namaskar|sat sri akal|ssa|good (morning|afternoon|evening|night)|gm|gn|ki haal\w*|kiddan|kaise ho|kya haal\w*|sup|yo)\b/, '🤗'],
  [/^\s*(ok(ay)?|k|kk|theek( hai)?|thik( hai)?|done|ho gaya|got it|fine|cool|sahi|acha|accha|haan|yes|yep|hanji|ji)\s*[.!]*\s*$/, '👌'],
  [/\?|\b(what|why|how|when|where|which|who|can you|could you|should i|kya|kyu|kyun|kaise|kab|kahan|kaun|kinna|kiven|kithe|ki hai|tips?|suggest|batao|bata do|dasso|das do|explain|samjhao|tell me|give me|help)\b/, '🤔'],
];

/** The reaction for one message. A photo, file or voice note gets "seen"; anything unmatched a thumbs-up. */
export function reactionFor(m: Pick<InboundMessage, 'text' | 'files' | 'attachments' | 'unsupported'>): string {
  if (m.files?.length || m.attachments?.length || m.unsupported) return '👀';
  const text = m.text.toLowerCase().replace(/[’`]/g, "'");
  for (const [re, emoji] of RULES) if (re.test(text)) return emoji;
  return '👍';
}

/** Telegram shows "typing" for about 5 seconds, so it is sent again a little sooner than that. */
export const TYPING_EVERY_MS = 4000;

/**
 * Chat-feel switches (13 Dec 2026). All off when left out, so the app behaves as before;
 * `src/main.ts` turns them on. Each milestone adds only its own fields.
 */
export interface Feel {
  /** M2-1: plain typed messages that arrive within this many ms of each other are read as one turn. 0 or absent = off. */
  burstMs?: number;
  /** M2-3: a "Searching the web..." line goes out when a lookup starts and is edited into the answer. */
  searching?: boolean;
  /** M2-4: /stop names the request it halted. */
  stopSays?: boolean;
}

/** What the live bot runs with. */
export const FEEL_ON: Feel = { burstMs: 2000, searching: true, stopSays: true };

/**
 * M2-2: the model may answer with only [[REACT {"emoji":"👍"}]] when no words are needed.
 * Used when a REACT line is all that is usable in a reply that holds one: no text and
 * nothing else for the app to do. An emoji off Telegram's list, or a line that is not
 * valid JSON, gives a thumbs-up rather than nothing, so his message is never left looking
 * unread and never gets "could not put an answer together" for a plain "ok".
 */
export const REACT_FALLBACK = '👍';

/** What the chat the model reads keeps for a turn answered with a reaction only. Written by the app. */
export function reactedLine(emoji: string): string {
  return `Reacted: ${emoji}`;
}

/** The emoji a REACT line asks for, if it is one Telegram allows. "❤️" and "👍🏽" are read as "❤" and "👍". */
function allowedEmoji(json: string): string | undefined {
  let o: unknown;
  try {
    o = JSON.parse(json);
  } catch {
    return undefined;
  }
  const e = o && typeof o === 'object' ? (o as { emoji?: unknown }).emoji : undefined;
  if (typeof e !== 'string') return undefined;
  const bare = e.trim().replace(/\uFE0F/g, '').replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '');
  return TELEGRAM_REACTIONS.has(bare) ? bare : undefined;
}

/**
 * The reaction a reply asks for, or undefined when it has no REACT line. The first allowed
 * emoji wins; when no line holds one (bad emoji, broken JSON, cut off), REACT_FALLBACK.
 * The caller removes the lines themselves with clean(), which knows REACT.
 */
export function reactAsk(reply: string): string | undefined {
  if (!/\[\[REACT\b/.test(reply)) return undefined;
  for (const d of findDirectives(reply, ['REACT'])) {
    const e = allowedEmoji(d.json);
    if (e) return e;
  }
  return REACT_FALLBACK;
}
