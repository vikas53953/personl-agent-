import type { Attachment, Brain, Button, BrainOptions, BrainReply, ChannelAdapter, ChatTurn, InboundMessage, OutboundMessage } from '../../src/types.js';
import type { Store } from '../../src/store.js';

/**
 * Scripted stand-ins for unit tests only. Results from these are a pre-check:
 * they never count as proof that a feature works. That proof is tests/real-ai.
 */
export class FakeChannel implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  sent: OutboundMessage[] = [];
  /** Every card edit: the message id and its new text. */
  edits: { to: string; messageId: string; text: string; buttonRows?: Button[][] }[] = [];
  /** Every tap answer, with its toast text when there was one. */
  acks: { ackId: string; text: string | undefined }[] = [];
  private handler: ((m: InboundMessage) => Promise<void>) | undefined;
  private taps = 0;
  async start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    this.handler = onMessage;
  }
  /** The id of a sent message is its place in `sent`, from 1. */
  async send(m: OutboundMessage): Promise<string | undefined> {
    this.sent.push(m);
    return String(this.sent.length);
  }
  async edit(to: string, messageId: string, text: string, buttonRows?: Button[][]): Promise<void> {
    this.edits.push({ to, messageId, text, ...(buttonRows ? { buttonRows } : {}) });
  }
  /** A tap on a reminder or choice button: its data, as the Telegram adapter passes it on. Needs start() first. */
  press(data: string, fromId: string, chatId: string | null = fromId, messageId?: string): Promise<void> {
    if (!this.handler) throw new Error('FakeChannel.press before start()');
    const m: InboundMessage = { channel: 'telegram', senderId: fromId, text: '', at: new Date(), tap: { proposalId: '', choice: 'cancel', data, ackId: `ack-${++this.taps}` } };
    if (messageId) m.tap!.messageId = messageId;
    if (chatId !== null) m.chatId = chatId;
    return this.handler(m);
  }
  /** Every button of a sent message, rows flattened. */
  buttonsOf(m: OutboundMessage | undefined): Button[] {
    return m?.buttonRows?.flat() ?? m?.buttons ?? [];
  }
  async ack(ackId: string, text?: string): Promise<void> {
    this.acks.push({ ackId, text });
  }
  /** A tap on a card button, as the Telegram adapter passes it on. Needs start() first. */
  /** chatId null: a tap that came with no chat. */
  tap(proposalId: string, choice: 'approve' | 'cancel', fromId: string, chatId: string | null = fromId): Promise<void> {
    if (!this.handler) throw new Error('FakeChannel.tap before start()');
    return this.handler(tapMsg(proposalId, choice, fromId, chatId, `ack-${++this.taps}`));
  }
  /** The latest card sent: its text, id and buttons. */
  lastCard(): { text: string; messageId: string; id: string } | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      const b = this.sent[i]!.buttons;
      if (b?.length) return { text: this.sent[i]!.text, messageId: String(i + 1), id: b[0]!.data.slice(3) };
    }
    return undefined;
  }
  stop(): void {}
}

export function tapMsg(proposalId: string, choice: 'approve' | 'cancel', fromId: string, chatId: string | null = fromId, ackId = 'ack'): InboundMessage {
  const m: InboundMessage = { channel: 'telegram', senderId: fromId, text: '', at: new Date(), tap: { proposalId, choice, ackId } };
  if (chatId !== null) m.chatId = chatId;
  return m;
}

export class FakeBrain implements Brain {
  calls: ChatTurn[][] = [];
  notes: (string | undefined)[] = [];
  /** The photos and files each call was given (S2, section P). */
  attachments: (Attachment[] | undefined)[] = [];
  fail = false;
  /** Fail this many calls, then work. */
  failTimes = 0;
  delayMs = 30;
  /** Replies to give next, instead of the echo. */
  script: string[] = [];
  costUsd: number | undefined;
  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    this.calls.push(history);
    this.notes.push(opts.note);
    this.attachments.push(opts.attachments);
    // A real model takes time. An instant fake hides ordering bugs.
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, this.delayMs);
      opts.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(new Error('stopped'));
      });
    });
    if (this.fail) throw new Error('model unreachable');
    if (this.failTimes > 0) {
      this.failTimes--;
      throw new Error('model unreachable');
    }
    const last = history[history.length - 1]?.text ?? '';
    const text = this.script.shift() ?? `echo: ${last}`;
    return { text, model: 'fake', inputTokens: 1, outputTokens: 1, costUsd: this.costUsd };
  }
}

export function msg(senderId: string, text: string): InboundMessage {
  return { channel: 'telegram', senderId, text, at: new Date() };
}

/**
 * Sprint 2 law 4: a reply written from mail or web text taints the next 20 messages of
 * history, and a tainted turn runs no lookup. Tests that need a second read in a row
 * (about tokens, errors or read-only rules, not about taint) let it age out first,
 * as twenty plain messages would in real use.
 */
export function ageOutTaint(store: Store): void {
  for (let i = 0; i < 10; i++) {
    store.addMessage('telegram', { role: 'user', text: `plain ${i}` }, new Date());
    store.addMessage('telegram', { role: 'assistant', text: `ok ${i}` }, new Date());
  }
}
