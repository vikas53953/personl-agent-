import type { InboundMessage } from './types.js';
import { TELEGRAM_REACTIONS } from './channels/telegram.js';
import { cut, findDirectives } from './agent/directives.js';

/**
 * The emoji put on the owner's message the moment it arrives, picked from his own words by
 * plain rules so it lands before the model has even started. Every emoji here is on
 * Telegram's allowed list. First match wins, so the order is the priority.
 */
/** Unwell, stressed, angry or low. Kept by name: the tone guard treats its hug as a sign that something is wrong, unlike the hug on a greeting. */
const LOW = /\b(sad|upset|tired|thak (gaya|gayi)|stress\w*|tension|pareshan|dukhi|udaas|sick|bimar|bukhar|fever|tabiyat|neend nahi|can'?t sleep|cannot sleep|lonely|akela|worried|scared|dar lag\w*|dard|pain|hurt|feeling (very |so |bahut )?(low|down|bad|sad)|mood (off|kharab)|bad day|worst day|fight|ladai|jhagda|angry|gussa|daant\w*|hospital|icu|operation|surgery|bored|bore ho\w*|frustrat\w*|irritat\w*|fed up|pak gaya|damn( it)?)\b|\bnot (feeling )?(well|good|great|ok(ay)?)\b|^\s*(fuck|shit|ugh+|uff+)\s*[.!]*\s*$|[😢😭😔😞😡😤]/u;

const RULES: [RegExp, string][] = [
  // He asks for quiet or a pause. "wait" only as an order, never "can't wait" or "wait what".
  [/\b(do not reply|don'?t reply|no reply|mat reply|reply mat)\b|^\s*(wait|ruko|ruk ja|thehro|chup)\b(?!\s*(what|kya)\b)|\bwait (\d+|a (sec|min|minute|moment)|kar|karo)\b/, '🫡'],
  // Grief.
  [/\b(died|passed away|pass away|guzar gaye?|guzar gayi|nahi rahe|death|funeral|rip|condolence\w*)\b/, '😢'],
  // Something went wrong for him: scam, hack, theft, crash.
  [/\b(accident|scam\w*|fraud|hack(ed)?|stolen|chori|crash(ed)?|otp (maang|manga|asked)|asked (for )?my otp)\b/, '😱'],
  // A loss, a fail, a miss, a no: heartbreak, never a party.
  [/\b(lost|(?<!stop )loss|haar gaye?|haar gaya|fail(ed)?|fail ho\w*|fired|laid off|job (chali|gayi)|rejected|didn'?t get|did not get|nahi mila|cancel(l)?ed|missed|delayed|breakup|broke up|ran out|nuksaan|ghaata|went (badly|bad|wrong)|kharab ho\w*)\b|💔/u, '💔'],
  // Unwell, stressed, angry, low: a hug.
  [LOW, '🤗'],
  // He owns up to a miss of ours ("did I ask for that?"): oops, not a thinking face.
  [/\b(did i (ask|say)|i never (asked|said)|maine kab (bola|kaha)|kab bola|where is (that|this) from|why did (you|u) (set|save|add))\b/, '🙈'],
  // A complaint about our own work, sarcasm included ("thanks for nothing", "great, you forgot again"): oops, never a thank-you or a heart.
  [/\b(wrong answer|that'?s (wrong|not right)|(yeh?|ye) galat hai|galat (hai|answer|reminder|bataya|lagaya|kiya)|phir (se )?galat|(you|u) (never|don'?t|dont|didn'?t|did not) (listen|get it|understand)|(you|u|tu|tune) (forgot|bhool gaya|broke|messed)|bhool gaya tu|not what i (asked|said|meant)|i didn'?t ask|why (are|r) (you|u) so slow|thanks for nothing|sunta (hi )?nahi|wtf is this|kya kar diya)\b/, '🙈'],
  [/\b(i hate (you|u)|hate (you|u)|nafrat)\b/, '💔'],
  [/\b(whatever|jo marzi|do what (you|u) want|rehne de|rehn de|chhod de|leave it|forget it|jaane de)\b/, '🤷'],
  [/\b(remind(er)?s?\b(?!\s+me\s+of)|yaad\s+(dila|kara|karva)\w*|alarm (laga|set)\w*|set (an? )?alarm|snooze|chete\s+kara)/, '✍'],
  [/\b(remember (this|that|my|ki|ke)|note (this|that|down)|save (this|that)|yaad rakh\w*|likh l[oe]|add\b[^.?!]*\b(event|appointment|calendar)|send (a |an )?(mail|email|message))\b/, '✍'],
  // An insult aimed at the agent: a raised eyebrow, before thanks, praise, jokes and greetings, so "hey idiot" is not hugged and "lol you are useless" is not laughed at.
  // Only when it is the whole message (after a greeting or "you"), or names "you": "mera manager idiot hai", "aaj ka din bekaar tha" and "mere saale ki shaadi" are not this.
  [/^\s*((hi+|hey+|hello+|oye|abe|you|u|tu|tum)\W+)*(you |u |tu |tum )?(are |r |is |hai |ho )?(an? |such an? |so |bada |ek dum )?(asshole|a\*+hole|idiot|stupid|dumb|moron|bastard|loser|useless|bewakoof|bevkoof|gadha|gadhe|nalayak|harami|kamin[ae]|chutiy[ae]|pagal)( bot| ho| hai| ho kya| hai kya)?\s*[.!?]*\s*$|\b(shut up|fuck (you|u|off)|f\*+k (you|u|off)|bhaa?d me jaa?)\b|\b(you|u|tu|tum)('re| are| r| ho| hai)? (an? |the |such an? |so |bahut |ek )?(asshole|idiot|stupid|dumb|moron|bastard|useless|worst|bakwas|bekaar|bewakoof|bevkoof|gadha|nalayak|harami|chutiya|pagal|sucks?)\b/, '🤨'],
  [/\b(thanks|thank you|thank u|thnx|thx|ty|tysm|shukriya|dhanyavaa?d|dhanwaad|meharbani)\b|🙏/u, '🙏'],
  [/\b(congrat\w*|badhai|mubarak\w*|vadhaiyan|happy birthday|happy anniversary|promotion|promoted|i won|we won|jeet gaye?|jit gaye?|pass ho gaya|passed|cleared|got the job|got selected|selected ho|first aaya|topper|profit|baby (boy|girl)|beta hua|beti hui|engaged|got married|new (car|house|home|bike|phone))\b/, '🎉'],
  [/\b(haha+|hehe+|lol+|lmao|rofl|joke|chutkula|mazak|funny)\b|[😂🤣]/u, '🤣'],
  [/\b(omg|wtf|what the hell|no way|unbelievable|kya baat hai|can'?t believe)\b/, '🤯'],
  [/\b(love (it|you|this|u)|awesome|amazing|superb|perfect|brilliant|nice one|well done|good job|proud|happy|khush|miss (you|u)|(you are|you'?re|u r|ur|tu) (the )?best|shabaa?sh|badhiya|vadhiya|kamaal|zabardast|wah)\b|[❤😍🥰]/u, '❤'],
  [/\b(urgent|asap|jaldi|zaroori|abhi ke abhi|emergency)\b/, '🔥'],
  [/\b(good night|gn|shubh ratri|so ja|sone ja|sleepy|neend aa)\b/, '😴'],
  [/^\s*(hi+|hey+|hello+|helo|namaste|namaskar|sat sri akal|ssa|good (morning|afternoon|evening)|gm|ki haal\w*|kiddan|kaise ho|kya haal\w*|sup|wass?up|what'?s up|yo)\b/, '🤗'],
  [/^\s*(ok(ay)?|k|kk|theek( hai)?|thik( hai)?|done|ho gaya|got it|fine|cool|ok cool|sahi|acha|accha|haan|yes|yep|hanji|ji|nice|hmm+)\s*[.!]*\s*$/, '👌'],
  [/\b(your name|u name|ur name|tera naam|tumhara naam|aapka naam|who are (you|u)|kaun ho|tu kaun|who (made|built|created) (you|u)|are (you|u) (real|human|a bot|ai)|ki kar reha|kya kar rahe?|what are (you|u) doing)\b/, '😁'],
  [/\b(code|coding|bug|error|script|python|javascript|server|firewall|fortinet|fortigate|palo ?alto|vpn|ipsec|ssl|router|switch|vlan|dns|proxy|port|config|deploy|api|linux|windows|laptop|wifi|docker|git|app crash\w*|not working|hang (ho|kar)\w*|phone (is )?(so )?slow)\b/, '👨‍💻'],
  [/\b(b+etter th[ae]n|versus|compare|comparison|which is (best|better)|kaun (sa )?(best|better|accha)|difference between)\b/, '🤓'],
  [/\b(search|look up|find out|latest|news|khabar|weather|mausam|score|nifty|bank ?nifty|sensex|bitcoin|btc|stock|share price|price of|kitna hai|inbox|my (mail|email|calendar|meetings?)|kab hai|check (my|the))\b/, '👀'],
  [/\b(road trip|trip|flight|holiday|vacation|chutti|ghumne|travel|goa|manali|party (kar|karenge|tonight|at)|(what a|kya) (match|game|shot|movie)|(watch|dekh)\w* (the )?match|match (dekh\w*|tonight|today|aaj|kal)|birthday party|movie|concert|shaadi|wedding|can'?t wait|excited|maza aa\w*)\b/, '🤩'],
  [/\b(gym|workout|went for a run|morning run|marathon|goal|target|challenge|streak|interview|exam|jeet\w*)\b/, '💯'],
  [/\b(who (is|was|are|were)|what (is|was|are)\b|how (does|do|did|is|are|far|many|much|long|old|big)\b|why (is|are|was)\b|when (was|is|did)\b|kaun (hai|tha|thi)|kya hota hai|meaning of|matlab kya|define|capital of|history of|full form)\b/, '🤓'],
  [/\b(can you|could you|will you|please|plz|pls|kar do|kar de|kar dena|bana do|bhej do|likh do|find me)\b/, '🫡'],
  [/\?|\b(what|why|how|when|where|which|who|should i|kya|kyu|kyun|kaise|kab|kahan|kaun|kinna|kiven|kithe|ki hai|tips?|suggest|buy|sell|invest|batao|bata do|dasso|das do|explain|samjhao|tell me|give me|help)\b/, '🤔'],
];

/** The reaction for one message. A photo, file or voice note gets "seen"; anything unmatched a thumbs-up. */
export function reactionFor(m: Pick<InboundMessage, 'text' | 'files' | 'attachments' | 'unsupported'>): string {
  if (m.files?.length || m.attachments?.length || m.unsupported) return '👀';
  const text = m.text.toLowerCase().replace(/[’`]/g, "'");
  for (const [re, emoji] of RULES) if (re.test(text)) return emoji;
  return '👍';
}

/** The rule emoji that mean something is wrong for him or between us. On such a message a cheerful face is never right. */
const DARK: ReadonlySet<string> = new Set(['😢', '😱', '💔', '🙈', '🤨', '🤷']);
const CHEERFUL: ReadonlySet<string> = new Set(['😁', '🤣', '🎉', '🤩', '🥰', '👏', '💯', '🏆', '😎', '👍', '👌', '🔥', '⚡', '😇']);
/** He is laughing himself: then a laugh back is fine even on rough words between friends. */
const LAUGHING = /\b(haha+|hehe+|lol+|lmao|rofl|jk|just kidding|mazak)\b|[😂🤣😜😝😆]/u;

/** The instant pick when it comes from a rule about something being wrong; undefined for every other message. */
function darkPick(text: string): string | undefined {
  const t = text.toLowerCase().replace(/[’`]/g, "'");
  for (const [re, emoji] of RULES) {
    // Only the first matching rule counts, as in reactionFor. The hug counts when it is the unwell rule, not the greeting.
    if (re.test(t)) return DARK.has(emoji) || re === LOW ? emoji : undefined;
  }
  return undefined;
}

/**
 * M2-10, the tone guard. The model picks the emoji that lands with its answer, but a grin on
 * "hey asshole" or a party on bad news is worse than no emoji (seen on 13 Dec 2026: "hey" and
 * "hey asshole" both got 😁). When his words are an insult, a complaint, bad news or low
 * spirits and the model's pick is a cheerful one, the rule's own emoji is used instead.
 * Any other pick of the model stands: it reads tone better than the rules do.
 */
export function toneFit(text: string, picked: string): string {
  if (!CHEERFUL.has(picked) || LAUGHING.test(text.toLowerCase())) return picked;
  return darkPick(text) ?? picked;
}

/** Telegram shows "typing" for about 5 seconds, so it is sent again a little sooner than that. */
export const TYPING_EVERY_MS = 4000;

/**
 * Chat-feel switches (13 Dec 2026). All off when left out; the REACT line (M2-2, M2-8) has no switch;
 * `src/main.ts` turns them on. Each milestone adds only its own fields.
 */
export interface Feel {
  /** M2-1: plain typed messages that arrive within this many ms of each other are read as one turn. 0 or absent = off. */
  burstMs?: number;
  /** M2-3: a "Searching the web..." line goes out when a lookup starts and is edited into the answer. */
  searching?: boolean;
  /** M2-4: /stop names the request it halted. */
  stopSays?: boolean;
  /** M2-9: an answer to a message that had to wait behind another one quotes that message, so stacked answers can be told apart. */
  replyTo?: boolean;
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
  /** M5: follow-ups, daily check-in, open loops, quiet saves. */
  friend?: boolean;
  /** A chat reply written from his own words goes out as several short messages, one per line (`src/bubbles.ts`). */
  bubbles?: boolean;
  /** The pause after each bubble but the last, in ms. */
  bubbleMs?: number;
}

/** What the live bot runs with. */
export const FEEL_ON: Feel = { burstMs: 2000, searching: true, stopSays: true, replyTo: true, sources: true, reminderButtons: true, choices: true, friend: true, bubbles: true, bubbleMs: 700 };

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
  if (TELEGRAM_REACTIONS.has(bare)) return bare;
  // The chat the model reads has joiners removed, so a joined emoji may come back in two parts.
  for (const r of TELEGRAM_REACTIONS) if (r.includes('\u200D') && r.replace(/\u200D/g, '') === bare) return r;
  return undefined;
}

/**
 * M2-8: the emoji a reply asks for beside its words, or undefined. No fallback here: when the
 * line is bad the reaction put on arrival simply stays.
 */
export function reactPick(reply: string): string | undefined {
  for (const d of findDirectives(reply, ['REACT'])) {
    const e = allowedEmoji(d.json);
    if (e) return e;
  }
  return undefined;
}

/** The reply with its REACT lines taken out: whole ones, and a broken one to the end of its line. */
export function withoutReact(reply: string): string {
  return cut(reply, findDirectives(reply, ['REACT'])).replace(/\[\[REACT\b[^\n]*/g, '');
}

/**
 * The reaction a reply asks for as its WHOLE answer, or undefined. Only a reply that holds
 * nothing but REACT lines counts: beside a lookup line the app could not use, or a broken
 * reminder line, the owner must still be told in words. The first allowed emoji wins; when
 * no line holds one (bad emoji, broken JSON, cut off), REACT_FALLBACK.
 */
export function reactAsk(reply: string): string | undefined {
  if (!/\[\[REACT\b/.test(reply) || withoutReact(reply).trim() !== '') return undefined;
  for (const d of findDirectives(reply, ['REACT'])) {
    const e = allowedEmoji(d.json);
    if (e) return e;
  }
  return REACT_FALLBACK;
}

/** A reply that copies the app's own "Reacted: X" line instead of writing a REACT line: the emoji it meant, if allowed. */
export function reactEcho(text: string): string | undefined {
  const m = /^\s*Reacted:\s*(\S+)\s*$/u.exec(text);
  return m ? allowedEmoji(JSON.stringify({ emoji: m[1] })) : undefined;
}
