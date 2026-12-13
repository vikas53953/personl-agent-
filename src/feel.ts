import type { InboundMessage } from './types.js';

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
 * Feel behaviour that would change what older tests see. Everything is off in `App` by
 * default and switched on in `src/main.ts`. Each milestone adds its own fields.
 */
export interface Feel {
  /** M3: Done and snooze under a fired reminder, Undo after "Reminder set:", Cancel buttons under /reminders, the list by plain words. */
  reminderButtons?: boolean;
  /** M3: a question from the model may come with two to four answers as buttons ([[CHOICES ...]]). */
  choices?: boolean;
  /**
   * M4: a web answer ends with a "Sources:" block of 1 to 3 links from the reader's result of
   * that turn, and every other link in a reply written from web, mail, photo or file text is
   * taken out or made untappable (`src/links.ts`).
   */
  sources?: boolean;
}
