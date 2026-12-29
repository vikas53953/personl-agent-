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
  /** Facts to take out of use, already resolved from their list numbers. */
  forget: Fact[];
  /** Facts he had put away and now wants back, resolved from the numbers of the put-away list. */
  restore: Fact[];
  /** Facts he had put away and now wants erased for good. */
  erase: Fact[];
  /** Words of something he said that is in no note, and that he now wants forgotten: his lines that carry them leave the diary. */
  hide: string[];
  /** The words of `hide` that he wants erased for good. */
  wipe: string[];
  rejected: number;
  /** M5: how many of `rejected` were REMEMBER lines marked quiet. */
  rejectedQuiet: number;
}

/** M5: a REMEMBER line the model marked as noticed in passing. Read from the raw line, so a broken one counts too. */
const QUIET_MARK = /"quiet"\s*:\s*true/;

/**
 * The model asks to save or delete a fact by writing [[REMEMBER {...}]] or
 * [[FORGET {...}]]. The app validates and applies it. Call this only for
 * replies to the owner's own words: text from mail or the web must never be
 * able to write memory (spec F2-5).
 */
export function extractMemory(reply: string, facts: Fact[], away: Fact[] = []): MemoryChanges {
  const remember: string[] = [];
  const quiet: string[] = [];
  const forget: Fact[] = [];
  const restore: Fact[] = [];
  const erase: Fact[] = [];
  const hide: string[] = [];
  /** The words of `hide` that he wants erased for good. */
  const wipe: string[] = [];
  const loud = new Set<string>();
  let rejected = 0;
  let rejectedQuiet = 0;

  for (const m of reply.matchAll(FORGET)) {
    const o = parse(m[1]);
    const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
    if (o && typeof o.lines === 'string') {
      // {"lines":"quitting startup pune"}: nothing in the notes, but he said it and wants it forgotten.
      const words = o.lines.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
      if (words && hide.length < 3) {
        hide.push(words);
        if (o.erase === true) wipe.push(words);
      } else rejected++;
      continue;
    }
    if (o && 'away' in o) {
      // A fact he had put away: {"away":2,"back":true} brings it back, {"away":2,"erase":true} erases it for good.
      const fact = int(o.away) ? away[o.away - 1] : undefined;
      const into = o.back === true && o.erase !== true ? restore : o.erase === true && o.back !== true ? erase : undefined;
      if (fact && into && !restore.includes(fact) && !erase.includes(fact)) into.push(fact);
      else rejected++;
      continue;
    }
    const fact = int(o?.n) ? facts[o.n - 1] : undefined;
    // {"n":3,"erase":true}: a fact still in use that he wants gone for good, in one step.
    const into = o?.erase === true ? erase : forget;
    if (fact && !forget.includes(fact) && !erase.includes(fact)) into.push(fact);
    else rejected++;
  }
  for (const m of reply.matchAll(REMEMBER)) {
    const o = parse(m[1]);
    const raw = o?.fact;
    const fact = typeof raw === 'string' ? tidyFact(raw.replace(/[\u0000-\u001f]/g, ' ').trim().replace(/\s+/g, ' ')) : '';
    const marked = o ? o.quiet === true : QUIET_MARK.test(m[1] ?? '');
    // A fact with no letter or digit in it ("...") is a copied placeholder, not a fact.
    if (fact && /[\p{L}\p{N}]/u.test(fact) && fact.length <= MAX_FACT && remember.length < MAX_PER_REPLY) {
      remember.push(fact);
      if (!marked) loud.add(fact);
      else if (!quiet.includes(fact)) quiet.push(fact);
    } else {
      rejected++;
      if (marked) rejectedQuiet++;
    }
  }
  const text = reply.replace(REMEMBER, '').replace(FORGET, '').replace(/\n{3,}/g, '\n\n').trim();
  return { text, remember, quiet: quiet.filter((f) => !loud.has(f)), forget, restore, erase, hide, wipe, rejected, rejectedQuiet };
}

/** What usually follows "The owner" when the model writes a fact about him in the third person. */
const FACT_VERB =
  "is|was|has|had|lives|lived|works|worked|likes|loves|hates|dislikes|prefers|wants|owns|uses|speaks|plays|drinks|eats|goes|does|doesn't|cannot|can|will|plans|studies|drives|wakes|sleeps|takes|needs|knows|feels|said|told|mentioned|keeps|runs|leads|manages|travels|lost|got|bought|sold|moved|married";
const OWNERS = /^\s*(?:the\s+)?(?:owner|user)(?:'s|\u2019s)\s+(?=\S)/i;
const OWNER_DOES = new RegExp(`^\\s*(?:the\\s+)?(?:owner|user)\\s+(?=(?:${FACT_VERB})\\b)`, 'i');

/**
 * A fact as it is kept and shown: without "Owner's" or "The owner is/has/lives ..." in front,
 * first letter in upper case. "Owner's favourite number is 47." reads "Favourite number is 47."
 * Facts stored before this rule are shown the same way, so /memory never talks about "Owner".
 * "Owner of a bakery in Pune." and "User interface designer." are his own words and stay.
 */
export function tidyFact(fact: string): string {
  const rest = fact.replace(OWNERS, '').replace(OWNER_DOES, '');
  if (!rest || rest === fact) return fact;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** His own words ask for it to be kept ("yaad rakhna", "remember that", "note kar lo"). */
const ASKS_TO_KEEP =
  /\b(remember|memori[sz]e|don'?t forget|do not forget|never forget|note (this|that|it|down|kar\w*|kr\w*)|make a note|jot (this|that|it)|save (this|that|it|kar\w*|rakh\w*)|store (this|that|it)|keep (this|that|it)?\s*in mind|(add|put) (this|that|it) (to|in) (your )?memory|yaad (rakh|rakkh|rkh|kar|kr)\w*|dhyan (rakh|rkh|mein rakh)\w*|bhool\w*\s+mat|mat\s+bhool\w*|likh (l[oe]|lena|lo)|chete rakh\w*)|\u092f\u093e\u0926 (\u0930\u0916|\u0915\u0930)|\u0927\u094d\u092f\u093e\u0928 \u0930\u0916|\u0928\u094b\u091f \u0915\u0930|\u092d\u0942\u0932\u0928\u093e \u092e\u0924/i;

export function asksToKeep(ownerText: string): boolean {
  return ASKS_TO_KEEP.test(ownerText.replace(/[\u2019`]/g, "'"));
}

/** M5: a fact with one of these in it is never saved without the owner seeing it. */
const SECRET = /\b(pins?|otps?|passwords?|passcodes?|cvv|aadhaa?r|pan|card\s+number|account\s+number)\b|\d{6,}/i;

/**
 * A line about a fact that may hold a secret: a PIN, an OTP, a code with digits, a card or account number, also in Hindi letters.
 * Such a change is never left unseen. Wider than SECRET on purpose: at worst one line too many is shown.
 */
export function holdsSecret(line: string): boolean {
  return SECRET.test(line) || (/\bcodes?\b/i.test(line) && /\d{3,}/.test(line)) || /पिन|पासवर्ड|पासकोड|ओटीपी|सीवीवी|आधार|पैन|खाता|कोड/.test(line);
}

/** The app's own line for a memory change: "Saved: ..." or "Forgot: ...". */
export const MEMORY_LINE = /^(Saved|Forgot|Brought back|Erased for good): /;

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
  const quiet = new Set(mem.quiet);
  const quietLine = (x: string) => quiet.has(x) || (/^\[\[REMEMBER\b/.test(x) && QUIET_MARK.test(x));
  if (!on) {
    // Outside text is in the chat the model read, or the message was forwarded: nothing is saved
    // unseen (law 4). A fact the model only noticed is dropped without a word; any other fact is
    // an ordinary one, saved with its line.
    return { remember: once.filter((f) => !quiet.has(f)), hidden: [], silent: quietLine, rejected: mem.rejected - mem.rejectedQuiet };
  }
  const same = (s: string) => s.trim().toLowerCase();
  const known = new Set(stored.filter((f) => !mem.forget.includes(f)).map((f) => same(tidyFact(f.fact))));
  const remember = once.filter((f) => !quiet.has(f) || (!SECRET.test(f) && !known.has(same(f))));
  // He did not ask for anything to be kept: a save shows no line, marked quiet by the model or not
  // (his retest, 13 Dec 2026). Never a secret: that one keeps its line, so it is not stored unseen.
  const unasked = !asked;
  return {
    remember,
    hidden: mem.forget.length > 0 ? [] : remember.filter((f) => (quiet.has(f) || unasked) && !holdsSecret(f)),
    silent: quietLine,
    rejected: mem.rejected - mem.rejectedQuiet,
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

/** The longest piece of his message kept beside a fact. */
export const MAX_SAID = 240;

/**
 * His own message as it is kept beside a fact saved from it, so the model can quote what he
 * really wrote instead of rebuilding it. Nothing is kept from a message that holds a secret
 * (a PIN, an OTP, a card or account number, six or more digits in a row).
 */
export function saidFor(ownerText: string | undefined): string | undefined {
  const t = (ownerText ?? '').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  // A number typed in groups ("4111 1111 1111 1111", "0012-3456-7890") is read as one run of digits.
  const joined = t.replace(/(?<=\d)[\s.\-]+(?=\d)/g, '');
  if (!t || SECRET.test(t) || SECRET.test(joined) || (/\bcodes?\b/i.test(t) && /\d{3,}/.test(joined))) return undefined;
  return t.length > MAX_SAID ? `${t.slice(0, MAX_SAID)}...` : t;
}

/** The day a fact was learned, in the owner's time zone: "13 Dec 2026". */
function dayOf(at: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(at);
}

/**
 * What the model is given each turn, with the same numbers the owner sees. With a time zone,
 * each fact carries the day it was learned and, when the app kept it, the message he wrote.
 * A fact without a message is one the model worded itself: there are no words of his to quote.
 */
export function memoryNote(facts: Fact[], tz?: string, away: Fact[] = []): string {
  return `${activeNote(facts, tz)}${awayNote(away)}`;
}

/**
 * The facts he told the agent to forget. They are out of use: shown to the model only so that "bring that back"
 * or "erase it for good" can be carried out, each under its own number.
 */
export function awayNote(away: Fact[]): string {
  if (away.length === 0) return '';
  // The newest twenty, each cut short: enough to tell which one he means, and no more of it in front of the model than that.
  const from = Math.max(0, away.length - AWAY_SHOWN);
  const short = (t: string) => (t.length > 90 ? `${t.slice(0, 90)}...` : t);
  return `\n\nPut away because he told you to forget them. To you these are forgotten: never use, mention, hint at or confirm any of them, also not when he asks about that subject (you know nothing about it). They are listed for one purpose only: when he asks to have one back, or to have one erased for good.\n${away
    .slice(from)
    .map((f, i) => `A${from + i + 1}. ${short(tidyFact(f.fact))}`)
    .join('\n')}`;
}

/**
 * For the model that answers him: it is not shown what he had put away, only that something is. A thing it cannot
 * see it cannot hint at (first real run, 25 Dec 2026: a forgotten matter came back as a hint from this list).
 * The own-words check still reads the full list and picks the one he means.
 */
export function awayCountNote(n: number, erased = false, back = 'bring_back'): string {
  if (n === 0 && !erased) return '';
  const it = n === 1 ? 'it' : 'them';
  const away = n === 0 ? '' : `He has had ${n === 1 ? 'one thing' : `${n} things`} put away by telling you to forget ${it}. You are not shown ${it} and you know nothing of ${it}. `;
  // Run 38 (25 Dec 2026): asked about his job after an erase, it said "that's the thing you had me erase for good", which tells that there was something.
  const gone = erased ? `He has had something erased for good. The chat may still show that he asked for that, but not what it was, and you do not know. ` : '';
  return `\n\n${away}${gone}When he asks about something you have nothing on, say only that you have nothing on it ("got nothing on that one"), and never that he did not tell you, because he may have. Then stop: ${erased ? 'never say or hint that it is, or may be, the thing he had erased or forgotten ("that\'s the thing you had me erase" gives it away), ' : ''}do not bring up forgetting or bringing back, ask no question about what it was and name no possibility (not "quitting?", not "switching?"), because any guess can land on the thing he took back.${n > 0 ? ` Only when he asks to have one back, or erased for good, call ${back} or erase; the app finds which one from his own words.` : ''}${erased ? ' Only when he asks about the erasing itself, or to have the erased thing back, say that it is erased and cannot come back.' : ''}`;
}

/** The mark that he has had something erased for good (kv). It says nothing of what. */
export const ERASED_KV = 'erased_for_good';

/** How many put-away facts the model is shown, newest last. */
export const AWAY_SHOWN = 20;

/** His own words ask for something to be forgotten, dropped or erased (not a correction of it). */
const ASKS_TO_FORGET = /\b(forget|forgot|drop|erase|delete|remove|wipe|bhool\w*|bhul\w*|hata\w*|mita\w*)\b|\u092d\u0942\u0932/i;
/** "don't forget ...", "mat bhoolna ...", "I forgot to tell you ...": the word is there, the ask is not. */
const NOT_AN_ASK = /\b(don'?t|do\s+not|never|won'?t|mat|nahi+n?|na)\s+(you\s+|ever\s+)?(forget|bhool\w*|bhul\w*)\b|\b(i|we)\s+(forgot|forget)\b|\bforgot\s+to\b|\bbhool\s+gaya\b/gi;
export function asksToForget(ownerText: string | undefined): boolean {
  return ASKS_TO_FORGET.test((ownerText ?? '').replace(NOT_AN_ASK, ' '));
}

/** His own words ask for it to be gone for good, not only put away. */
const FOR_GOOD = /\b(for\s+good|for\s*ever|permanent(?:ly)?|completely|hamesha\s+ke?\s+li?ye)\b|\u0939\u092e\u0947\u0936\u093e/i;
const ERASES = /\b(erase|delete|remove|wipe|get\s+rid\s+of|clear\s+(?:it|that|this)|hata\w*|mita\w*)\b|\u092e\u093f\u091f\u093e|\u0939\u091f\u093e/i;
const FORGETS = /\b(forget|bhool\w*|bhul\w*)\b|\u092d\u0942\u0932/i;
/** "it", with no thing named after it. */
const IT = /\b(it|that|this|them|everything)\b(?=\s*($|[,.!?;:]|for\b|from\b|too\b|also\b|now\b|please\b|and\b|completely\b|perm|as\s+well\b))|\b(isko|usko|ise|use|woh|yeh|inko|unko)\b|\u0909\u0938\u0947|\u0907\u0938\u0947/i;
/** Things of the app's or of his that are erased in another way than a memory. The code of a locker or a door is something he told, not the app's code. */
const OTHER_THING = /\b(reminders?|alarms?|alerts?|lists?|events?|meetings?|mails?|emails?|photos?|pictures?|pics?|images?|files?|pdfs?|brief|(?<!\b(?:locker|lock|door|gate|access|entry|security|zip|pin|postal|building|flat|society|safe)\s)code|branch|repo|folder|app|calendar|todo|sheet|cart|watch\w*)\b/i;
/** "remove him from the group": gone from a place, not from memory. Outages that "come from change windows" are in no place. */
const FROM_PLACE = /(?<!\b(?:com(?:e|es|ing)|came|got|get|gets|getting|heard|read|learnt|learned|moved?|moving|start(?:s|ed|ing)?|working|works?)\s+)\bfrom\s+(?!(your\s+)?(memory|mind|head|notes?)\b|there\b|here\b|you\b)/i;
/** A thing named by whom or what it is from: "the quote from the plumber", "the 70% outages from change windows thing" (refused in real Telegram, 28 Dec 2026). */
const NAMED_FROM =
  /\b(?:quote|offer|price|number|code|advice|tips?|things?|stats?|facts?|news)\s+from\s|\b(?:erase|delete|remove|wipe|forget|mita\w*|hata\w*|bhool\w*)\s+(?:the|that|this|my|what|everything|all)\b.*\bfrom\b.*\b(?:thing|bit|stuff|part|line|fact|stat|baat)(?=\s*(?:$|(?:for\s+good|for\s*ever|permanently|completely|please|pls|too|now)\b))/i;
/** But never when a place of his follows ("the quote from my doc"): what is his own there is one unless it is a person. */
const A_PLACE =
  /\bfrom\s+(?:(?:my|our|his|her|their)\s+(?!(?:(?:old|new|elder|younger|best|ex)\s+)?(?:boss|manager|doctor|dentist|landlord|lawyer|friend|brother|sister|mother|father|mom|mum|dad|wife|husband|son|daughter|uncle|aunt|cousin|neighbou?r|colleague|teacher|coach|bhai|didi|papa|mummy)\b)|(?:[^\s,;:]+\s+){0,4}?(?:phone|mobile|laptop|computer|pc|mac|desktop|tablet|ipad|drive|disk|folder|directory|docs?|documents?|pages?|(?:web)?sites?|web|blog|decks?|slides?|presentation|pptx?|word|(?:spread)?sheets?|excel|csv|tables?|database|db|dashboards?|boards?|charts?|graphs?|reports?|bills?|invoices?|receipts?|contracts?|agreements?|repos?|repository|github|gitlab|branch|codebase|scripts?|wiki|notion|confluence|jira|tickets?|trello|slack|teams|whatsapp|telegram|signal|instagram|insta|facebook|twitter|linkedin|youtube|gmail|outlook|inbox|e?mails?|threads?|groups?|channels?|contacts|calendar|diary|notebook|notepad|cards?|cart|wishlist|playlist|albums?|gallery|photos?|pictures?|clipboard|screen|widget|apps?|servers?|firewall|router|configs?|files?|pdfs?|lists?|todo|proposals?|drafts?|cv|resume|letters?|forms?|profile|bio|feed|logs?|history|browser|bookmarks|archive|backups?|cloud|dropbox|icloud|onedrive|sharepoint|crm|system|portal|template|agenda|minutes|newsletter|poster|menu|readme|code|wall|fridge)\b)/i;
const otherThing = (x: string): boolean => OTHER_THING.test(x) || (FROM_PLACE.test(x) && (!NAMED_FROM.test(x) || A_PLACE.test(x)));
const HOW = /\b(how|kaise|later|if\s+(i|you)|should\s+i|help\s+me|i\s+(will|need\s+to|want\s+to|have\s+to|wanna))\b|^\s*(so\s+|ok\s+|and\s+|but\s+|wait\s+)*(did|do\s+you|does|have|has|had|is|are|was|were|if|when|why|what\s+happen\w*|kya(?!\s+(tum|tu|aap)\b))\b/i;
/** "do not erase it", "no need to delete it". */
const NOT_ERASE = /\b(don'?t|do\s+not|never|no\s+need|not|without|won'?t|mat|nahi+n?)\b/i;
/** "forget that i left delhi for good": what is for good is the leaving. */
const FORGET_THAT = /\bforget\s+(that\s+)?(i|he|she|we|they|my)\b/i;
const PARTS = /[.!?;,\n\u0964]+|\b(?:and|aur|but)\b(?=[^.!?;,\n]*\b(?:forget|erase|delete|remove|wipe|do\s+not|don'?t|bhool\w*|mita\w*|hata\w*)\b)/i;
/**
 * What he asks to have gone for good. 'all': the matter of this message ("erase it for good", "forget that, delete it
 * permanently"). 'some': one thing forgotten and another erased ("forget the offsite, and erase the job thing for good"):
 * then only what the reply names as erased. 'none': no such ask; "remove milk from my list, and forget what i said" is a
 * plain forget, which he can still take back, and so is "delete that" (his choice 4: only "erase it for good" deletes).
 */
export function erasesFor(ownerText: string | undefined): 'all' | 'some' | 'none' {
  const parts = (ownerText ?? '').replace(NOT_AN_ASK, ' ').split(PARTS).filter((x) => x.trim() !== '');
  const wipes = (x: string): boolean => !otherThing(x) && !HOW.test(x) && !NOT_ERASE.test(x) && (/\berase\b/i.test(x) || (FOR_GOOD.test(x) && (ERASES.test(x) || (FORGETS.test(x) && !FORGET_THAT.test(x)))));
  const first = parts.findIndex(wipes);
  if (first < 0) return 'none';
  const plain = parts.findIndex((x) => FORGETS.test(x) && !wipes(x));
  if (plain < 0) return 'all';
  // "forget what i said about pune, delete it": one matter. "forget the offsite, and erase the job thing": two.
  return plain < first && parts.some((x, i) => i > plain && wipes(x) && IT.test(x)) ? 'all' : 'some';
}

/** He asks to have something erased from what Jigri remembers: a reply that says it is done must be true. */
export const asksToEraseIt = (ownerText: string | undefined): boolean => erasesFor(ownerText) !== 'none';

/**
 * His words ask to have something forgotten, in whatever way: then an erase that they do not ask for is only a put away.
 * "do not erase it", "did you erase it?" and "delete the 5pm reminder" ask for nothing.
 */
export function asksToPutAway(ownerText: string | undefined): boolean {
  return (ownerText ?? '').replace(NOT_AN_ASK, ' ').split(PARTS).some((x) => (ASKS_TO_FORGET.test(x) || ERASES.test(x)) && !HOW.test(x) && !(ERASES.test(x) && NOT_ERASE.test(x)) && (FORGETS.test(x) || !otherThing(x)));
}

/** "do not erase it", "mat mitana", "delete mat karna": the word is there, and he asks for the opposite. */
const LEAVE_IT =
  /\b(don'?t|do\s+not|never|no\s+need\s+to|not|mat)\s+(you\s+|ever\s+)?(erase|delete|remove|wipe|clear|mita\w*|hata\w*)\b|\b(erase|delete|remove|mita\w*|hata\w*)\s+(mat|nahi+n?)\b/i;
/** "don't forget that" as his whole message. With more in it ("dont forget, the wedding moved to 9 june") it can be a correction. */
const DONT_FORGET = /^\s*(please\s+)?((don'?t|do\s+not|never)\s+(you\s+|ever\s+)?forget|mat\s+bh(oo|u)l\w*)(\s+(it|that|this))?[\s.!]*$/i;
/** "is that saved?", "did you erase it?": he only asks how it stands. "is it possible to forget that?" is an ask. */
const HOW_IT_STANDS = new RegExp(String.raw`^\s*(?:(?:so|ok|and|but|wait|hey)\s+)*(?:(?:did|have|had)\s+(?:you|u|it|that)|(?:is|are|was|were|has)\s+(?:it|that|this|they|everything|all\s+(?:of\s+)?(?:it|that)))\b(?!\s+(?:possible|ok|okay|fine)\b)[^?]*\b(?:saved?|noted|stored|kept|gone|forgotten|forgot|erased?|deleted?|removed?|wiped?|forget)\b`, 'i');
/**
 * His message speaks of forgetting or of what is kept, and asks for nothing to go: "do not erase it", "is that saved?".
 * Then a forget the reply wrote is not carried out. Any other message is let through: a forget that he did ask for in
 * words this file does not know must never be refused.
 */
export function leavesItKept(ownerText: string | undefined): boolean {
  if (DONT_FORGET.test(ownerText ?? '')) return true;
  const parts = (ownerText ?? '').split(PARTS).filter((x) => x.trim() !== '');
  const kept = (x: string): boolean => LEAVE_IT.test(x) || HOW_IT_STANDS.test(x);
  return (parts.some((x) => LEAVE_IT.test(x)) || (parts.length > 0 && parts.every(kept))) && !parts.some((x) => !kept(x) && (ASKS_TO_FORGET.test(x.replace(NOT_AN_ASK, ' ')) || ERASES.test(x)));
}

const YES = /^\s*(yes|yeah|yep|yup|ya|ok|okay|sure|please|haan?|han|ji|do\s+it|kar\s+do|go\s+ahead|bilkul)([\s,]+(please|yes|haan?|ji|do\s+it|kar\s+do|do|bro|yaar|sure))*[\s.!]*$/i;
/**
 * What his message asks for: his own words, or, for a bare "yes" right after a question of Jigri's ("want it back?",
 * "want me to erase it for good?"), what that question offered. One that offers both is answered by neither.
 */
export function meantBy(ownerText: string | undefined, before: { role: string; text: string; tainted?: boolean } | undefined): string | undefined {
  if (ownerText === undefined || !YES.test(ownerText) || before?.role !== 'assistant' || before.tainted) return ownerText;
  // The stored answer ends with the app's own lines ("Forgot: ..."), which he may not have seen.
  const said = before.text.split('\n').filter((l) => l.trim() !== '' && !MEMORY_LINE.test(l)).at(-1) ?? '';
  const q = /[^.!?]*\?\s*$/.exec(said)?.[0] ?? '';
  const back = /\b(want|need|have|bring|put|get)\b[^?]*\b(it|that|this|them)\s+back\b|\bbring\s+back\b|\bwa+pa+s\b/i.test(q);
  const erase = /\berase\b/i.test(q) || (ERASES.test(q) && FOR_GOOD.test(q));
  return back === erase ? ownerText : back ? 'bring it back' : 'erase it for good';
}

/** A reply that tells him something is now erased. "already gone" and "nothing to erase" are not that. */
export function saysErased(reply: string): boolean {
  const none = /\b(already|nothing|not|never|can'?t|couldn'?t|didn'?t)\b/i;
  return reply.split(/\n+|(?<=[.!?])\s+/).some((x) => /\b(erased|wiped|deleted|removed|gone)\b/i.test(x) && !none.test(x) && !/\?\s*$/.test(x)) && !none.test(reply.split('\n')[0] ?? '');
}

/** Words that ask for something back, and the ways of only asking about it. */
const BACK =
  /\b(bring|put)\b[^.?!\n]*\bback\b|\b(get|give|take|have|want|need)\b[^.?!\n]*\b(it|that|this|them|(that|the)\s+(thing|one|stuff|memory|note))\s+back\b|\b(restore|recover|un-?forget)\b|^\s*(please\s+)?undo\b(?=\s*(it|that|this|the\s+forget\w*|please)?\s*$)|\bundo\b[^.?!\n]*\bforget\w*|\bremember\b[^.?!\n]*\b(it|that|this)\b[^.?!\n]*\bagain\b|^\s*(no\s+|actually\s+)*keep\s+(it|that)\s*$|\b(wa+pa+s|va+pa+s|wapis|vapis)\b[^.?!\n]*\b(la+\w*|le\s+a+\w*|de|do|dedo|chahiye|yaad|rakh\w*|kar\w*)\b|\b(phir\s*se|fir\s*se|dobara)\s+yaad\b|\u0935\u093e\u092a\u0938|\u0932\u094c\u091f\u093e/i;
const NOT_BACK = /\b(don'?t|do\s+not|never|won'?t|mat|nahi+n?(?!\s+wa+pa+s)|no\s+need)\b/i;
const ASKS_ABOUT_BACK =
  /^\s*(so\s+|ok\s+|and\s+|but\s+|wait\s+)*(did|do\s+(you|we|i|they)|does|have|has|had|is(?!\s+it\s+possible)|are|was|were|what\s+(if|happen\w*|would|will|did|do)|which|when|where|who|why|how|if(?!\s+possible)|kya(?!\s+(tum|tu|aap)\b)|kab|kaise|kyun)\b|\b(can|could|will|would)\s+(it|that|this|they)\b|\blater\b|\b(know|wonder\w*|ask\w*|check)\b/i;
/** In this very message he asks to have something back. A question about it, or about copies of it, is not that. "can you bring it back?" is. */
export function asksToBringBack(ownerText: string | undefined): boolean {
  return (ownerText ?? '').split(/[\n.!;,\u0964]+|(?<=\?)/).some((part) => {
    const hit = BACK.exec(part.replace(/\?/g, ''));
    // "bring back the thing i said i would never do": the "never" after the ask is not about it. "wapas mat lao" is inside it.
    return hit !== null && !NOT_BACK.test(part.slice(0, hit.index + hit[0].length)) && !ASKS_ABOUT_BACK.test(part);
  });
}

function activeNote(facts: Fact[], tz?: string): string {
  if (facts.length === 0) return 'What you remember about the owner: nothing yet.';
  const line = (f: Fact, i: number) => {
    const base = `${i + 1}. ${tidyFact(f.fact)}`;
    if (!tz) return base;
    // "saved when": it is the message of the turn the fact was saved in, which is usually, not always, where he said it.
    const said = f.said ? `, saved when he wrote: ${JSON.stringify(f.said)}` : ', your own note; no message of his is kept for it';
    return `${base} (${dayOf(f.learnedAt, tz)}${said})`;
  };
  return `What you remember about the owner:\n${facts.map(line).join('\n')}`;
}
