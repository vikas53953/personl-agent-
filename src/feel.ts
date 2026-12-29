import { TELEGRAM_REACTIONS } from './channels/telegram.js';
import { cut, findDirectives } from './agent/directives.js';

/**
 * What goes on his message at once when there is nothing for a model to read or nobody to ask:
 * a photo, file or voice note, or no picker at all (the API brain). It only says "seen".
 * It is NOT put when the picker fails or is too slow: then the message gets no instant emoji,
 * because a stand-in that lands seconds late on every message is one emoji on everything.
 * There are no word rules any more: the owner's decision of 13 Dec 2026 is that the model
 * decides every reaction from the context (src/agent/reactor.ts for the instant one, the
 * REACT line of the answer for the final one).
 */
export const SEEN = '👀';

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
  /**
   * 14 Dec 2026: one emoji per typed message, the one the answer itself asks for. No instant pick
   * by a second model, so the emoji never flips after the reply lands. A photo, file, voice note or
   * forwarded message still gets "seen" at once.
   */
  oneReaction?: boolean;
  /** 14 Dec 2026: no fixed "Still working on it." line during a long wait; "typing" stays on show instead. */
  quietWait?: boolean;
  /** 14 Dec 2026: a web answer goes out as short bubbles too, with its Sources block as the last one. */
  webBubbles?: boolean;
  /**
   * M11 (17 Dec 2026, the owner's choice on the side-by-side with Poke): text like Poke.
   * At most 3 bubbles; a reminder set is told in the reply's own few words and the app's
   * "Reminder set: ..." line and its Undo button are not shown (the chat the model reads keeps the line);
   * an answer quotes his message only when he has written again since.
   */
  poke?: boolean;
  /** M11: "seen" eyes go on his typed message at once; the answer's own emoji takes their place, or they are taken off when the answer is there. */
  eyes?: boolean;
  /** M11: no status line for a job younger than this many ms (typing and the eyes show it is alive). Absent: the app's own short hold. */
  statusHoldMs?: number;
  /** M11: an answer longer than a line or two is shown while it is written, where the chat app can (Telegram's message draft). */
  liveWriting?: boolean;
  /**
   * 18 Dec 2026 (page v10, G5 and G6): the brain's reaction is the first line of its reply, one emoji alone. The app taps it on his
   * message the moment that line is written, about as fast as the first word, and it costs no tool call and no second model turn.
   */
  lead?: boolean;
  /**
   * M12 (26 Dec 2026): who tells him about a reminder that was set, moved or cancelled, with `poke`. 'app': one ready line of the
   * app's (src/reminder-says.ts), sent when the change is stored. 'brain': the brain's words alone, never read or added to.
   * Absent: as before, the brain's words and a line of the app's where they seem to leave the time out.
   */
  reminderVoice?: ReminderVoice;
  /** M12: a bare "show my reminders" gets the list from the app, with no model call, also with the brain that has tools. */
  plainList?: boolean;
}

export type ReminderVoice = 'app' | 'brain';
/** AGENT_REMINDER_VOICE. Anything else: as before M12. */
export const reminderVoice = (raw: string | undefined): ReminderVoice | undefined => (raw?.trim() === 'app' || raw?.trim() === 'brain' ? (raw.trim() as ReminderVoice) : undefined);

/** AGENT_PLAIN_LIST: on by itself since 29 Dec 2026 (right in every real ask, about 2 s); 0 gives the list back to the brain. */
export const plainList = (raw: string | undefined): boolean => raw?.trim() !== '0';

/** What the live bot runs with. */
export const FEEL_ON: Feel = { burstMs: 2000, searching: true, stopSays: true, replyTo: true, sources: true, reminderButtons: true, choices: true, friend: true, bubbles: true, bubbleMs: 700, oneReaction: true, quietWait: true, webBubbles: true };

/** What the live bot runs with from M11 on: FEEL_ON, texting like Poke, with a longer pause between two bubbles. */
export const POKE_ON: Feel = { ...FEEL_ON, poke: true, bubbleMs: 1500, eyes: true, statusHoldMs: 20_000, liveWriting: true };

/**
 * What the live bot runs with from 18 Dec 2026 (the owner's approved page v10): no "seen" eyes on every message (G6);
 * "typing" is the sign of life (G4); the one reaction is the brain's own, read from the context, tapped as it starts to write.
 */
export const ALIVE_ON: Feel = { ...POKE_ON, eyes: false, lead: true };

/**
 * `lead`: the reaction a reply opens with. Its first line, when that line is one allowed emoji and nothing else.
 * While the reply is still being written (`whole` false) the line counts only once it has ended.
 * Seen on Opus (21 Dec): one line of its own planning ("Reaction X or Y? Maybe Y.") written before the emoji line.
 * The reply starts at the emoji line, so an emoji alone on the SECOND line is the reaction too, and the one line
 * before it is not part of the answer when words follow the emoji: it comes back as `dropped` and is never sent.
 */
export function leadReaction(text: string, whole: boolean): { emoji: string; rest: string; dropped?: string } | undefined {
  const t = text.replace(/^\s+/, '');
  const one = loneEmoji(t, whole);
  if (one) return one;
  const nl = t.indexOf('\n');
  if (nl < 0) return undefined;
  const two = loneEmoji(t.slice(nl + 1).replace(/^\s+/, ''), whole);
  // Only with words after it: "ok" and then an emoji is an answer of two lines, not planning and a reaction.
  return two && two.rest.trim() !== '' ? { ...two, dropped: t.slice(0, nl).trim() } : undefined;
}

/**
 * `lead`: the reply ends with its reaction line, after other words, where it cannot be told apart from the words around it
 * ("Conversation ender. React only." and then the emoji, seen on Opus 25 Dec; an honest "ok" and then the emoji looks the same).
 * No guess is made about the words: the app asks for the reply once more (src/app.ts). `rest`: the reply without that line, for
 * when it cannot ask again: the emoji is then tapped and not sent as a message, and no word is lost. Only the last line counts:
 * a dash or an emoji further up can be part of what he asked for (a mail's signature line, a poem).
 */
export function strayLead(text: string): { emoji: string; rest: string } | undefined {
  if (leadReaction(text, true)) return undefined;
  const t = text.trim();
  const nl = t.lastIndexOf('\n');
  const last = nl < 0 ? undefined : loneEmoji(t.slice(nl + 1), true);
  return last ? { emoji: last.emoji, rest: t.slice(0, nl).trimEnd() } : undefined;
}

/** The words of a reply, without its reaction line, wherever that stands. */
export function wordsOf(text: string): string {
  const lead = leadReaction(text, true) ?? strayLead(text);
  return (lead ? lead.rest : text).trim();
}

/**
 * True when his message asks for something in words, English or Hinglish: a question, a sum, a "tell me". Used in one place only:
 * a reply was asked for once more and the second try holds no words. Then the first try's words go to him, so an answer is never lost.
 */
export function asksForWords(text: string): boolean {
  return (
    /[?？]|\d\s*(?:[-+*x×÷/%]|times|plus|minus|into|divided by)\s*\d/i.test(text) ||
    /(?:^|[\n.,!]\s*|\b(?:and|so|but|ok|okay|hey|yaar|bhai|jigri|please|pls)\s+)(?:what|when|where|who|whom|whose|which|why|how|is|are|was|were|do|does|did|can|could|will|would|should|have|has|tell|give|show|explain|name|list|write|draft|say|suggest|find|check|look|remind|translate|summari[sz]e|compare)\b/i.test(text) ||
    /\b(?:kya|kyu|kyun|kyon|kab|kahan|kaha|kaun|kon|kitna|kitne|kitni|kaise|kaisa|kaisi|konsa|kaunsa|batao|bata|batana|bolo|likho|dikhao|samjhao)\b|[क-ह].*(?:क्या|क्यों|कब|कहाँ|कौन|कितन|कैस|बता)|^(?:क्या|क्यों|कब|कहाँ|कौन|कितन|कैस|बता)/i.test(text)
  );
}

/** One emoji (or a few) alone on a line that the chat app does not take as a reaction, such as 🤞. */
const PICTURE_LINE = /^(?:(?![©®™])\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3|[\u{E0020}-\u{E007F}\uFE0F\u200D\s])+$/u;
const offList = (line: string): boolean => line.trim() !== '' && PICTURE_LINE.test(line.trim()) && loneEmoji(line, true) === undefined;

/**
 * `lead`: true when the reply is to be asked for once more: its reaction line stands after other words, or it ends with
 * (or is nothing but) an emoji that cannot be tapped, which would stand in the chat as a bubble of its own (chat 133, 25 Dec).
 */
export function askAgain(text: string): boolean {
  const lines = text.trim().split('\n');
  return strayLead(text) !== undefined || (!leadReaction(text, true)?.emoji && offList(lines.at(-1)!));
}

/**
 * `lead`: an emoji line that cannot be tapped goes beside the words before it, or else after it, so it is never a bubble of its own.
 * Lists, tables, code and links stay as they are. With no words to go beside, it is left out when his message already has a
 * reaction (`tapped`), and stands as the whole answer when it has none.
 */
export function tuckEmoji(text: string, tapped = false): string {
  const out: string[] = [];
  let held = '';
  let words = -1;
  let inside = false;
  for (const line of text.split('\n')) {
    const edge = /^\s*(?:```|<\/?block>)/i.test(line);
    if (edge) inside = /^\s*```/.test(line) ? !inside : !/^\s*<\//.test(line);
    if (edge || inside) out.push(line);
    else if (offList(line)) {
      if (words >= 0) out[words] += ` ${line.trim()}`;
      else held = [held, line.trim()].filter(Boolean).join(' ');
    } else {
      const plain = line.trim() !== '' && !/^\s*https?:\/\/\S+\s*$/i.test(line);
      out.push(plain && held ? `${held} ${line}` : line);
      if (!plain) continue;
      held = '';
      words = out.length - 1;
    }
  }
  if (held && !tapped) out.push(held);
  return out.join('\n').trim();
}

/**
 * `lead`, while a reply is being written: true once it is known where the answer starts. That is when the second line
 * is there and is not an emoji line, or has grown longer than an emoji line can be. A second line that is an emoji
 * with nothing after it yet is not settled: the words that make it the reaction may still be on their way.
 */
export function leadSettled(text: string): boolean {
  const t = text.replace(/^\s+/, '');
  const nl = t.indexOf('\n');
  if (nl < 0) return false;
  const r = t.slice(nl + 1).replace(/^\s+/, '');
  const nl2 = r.indexOf('\n');
  if (nl2 < 0) return r.trim().length > 16;
  return loneEmoji(r, false) === undefined;
}

/**
 * 25 Dec 2026: the brain's own workings have a place of their own, <mynote>...</mynote>, so they need not go out as bubbles
 * (the prompt does not ask for them any more: Opus may refuse a request to write its own workings out). The text without them. From a note that was never closed on nothing can be told apart
 * from his answer, so all of it stays unsent. While the reply is still being written (`whole` false) a half-written tag waits too.
 */
export function withoutNotes(text: string, whole: boolean): string {
  if (!text.includes('<')) return text;
  let out = '';
  let depth = 0;
  let at = 0;
  for (const tag of text.matchAll(/<\s*(\/?)\s*mynote\s*>/gi)) {
    const piece = text.slice(at, tag.index);
    if (depth === 0) out = joined(out, piece);
    depth = tag[1] ? Math.max(0, depth - 1) : depth + 1;
    at = tag.index + tag[0].length;
  }
  if (depth === 0) out = at === 0 ? text : joined(out, text.slice(at));
  if (whole || depth > 0) return out;
  const tail = out.lastIndexOf('<');
  return tail >= 0 && /^<\/?m?y?n?o?t?e?$/i.test(out.slice(tail).replace(/\s+/g, '')) ? out.slice(0, tail) : out;
}

/** Two pieces with a note taken out between them: one line break or one space is left where there were two. */
function joined(a: string, b: string): string {
  if (a === '' || /\n[ \t]*$/.test(a)) return a + b.replace(/^[ \t]*(?:\r?\n)?/, '');
  return /^[ \t]*\r?\n/.test(b) ? a.replace(/[ \t]+$/, '') + b.replace(/^[ \t]+/, '') : /\s$/.test(a) ? a + b.replace(/^[ \t]+/, '') : a + b;
}

/** The reaction line that says "none": one dot or dash, alone. */
const NO_TAP = /^[.·\-–—]$/u;

function loneEmoji(t: string, whole: boolean): { emoji: string; rest: string } | undefined {
  const nl = t.indexOf('\n');
  if (nl < 0 && !whole) return undefined;
  const first = (nl < 0 ? t : t.slice(0, nl)).trim();
  if (!first || first.length > 16) return undefined;
  // 25 Dec 2026: a dot alone on the line is "no tap fits" (asked for with AGENT_LEAD_DOT=1). It is the reaction line all the same:
  // never sent, and the answer starts after it. Seen on Opus without it: the thought about whether to tap went out as a bubble.
  if (NO_TAP.test(first)) return { emoji: '', rest: nl < 0 ? '' : t.slice(nl + 1) };
  const emoji = allowedEmoji(JSON.stringify({ emoji: first }));
  return emoji ? { emoji, rest: nl < 0 ? '' : t.slice(nl + 1) } : undefined;
}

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
