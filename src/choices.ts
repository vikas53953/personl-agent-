import { randomBytes } from 'node:crypto';
import type { Button, Channel, ChannelAdapter, InboundMessage } from './types.js';
import type { Store } from './store.js';
import { DIRECTIVES, UNCLOSED, cut, findDirectives } from './agent/directives.js';
import { errText } from './errors.js';
import { ALREADY_DONE, ONE_MESSAGE } from './reminder-taps.js';
import { isBareCode, isRedirect } from './google/oauth.js';
import { isCodeReply } from './channels/whatsapp/service.js';
import { asksForReminderList } from './reminders.js';

/** Button data of a choice: `ch:{token}:{index}`. */
export const CHOICE_DATA = /^ch:/;
/** The exact form the app makes. Anything else on a `ch:` tap is dropped. */
const TAP = /^ch:([0-9a-f]{8}):([0-9])$/;

/** The store key of the sets of choices sent, the latest last. */
export const CHOICES_KEY = 'choices';
/** A set of choices stops working this long after it was sent. */
export const CHOICES_LIVE_MS = 60 * 60_000;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 4;
export const MAX_OPTION_CHARS = 24;
/** How many sent sets are remembered, so a late tap on an old one can still have its buttons taken off. */
const KEEP = 10;

/** What a used choice adds under the question: his pick on a line of its own, set apart by a blank line. */
export const chosenLine = (option: string): string => `\n\u2713 ${option}`;

/** Control characters, and the invisible marks that can turn text around or hide it. Joiners stay, for emoji. */
const INVISIBLE = /[\p{Cc}\u00AD\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\u3164\uFEFF]/gu;

/** One option, cleaned, or undefined when it is not plain short text. */
function option(v: unknown): string | undefined {
  if (typeof v !== 'string' || /[\r\n\u2028\u2029]/.test(v)) return undefined;
  if (/[\uD800-\uDFFF]/u.test(v)) return undefined; // half of a character pair: Telegram would refuse the button
  // Spaces are folded first, so a tab between two words stays a space.
  const s = v.normalize('NFC').replace(/\s+/g, ' ').replace(INVISIBLE, '').replace(/ +/g, ' ').trim();
  const n = [...s].length;
  // Something he can see and read, and nothing the app would take for a sign-in address or an approval code.
  if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(s) || isRedirect(s) || isBareCode(s) || isCodeReply(s) || asksForReminderList(s)) return undefined;
  // A tap is handled as his typed words, so an option must never read as a command or a directive.
  if (n < 1 || n > MAX_OPTION_CHARS || s.startsWith('/') || s.includes('[[') || s.includes(']]')) return undefined;
  return s;
}

/**
 * The options of the one `[[CHOICES {"options":[...]}]]` line in a reply, checked: 2 to 4
 * plain options of 1 to 24 characters, no two the same. Undefined when there is none, when
 * any check fails, when there is more than one, or when the reply holds any other directive besides a REACT line
 * (a question with buttons never goes with a line that acts).
 */
export function choicesOf(replyText: string): string[] | undefined {
  const found = findDirectives(replyText, ['CHOICES']);
  if (found.length !== 1) return undefined;
  // The REACT line every reply ends with (M2-8) only picks an emoji; it is not a line that acts.
  const rest = cut(replyText, findDirectives(replyText, ['CHOICES', 'REACT']));
  if (rest.search(DIRECTIVES) >= 0 || rest.search(UNCLOSED) >= 0) return undefined;
  let o: { options?: unknown };
  try {
    o = JSON.parse(found[0]!.json) as typeof o;
  } catch {
    return undefined;
  }
  if (!o || typeof o !== 'object' || !Array.isArray(o.options)) return undefined;
  if (o.options.length < MIN_OPTIONS || o.options.length > MAX_OPTIONS) return undefined;
  const out = o.options.map(option);
  if (out.some((x) => x === undefined)) return undefined;
  const options = out as string[];
  // Joiners are left in for emoji, but two options that differ only by one are the same to the eye.
  if (new Set(options.map((x) => x.toLowerCase().replace(/[\u200D\uFE0E\uFE0F]/g, ''))).size !== options.length) return undefined;
  return options;
}

/** S4-T3: the last button under every question, put there by the app. A tap on it is his words "Something else". */
export const SOMETHING_ELSE = 'Something else';

/** The answers as he gets them: the brain's own, then "Something else", unless the brain gave that one itself. */
export function withElse(options: string[]): string[] {
  // "something else?" and "Something else." are the same button to the eye.
  const same = (o: string) => o.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() === SOMETHING_ELSE.toLowerCase();
  return options.some(same) ? options : [...options, SOMETHING_ELSE];
}

/**
 * The brain's options, up to three short ones in one row, otherwise two per row. Then "Something else" on a row
 * of its own, with the index after the last option (see withElse: the set is kept with it at that place).
 */
export function choiceRows(token: string, options: string[], plusElse = true): Button[][] {
  const buttons = options.map((label, i) => ({ label, data: `ch:${token}:${i}` }));
  const rows: Button[][] = [];
  if (buttons.length <= 3 && options.every((o) => [...o].length <= 12)) rows.push(buttons);
  else for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  if (plusElse && withElse(options).length > options.length) rows.push([{ label: SOMETHING_ELSE, data: `ch:${token}:${options.length}` }]);
  return rows;
}

/** One set of choices as kept app-side. The tap carries only the token and an index into it. */
interface ChoiceSet {
  token: string;
  question: string;
  options: string[];
  channel: Channel;
  to: string;
  messageId?: string;
  /** When it was sent, in ms. */
  at: number;
  used?: boolean;
  /** The option he tapped. */
  chosen?: string;
  /** Ended by a newer message of his, a newer set, or /stop. */
  ended?: boolean;
}

/**
 * Answers offered as buttons under a question ([[CHOICES ...]]). A tap is handled exactly as
 * if the owner had typed the answer. Only ever made from a reply that saw his own words only
 * (the app decides that; see App.handle). Only the latest set works, once, for 60 minutes,
 * and only until he sends anything else.
 */
export class Choices {
  /** Counts his messages; each one he sends ends the buttons shown before it. */
  private typed = 0;
  /** Which count each of his messages got, so a question answered after he wrote again gets no buttons. */
  private seen = new WeakMap<InboundMessage, number>();
  /** S5-F1: told of each question that went out with buttons. Set by the app; never throws back here. */
  onAsked: ((q: { token: string; question: string; options: string[]; at: number; liveMs: number }) => void) | undefined;

  /** S4-T3: the app's own "Something else" button goes under every question. Off: the brain's answers alone, as before it (src/extras.ts). */
  plusElse = true;

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private now: () => Date,
    /** Takes the chosen text as his own typed message (App.enqueue). */
    private asOwner: (m: InboundMessage) => Promise<void>,
  ) {
    // A restart ends every set shown before it: the "he wrote again" count does not survive one.
    const sets = this.load();
    if (sets.some((s) => !s.ended && !s.used)) {
      for (const s of sets) if (!s.used) s.ended = true;
      this.save(sets);
    }
  }

  /** A message made from another of his (the text of his voice note) counts as that one. */
  alias(from: InboundMessage, to: InboundMessage): void {
    const at = this.seen.get(from);
    if (at !== undefined) this.seen.set(to, at);
  }

  /**
   * A new message of his (typed, voice, a command, /stop, or the text of a tap) came in: the
   * buttons shown so far stop working and are taken off. A tap itself and a stranger's message do not count.
   */
  drop(m: InboundMessage): void {
    this.seen.set(m, ++this.typed);
    const sets = this.load();
    const cur = sets.at(-1);
    if (!cur || !this.live(cur, sets)) return;
    cur.ended = true;
    this.save(sets);
    this.takeOff(cur);
  }

  /**
   * The options to show under this reply's question, or undefined. The caller has already
   * made sure the reply saw his own words only. A line that fails a check is only removed.
   */
  offer(replyText: string, m: InboundMessage): string[] | undefined {
    if (!/\[\[CHOICES\b/.test(replyText)) return undefined;
    const options = choicesOf(replyText);
    if (!options) {
      this.store.audit('drop', 'choices line not valid or not alone: no buttons');
      return undefined;
    }
    const at = this.seen.get(m);
    if (at !== undefined && at !== this.typed) {
      this.store.audit('drop', 'choices: he wrote again before the question went out, no buttons');
      return undefined;
    }
    return options;
  }

  /**
   * Sends the question with its options and keeps it in the chat. Telegram shows buttons;
   * a channel without buttons (WhatsApp, iMessage) gets the options as a plain last line,
   * and typing one works as any typed message. On Telegram the app's own "Something else"
   * is the last button (S4-T3). `replyTo`: the message of his the question quotes (S4-T1).
   */
  async ask(m: InboundMessage, question: string, options: string[], replyTo?: string): Promise<void> {
    const quote = replyTo ? { replyTo } : {};
    // Buttons sit under one message only, so a question too long for one goes out as plain text.
    const buttons = m.channel === 'telegram' && question.length <= ONE_MESSAGE;
    const shown = buttons || m.channel === 'telegram' ? question : `${question}\n${options.join(' / ')}`;
    // The chat keeps what he saw, without the directive.
    this.store.addMessage(m.channel, { role: 'assistant', text: shown }, this.now());
    if (!buttons) {
      await this.channel.send({ channel: m.channel, to: m.senderId, text: shown, ...quote });
      this.store.audit('send', `${m.channel} ${shown.length} chars`);
      return;
    }
    const sets = this.load();
    for (const s of sets) {
      if (this.live(s, sets)) {
        s.ended = true;
        this.takeOff(s);
      }
    }
    const token = randomBytes(4).toString('hex');
    // Kept with "Something else" in its place, so its tap is found by its index like any other.
    sets.push({ token, question, options: this.plusElse ? withElse(options) : options, channel: m.channel, to: m.senderId, at: this.now().getTime() });
    this.save(sets);
    let id: string | undefined;
    try {
      id = await this.channel.send({ channel: m.channel, to: m.senderId, text: question, buttonRows: choiceRows(token, options, this.plusElse), ...quote });
    } catch (e) {
      // The buttons must never cost him the question: it goes once more as plain text, and the set is over.
      this.store.audit('error', `choices not sent with buttons: ${errText(e)}`);
      const now = this.load();
      const failed = now.find((s) => s.token === token);
      if (failed) failed.ended = true;
      this.save(now);
      await this.channel.send({ channel: m.channel, to: m.senderId, text: question, ...quote });
      this.store.audit('send', `${m.channel} ${question.length} chars`);
      return;
    }
    this.store.audit('send', `${m.channel} ${question.length} chars, ${options.length} choices`);
    try {
      const sent = this.load().find((s) => s.token === token);
      // He may have written while it was on its way: then it is already answered and not left open.
      if (sent && !sent.ended && !sent.used) this.onAsked?.({ token, question, options, at: sent.at, liveMs: CHOICES_LIVE_MS });
    } catch {
      // a nicety: the question is out and its buttons work whatever this did
    }
    if (id === undefined) return;
    const after = this.load();
    const mine = after.find((s) => s.token === token);
    if (!mine) return;
    mine.messageId = id;
    this.save(after);
    // He wrote again while it was being sent: it is already over, so its buttons go at once.
    if (mine.ended && !mine.used) this.takeOff(mine);
  }

  /**
   * A tap on a choice button. The caller has already checked that it is the owner in his
   * private chat. `ack` answers the tap once. Only the token and the index are read from
   * the tap; the text comes from the app's own list.
   */
  async tap(m: InboundMessage, ack: (text?: string) => Promise<void>): Promise<void> {
    const p = TAP.exec(m.tap?.data ?? '');
    if (!p) {
      this.store.audit('drop', `${m.channel} choice tap with data the app never made`);
      return;
    }
    const sets = this.load();
    const set = sets.find((s) => s.token === p[1]);
    if (!set || set.channel !== m.channel || set.to !== m.senderId) {
      this.store.audit('drop', `${m.channel} choice tap on a set the app does not know`);
      return ack(ALREADY_DONE);
    }
    const chosen = set.options[Number(p[2])];
    if (chosen === undefined) {
      this.store.audit('drop', `${m.channel} choice tap with an index out of range`);
      return;
    }
    if (!this.live(set, sets)) {
      this.store.audit('drop', `${m.channel} choice tap on a set that no longer works`);
      if (!set.used && !set.ended) {
        set.ended = true;
        this.save(sets);
      }
      await ack(ALREADY_DONE);
      // Its buttons should be gone already; if an earlier edit failed, they go now.
      this.takeOff(set, m.tap?.messageId);
      return;
    }
    // Marked before anything is awaited, so a second tap in the same moment finds it used.
    set.used = true;
    set.chosen = chosen;
    this.save(sets);
    this.store.audit('command', 'choice tapped');
    const typed: InboundMessage = { channel: set.channel, senderId: m.senderId, text: chosen, at: this.now(), viaTap: true };
    if (m.chatId !== undefined) typed.chatId = m.chatId;
    // It takes its place in line now, before anything is awaited, so a /stop or a message sent after the tap comes after it.
    const handled = this.asOwner(typed);
    await ack();
    const messageId = set.messageId ?? m.tap?.messageId;
    if (messageId) {
      try {
        await this.channel.edit?.(set.to, messageId, `${set.question}\n${chosenLine(chosen)}`);
      } catch (e) {
        this.store.audit('error', `choice edit: ${errText(e)}`);
      }
    }
    await handled;
  }

  private live(s: ChoiceSet, sets: ChoiceSet[]): boolean {
    return s === sets.at(-1) && !s.used && !s.ended && this.now().getTime() - s.at <= CHOICES_LIVE_MS;
  }

  /** Takes the buttons off a question, leaving its text. Best effort, never waited for. */
  private takeOff(s: ChoiceSet, fallbackId?: string): void {
    const id = s.messageId ?? fallbackId;
    if (!id || !this.channel.edit) return;
    const text = s.chosen === undefined ? s.question : `${s.question}\n${chosenLine(s.chosen)}`;
    void this.channel.edit(s.to, id, text).catch((e: unknown) => this.store.audit('error', `choice edit: ${errText(e)}`));
  }

  private load(): ChoiceSet[] {
    try {
      const v = JSON.parse(this.store.getKv(CHOICES_KEY) ?? '[]') as unknown;
      return Array.isArray(v) ? (v as ChoiceSet[]) : [];
    } catch {
      return [];
    }
  }

  private save(sets: ChoiceSet[]): void {
    this.store.setKv(CHOICES_KEY, JSON.stringify(sets.slice(-KEEP)));
  }
}
