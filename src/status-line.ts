import type { Channel, ChannelAdapter, InboundMessage } from './types.js';
import { chunks } from './channels/telegram.js';

/** What the app is looking at. The words shown come from this alone. */
export type Lookup = 'web' | 'mail' | 'calendar';

/**
 * Fixed app text, picked by the kind of lookup only. Never the query, never web or mail
 * text, never anything the model wrote: the line goes out before the answer is checked.
 */
export const STATUS = {
  web: 'Searching the web...',
  mail: 'Checking your mail...',
  calendar: 'Checking your calendar...',
  /** After /stop, exact. */
  stopped: 'Stopped.',
} as const;

/** What the line becomes when the turn ends and no answer took its place (a card came, or the answer was too long for one message). */
export const STATUS_DONE: Record<Lookup, string> = {
  web: 'Searched the web.',
  mail: 'Checked your mail.',
  calendar: 'Checked your calendar.',
};

interface Line {
  to: string;
  channel: Channel;
  kind: Lookup;
  /** The sent line's message id, or undefined when it cannot be edited (no id, no edit, not Telegram, send failed). */
  id: Promise<string | undefined>;
  /** An answer has had its chance at this line. Only the first one gets it. */
  taken: boolean;
  /** Another message went out below the line: an answer edited in above it would be missed. */
  passed: boolean;
}

/**
 * M2-3, the "Searching..." line. When a web, mail or calendar lookup starts, one short line
 * goes out at once, so the wait is not silent. When the answer is ready it is written over
 * that same message instead of arriving as a new one. One line at a time: turns run one by one.
 *
 * The line is never stored in the chat history and never spoken; the app's say() does both
 * for the answer before it comes here. Nothing in this class throws: when an edit fails the
 * caller sends the answer the normal way, so an answer is never lost.
 */
export class StatusLine {
  private live: Line | undefined;

  constructor(
    private channel: ChannelAdapter,
    /** Fixed words only. A chat app's error can carry an address with the bot token in it. */
    private audit: (kind: 'send' | 'error', detail: string) => void = () => {},
  ) {}

  /** True while a line is on show that nothing has replaced or closed yet. */
  get showing(): boolean {
    return this.live !== undefined;
  }

  /**
   * Sends the line and returns at once: the lookup is not held up by it. A second lookup in
   * the same turn does not send a second line.
   */
  show(m: InboundMessage, kind: Lookup, replyTo?: string): void {
    if (this.live) return;
    const text = STATUS[kind];
    // The router's edit takes no channel, and WhatsApp "edits" by sending again: only a Telegram line is edited.
    const editable = this.channel.edit !== undefined && m.channel === 'telegram';
    // A line that could never be changed would hang there claiming to search: it is not sent at all.
    if (!editable) return;
    const id = (async () => this.channel.send({ channel: m.channel, to: m.senderId, text, ...(replyTo ? { replyTo } : {}) }))().then(
      (sent) => {
        this.audit('send', `${m.channel} ${text.length} chars`);
        return editable && sent ? sent : undefined;
      },
      () => undefined,
    );
    this.live = { to: m.senderId, channel: m.channel, kind, id, taken: false, passed: false };
  }

  /**
   * The turn's answer takes the line's place. True: the answer is now showing in that message
   * and nothing more must be sent. False: send it the normal way. Only the first answer after
   * the line is tried, and only one that fits in a single Telegram message.
   */
  async replace(m: InboundMessage, text: string): Promise<boolean> {
    const l = this.live;
    if (!l || l.taken || l.to !== m.senderId || l.channel !== m.channel) return false;
    l.taken = true;
    const id = await l.id;
    // No id: the line cannot be edited. Not live any more: /stop got there first.
    if (id === undefined || this.live !== l) return false;
    if (l.passed || chunks(text).length !== 1) {
      // Too long for one message: it goes out below, and the line stops claiming to search.
      await this.close(l, id, STATUS_DONE[l.kind]);
      return false;
    }
    // From here the answer owns the message: a /stop that lands now leaves it alone.
    this.live = undefined;
    try {
      await this.channel.edit!(l.to, id, text);
    } catch {
      this.audit('error', 'status line could not be edited into the answer, so the answer went as a new message');
      this.live ??= l; // still claiming to search: end() tries once more to close it
      return false;
    }
    this.audit('send', `${l.channel} ${text.length} chars`);
    return true;
  }

  /** Something else was sent to him while the line is on show (a "still working" notice): the answer must then come below it. */
  passedBy(): void {
    if (this.live) this.live.passed = true;
  }

  /** /stop: the line says so at once. Never waited for. */
  stop(): void {
    const l = this.live;
    if (!l) return;
    this.live = undefined;
    void l.id.then((id) => (id === undefined ? undefined : this.channel.edit!(l.to, id, STATUS.stopped))).catch(() => undefined);
  }

  /** The turn is over. A line still on show is closed, so it never hangs there claiming to search. */
  async end(stopped = false): Promise<void> {
    const l = this.live;
    if (!l) return;
    const id = await l.id;
    if (this.live !== l) return;
    await this.close(l, id, stopped ? STATUS.stopped : STATUS_DONE[l.kind]);
  }

  private async close(l: Line, id: string | undefined, text: string): Promise<void> {
    if (this.live === l) this.live = undefined;
    if (id === undefined) return;
    try {
      await this.channel.edit!(l.to, id, text);
    } catch {
      // Best effort. The answer, if there was one, has gone out on its own.
    }
  }
}
