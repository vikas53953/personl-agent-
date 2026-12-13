import { randomBytes } from 'node:crypto';
import type { Button, Channel, ChannelAdapter, InboundMessage } from './types.js';
import type { Store } from './store.js';
import { DIRECTIVES, UNCLOSED, cut, findDirectives } from './agent/directives.js';
import { errText } from './errors.js';
import { ALREADY_DONE } from './reminder-taps.js';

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

/** What a used choice adds under the question. */
export const chosenLine = (option: string): string => `You chose: ${option}`;

/** Control characters, and the invisible marks that can turn text around or hide it. Joiners stay, for emoji. */
const INVISIBLE = /[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;

/** One option, cleaned, or undefined when it is not plain short text. */
function option(v: unknown): string | undefined {
  if (typeof v !== 'string' || /[\r\n\u2028\u2029]/.test(v)) return undefined;
  const s = v.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  const n = [...s].length;
  // A tap is handled as his typed words, so an option must never read as a command or a directive.
  if (n < 1 || n > MAX_OPTION_CHARS || s.startsWith('/') || s.includes('[[') || s.includes(']]')) return undefined;
  return s;
}

/**
 * The options of the one `[[CHOICES {"options":[...]}]]` line in a reply, checked: 2 to 4
 * plain options of 1 to 24 characters, no two the same. Undefined when there is none, when
 * any check fails, when there is more than one, or when the reply holds any other directive
 * (a question with buttons never goes with a line that acts).
 */
export function choicesOf(replyText: string): string[] | undefined {
  const found = findDirectives(replyText, ['CHOICES']);
  if (found.length !== 1) return undefined;
  const rest = cut(replyText, found);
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
  if (new Set(options.map((x) => x.toLowerCase())).size !== options.length) return undefined;
  return options;
}

/** Up to three short options in one row; otherwise two per row. */
export function choiceRows(token: string, options: string[]): Button[][] {
  const buttons = options.map((label, i) => ({ label, data: `ch:${token}:${i}` }));
  if (buttons.length <= 3 && options.every((o) => [...o].length <= 12)) return [buttons];
  const rows: Button[][] = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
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

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private now: () => Date,
    /** Takes the chosen text as his own typed message (App.enqueue). */
    private asOwner: (m: InboundMessage) => Promise<void>,
  ) {}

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
   * and typing one works as any typed message.
   */
  async ask(m: InboundMessage, question: string, options: string[]): Promise<void> {
    const buttons = m.channel === 'telegram';
    const shown = buttons ? question : `${question}\n${options.join(' / ')}`;
    // The chat keeps what he saw, without the directive.
    this.store.addMessage(m.channel, { role: 'assistant', text: shown }, this.now());
    if (!buttons) {
      await this.channel.send({ channel: m.channel, to: m.senderId, text: shown });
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
    sets.push({ token, question, options, channel: m.channel, to: m.senderId, at: this.now().getTime() });
    this.save(sets);
    const id = await this.channel.send({ channel: m.channel, to: m.senderId, text: question, buttonRows: choiceRows(token, options) });
    this.store.audit('send', `${m.channel} ${question.length} chars, ${options.length} choices`);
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
      const remove = !set.used;
      if (remove && !set.ended) {
        set.ended = true;
        this.save(sets);
      }
      await ack(ALREADY_DONE);
      if (remove) this.takeOff(set);
      return;
    }
    // Marked before anything is awaited, so a second tap in the same moment finds it used.
    set.used = true;
    this.save(sets);
    this.store.audit('command', 'choice tapped');
    await ack();
    if (set.messageId) {
      try {
        await this.channel.edit?.(set.to, set.messageId, `${set.question}\n${chosenLine(chosen)}`);
      } catch (e) {
        this.store.audit('error', `choice edit: ${errText(e)}`);
      }
    }
    const typed: InboundMessage = { channel: set.channel, senderId: m.senderId, text: chosen, at: this.now() };
    if (m.chatId !== undefined) typed.chatId = m.chatId;
    await this.asOwner(typed);
  }

  private live(s: ChoiceSet, sets: ChoiceSet[]): boolean {
    return s === sets.at(-1) && !s.used && !s.ended && this.now().getTime() - s.at <= CHOICES_LIVE_MS;
  }

  /** Takes the buttons off a question, leaving its text. Best effort, never waited for. */
  private takeOff(s: ChoiceSet): void {
    if (!s.messageId || !this.channel.edit) return;
    void this.channel.edit(s.to, s.messageId, s.question).catch((e: unknown) => this.store.audit('error', `choice edit: ${errText(e)}`));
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
