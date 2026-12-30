import type { InboundMessage } from './types.js';
import { isBareCode, isRedirect } from './google/oauth.js';
import { isCodeReply } from './channels/whatsapp/service.js';
import { isTypedApproval } from './actions/approvals.js';

/** The most lines read as one turn. The line that fills a burst sends it on at once. */
export const BURST_MAX = 8;

/** What the burst needs from the app. It holds no store, no channel and no model itself. */
export interface BurstHooks {
  /** True for the paired owner on the message's own channel. Nobody else ever touches a burst. */
  owner(m: InboundMessage): boolean;
  /** True while a card waits for a tap, or may be on its way (a turn is running): then "ok" or "yes" never waits and never merges. */
  cardOpen(): boolean;
  /**
   * No line waits, and this one came just after one that is being answered already: that answer is taken back, as nothing of it
   * was seen, and its message is returned to be read with this one. Undefined: this line is a message of its own.
   */
  rejoin?(m: InboundMessage): InboundMessage | undefined;
  /** Called for each line the moment it arrives, before any waiting (the emoji reaction). */
  arrived(m: InboundMessage): void;
  /** Puts the merged message in line behind whatever runs now. Resolves when its turn is over. `lines`: the lines it was made of. */
  line(m: InboundMessage, lines: readonly InboundMessage[]): Promise<void>;
  /** /stop dropped lines that were still waiting. */
  dropped(): void;
}

/**
 * A plain typed line: the only kind of message that may wait for more. A command (anything
 * that starts with "/"), a sign-in address or code, a typed approval, a WhatsApp code reply,
 * a photo, file or voice note, a message with nothing to read and a tap are not.
 */
export function plainTyped(m: InboundMessage, cardOpen: boolean): boolean {
  if (m.tap || m.viaTap || m.unsupported || m.files?.length || m.attachments?.length) return false;
  const text = m.text.trim();
  if (!text || text.startsWith('/')) return false;
  if (isRedirect(text) || isBareCode(text) || isCodeReply(text)) return false;
  return !(cardOpen && isTypedApproval(text));
}

/** His lines as one message, in order, one per line. It keeps the last line's message id and time. */
export function mergeLines(lines: InboundMessage[]): InboundMessage {
  const last = lines.at(-1)!;
  if (lines.length === 1) return last;
  // Law 4: one forwarded line makes the whole turn someone else's words.
  const forwarded = lines.some((l) => l.forwarded) ? { forwarded: true } : {};
  const joinedIds = lines.slice(0, -1).flatMap((l) => [...(l.joinedIds ?? []), ...(l.messageId ? [l.messageId] : [])]);
  return { ...last, ...forwarded, ...(joinedIds.length > 0 ? { joinedIds } : {}), text: lines.map((l) => l.text.trim()).join('\n') };
}

interface Held {
  lines: InboundMessage[];
  timer: NodeJS.Timeout;
  done: Promise<void>;
  go: () => void;
}

/**
 * M2-1, burst reading. People text in pieces ("hii", then "hi", then the question). The
 * owner's plain typed lines that arrive within `ms` of each other wait here and go to the
 * model as one turn, so they get one answer. Everything else flushes the waiting lines
 * first, so the order he sent things in is the order they are handled in.
 */
export class Burst {
  private held: Held | undefined;

  constructor(
    private ms: number,
    private hooks: BurstHooks,
  ) {}

  /** How many lines wait now. */
  get size(): number {
    return this.held?.lines.length ?? 0;
  }

  /** The lines that wait now, in order. */
  get lines(): readonly InboundMessage[] {
    return this.held?.lines ?? [];
  }

  /**
   * Looks at one arriving message. The owner's plain typed line joins the burst: the promise
   * returned resolves when the merged turn has finished. Anything else from the owner sends
   * the waiting lines on first and gets `undefined`: the caller handles it as before.
   * A message from anyone else touches nothing.
   */
  take(m: InboundMessage): Promise<void> | undefined {
    if (!this.hooks.owner(m)) return undefined;
    const cardOpen = this.hooks.cardOpen();
    if (!plainTyped(m, cardOpen)) {
      this.flush();
      return undefined;
    }
    const first = this.held?.lines[0];
    if (this.held && first) {
      // Another channel never joins. Two lines that only together read as a code or a typed approval do not either.
      const apart = first.channel !== m.channel || first.senderId !== m.senderId;
      if (apart || !plainTyped(mergeLines([...this.held.lines, m]), cardOpen)) this.flush();
    }
    const earlier = this.held ? undefined : this.hooks.rejoin?.(m);
    this.hooks.arrived(m);
    if (!this.held) {
      let go!: () => void;
      const done = new Promise<void>((r) => (go = r));
      // Not unref'd: someone is waiting on `done`. It is cleared by flush() and drop(), and App.idle() flushes.
      this.held = { lines: earlier ? [earlier] : [], timer: setTimeout(() => this.flush(), this.ms), done, go };
    } else {
      this.held.timer.refresh();
    }
    const held = this.held;
    held.lines.push(m);
    if (held.lines.length >= BURST_MAX) this.flush();
    return held.done;
  }

  /** The waiting lines go in line now, as one message. Nothing waiting: nothing happens. */
  flush(): void {
    const h = this.held;
    if (!h) return;
    this.held = undefined;
    clearTimeout(h.timer);
    let turn: Promise<void>;
    try {
      turn = this.hooks.line(mergeLines(h.lines), h.lines);
    } catch {
      turn = Promise.resolve();
    }
    void turn.then(h.go, h.go);
  }

  /** /stop: lines still waiting are never read. Returns them as one message, so /stop can name it. */
  drop(): InboundMessage | undefined {
    const h = this.held;
    if (!h) return undefined;
    this.held = undefined;
    clearTimeout(h.timer);
    this.hooks.dropped();
    h.go();
    return mergeLines(h.lines);
  }
}
