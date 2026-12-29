import type { Channel, ChannelAdapter, InboundMessage } from '../types.js';
import type { Store } from '../store.js';
import { CARD, ID_RE, newProposalId, withLastLine } from '../actions/proposal.js';
import { errText } from '../errors.js';
import { formatTime } from '../time.js';
import { appLabel } from './policy.js';

/** How long a card for an app action waits for his tap. The run that asked waits with it. */
export const APP_CARD_MS = 100_000;

export const APP_CARD = {
  ask: 'Do this?',
  done: (time: string) => `Approved at ${time}.`,
  cancelled: 'Cancelled. Nothing was done.',
  expired: 'Expired. Nothing was done. Ask me again if you still want it.',
  stopped: 'Stopped. Nothing was done.',
  warning: 'Careful: I wrote this after reading text from the app or the web. Check every word.',
} as const;

/** Ids of the cards still without an answer, so that one left over from before a restart can say it is dead. Ids only. */
const OPEN_KEY = 'app_cards_open';
const OPEN_MAX = 20;

export type CardAnswer = 'approved' | 'cancelled' | 'expired' | 'stopped' | 'unsent';

interface Waiting {
  id: string;
  channel: Channel;
  chat: string;
  card: string;
  messageId: string | undefined;
  expires: number;
  live: () => boolean;
  settle: (a: CardAnswer) => void;
  timer: NodeJS.Timeout;
}

/**
 * Cards for things the app runner wants to do in one of his apps. Unlike a mail card of the
 * approval engine, nothing is stored to be run later: the connector call itself is waiting,
 * inside the runner, for this answer. A tap on Approve lets that one call through, exactly as
 * the card showed it; anything else (Cancel, no tap in time, /stop, a restart) and it never runs.
 *
 * In memory only, by design: after a restart the waiting call is gone, so its card must not be
 * able to approve anything.
 */
export class AppCards {
  private waiting = new Map<string, Waiting>();

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private now: () => Date,
    private tz: string,
    private waitMs = APP_CARD_MS,
    /** Whether a card's id is kept for the next start, so that a tap on it then says that it is dead. */
    private keeps = false,
  ) {}

  /** True while a card waits for his tap. */
  open(): boolean {
    return this.waiting.size > 0;
  }

  /** Ours: waiting now, or left without an answer by a run of the app that is gone. */
  has(id: string): boolean {
    return this.waiting.has(id) || this.left().includes(id);
  }

  private left(): string[] {
    if (!this.keeps) return [];
    try {
      const v = JSON.parse(this.store.getKv(OPEN_KEY) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  private note(id: string, open: boolean): void {
    if (!this.keeps) return;
    try {
      const rest = this.left().filter((x) => x !== id);
      this.store.setKv(OPEN_KEY, JSON.stringify((open ? [...rest, id] : rest).slice(-OPEN_MAX)));
    } catch {
      // A busy store: a tap on the card after a restart then gets no word, and still approves nothing.
    }
  }

  /**
   * Shows the card and resolves when it is answered or its time is up. `body` is the call as callCard()
   * wrote it. `afterReading`: the run has already read something, so the card carries the warning line.
   * `life`: the run this card belongs to. When its signal ends the card is closed, and a tap that comes
   * when `live()` is no longer true approves nothing and the card says so.
   */
  async ask(channel: Channel, chat: string, app: string, tool: string, body: string, afterReading: boolean, life: { waitMs?: number; signal?: AbortSignal; live?: () => boolean } = {}): Promise<CardAnswer> {
    const id = newProposalId();
    const waitMs = Math.max(1, Math.min(this.waitMs, life.waitMs ?? this.waitMs));
    const expires = this.now().getTime() + waitMs;
    const card = [body, ...(afterReading ? ['', APP_CARD.warning] : []), '', APP_CARD.ask].join('\n');
    let messageId: string | undefined;
    this.note(id, true);
    try {
      messageId = await this.channel.send({ channel, to: chat, text: card, buttons: [{ label: CARD.approve, data: `ap:${id}` }, { label: CARD.cancel, data: `cx:${id}` }] });
    } catch (e) {
      this.note(id, false);
      this.store.audit('error', `app card not sent: ${errText(e)}`);
      return 'unsent';
    }
    // Names only in the log: which app and which action, never what it holds.
    this.store.audit('approval', `app card ${id} ${appLabel(app)} ${tool}`);
    this.store.addMessage(channel, { role: 'assistant', text: `Card shown: ${appLabel(app)}, ${tool}. Waiting for his tap.`, tainted: true }, this.now());
    return new Promise<CardAnswer>((resolve) => {
      const w: Waiting = {
        id,
        channel,
        chat,
        card,
        messageId,
        expires,
        live: life.live ?? (() => true),
        settle: (a) => {
          if (!this.waiting.delete(id)) return;
          clearTimeout(w.timer);
          this.note(id, false);
          life.signal?.removeEventListener('abort', onEnd);
          this.store.audit('approval', `app card ${id} ${a}`);
          this.store.addMessage(channel, { role: 'assistant', text: `Card result: ${a}` }, this.now());
          resolve(a);
        },
        timer: setTimeout(() => {
          void this.finish(w, 'expired', APP_CARD.expired);
        }, waitMs),
      };
      const onEnd = () => void this.finish(w, 'stopped', APP_CARD.stopped);
      this.waiting.set(id, w);
      if (life.signal?.aborted) onEnd();
      else life.signal?.addEventListener('abort', onEnd, { once: true });
    });
  }

  /** A tap on a card of ours. `isOwner` comes from the gate of the app. A stranger's tap gets no answer at all. */
  async tap(m: InboundMessage, isOwner: boolean): Promise<void> {
    const tap = m.tap;
    if (!tap || !isOwner || !ID_RE.test(tap.proposalId)) return;
    const w = this.waiting.get(tap.proposalId);
    const ack = async (text?: string) => {
      if (tap.ackId && this.channel.ack) await this.channel.ack(tap.ackId, text).catch(() => undefined);
    };
    // From before a restart: the step that waited for it is gone, so it can approve nothing, and it says so.
    if (!w && m.chatId === m.senderId) return ack(CARD.toastExpired);
    if (!w || w.channel !== m.channel || w.chat !== m.senderId || m.chatId !== m.senderId) return ack(CARD.toastDone);
    if (this.now().getTime() >= w.expires) {
      await ack(CARD.toastExpired);
      return this.finish(w, 'expired', APP_CARD.expired);
    }
    // The run that asked is over (stopped, out of time): the card can approve nothing, and it does not say it did.
    if (!w.live()) {
      await ack(CARD.toastExpired);
      return this.finish(w, 'stopped', APP_CARD.stopped);
    }
    await ack();
    if (tap.choice !== 'approve') return this.finish(w, 'cancelled', APP_CARD.cancelled);
    return this.finish(w, 'approved', APP_CARD.done(formatTime(this.now(), this.tz)));
  }

  /** /stop, or the run that asked has ended: every waiting card is closed and nothing runs. */
  async stopAll(): Promise<number> {
    const all = [...this.waiting.values()];
    for (const w of all) await this.finish(w, 'stopped', APP_CARD.stopped);
    return all.length;
  }

  private async finish(w: Waiting, a: CardAnswer, line: string): Promise<void> {
    if (!this.waiting.has(w.id)) return;
    // The answer is given first, with no pause before it: two taps in the same moment cannot both pass.
    w.settle(a);
    if (!w.messageId || !this.channel.edit) return;
    try {
      await this.channel.edit(w.chat, w.messageId, withLastLine(w.card, line));
    } catch (e) {
      this.store.audit('error', `app card edit: ${errText(e)}`);
    }
  }
}
