import type { Channel, ChannelAdapter, InboundMessage } from '../types.js';
import type { Store } from '../store.js';
import { CARD, ID_RE, newProposalId, withLastLine } from '../actions/proposal.js';
import { errText } from '../errors.js';
import { formatTime } from '../time.js';
import { callCard } from './policy.js';
import { appLabel } from './policy.js';

/** How long a card for an app action waits for his tap. The run that asked waits with it. */
export const APP_CARD_MS = 2 * 60_000;

export const APP_CARD = {
  ask: 'Do this?',
  done: (time: string) => `Approved at ${time}.`,
  cancelled: 'Cancelled. Nothing was done.',
  expired: 'Expired. Nothing was done. Ask me again if you still want it.',
  stopped: 'Stopped. Nothing was done.',
  warning: 'Careful: I wrote this after reading text from the app or the web. Check every word.',
} as const;

export type CardAnswer = 'approved' | 'cancelled' | 'expired' | 'stopped' | 'unsent';

interface Waiting {
  id: string;
  channel: Channel;
  chat: string;
  card: string;
  messageId: string | undefined;
  expires: number;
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
  ) {}

  /** True while a card waits for his tap. */
  open(): boolean {
    return this.waiting.size > 0;
  }

  has(id: string): boolean {
    return this.waiting.has(id);
  }

  /**
   * Shows the card and resolves when it is answered or its time is up. `afterReading`: the run has
   * already read something in the app, so the card carries the warning line.
   */
  async ask(channel: Channel, chat: string, app: string, tool: string, input: Record<string, unknown>, afterReading: boolean): Promise<CardAnswer> {
    const id = newProposalId();
    const expires = this.now().getTime() + this.waitMs;
    const card = [callCard(app, tool, input), ...(afterReading ? ['', APP_CARD.warning] : []), '', APP_CARD.ask].join('\n');
    let messageId: string | undefined;
    try {
      messageId = await this.channel.send({ channel, to: chat, text: card, buttons: [{ label: CARD.approve, data: `ap:${id}` }, { label: CARD.cancel, data: `cx:${id}` }] });
    } catch (e) {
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
        settle: (a) => {
          if (!this.waiting.delete(id)) return;
          clearTimeout(w.timer);
          this.store.audit('approval', `app card ${id} ${a}`);
          this.store.addMessage(channel, { role: 'assistant', text: `Card result: ${a}` }, this.now());
          resolve(a);
        },
        timer: setTimeout(() => {
          void this.finish(w, 'expired', APP_CARD.expired);
        }, this.waitMs),
      };
      this.waiting.set(id, w);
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
    if (!w || w.channel !== m.channel || w.chat !== m.senderId || m.chatId !== m.senderId) return ack(CARD.toastDone);
    if (this.now().getTime() >= w.expires) {
      await ack(CARD.toastExpired);
      return this.finish(w, 'expired', APP_CARD.expired);
    }
    await ack();
    if (tap.choice === 'cancel') return this.finish(w, 'cancelled', APP_CARD.cancelled);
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
