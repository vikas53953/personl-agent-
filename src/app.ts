import type { Brain, ChannelAdapter, InboundMessage } from './types.js';
import type { Store } from './store.js';
import { Gate } from './gate.js';

const HISTORY_TURNS = 20;

export const TEXT = {
  askCode: 'Enter the 6-digit code shown on the computer where I run.',
  paired: 'Paired. Only you can talk to me now.',
  wrongCode: 'That code is not right. Try again.',
  locked: 'Too many wrong codes. Pairing is locked for 15 minutes.',
  brainDown: "I can't reach my brain right now. Please try again in a minute.",
} as const;

/**
 * Wires one message through the gate and the brain, and back out.
 * Messages are handled one at a time, in arrival order.
 */
export class App {
  readonly gate: Gate;
  private queue: Promise<void> = Promise.resolve();
  private awaitingCode = new Set<string>();

  constructor(
    private store: Store,
    private brain: Brain,
    private channel: ChannelAdapter,
    now: () => Date = () => new Date(),
  ) {
    this.gate = new Gate(store, now);
  }

  async start(): Promise<void> {
    await this.channel.start((m) => this.enqueue(m));
  }

  enqueue(m: InboundMessage): Promise<void> {
    this.queue = this.queue.then(() => this.handle(m)).catch((e) => {
      this.store.audit('error', `handler: ${errText(e)}`);
    });
    return this.queue;
  }

  private async handle(m: InboundMessage): Promise<void> {
    if (!this.gate.isPaired(m.channel)) return this.handleUnpaired(m);

    if (!this.gate.isOwner(m.channel, m.senderId)) {
      // No reply and no model call. The text is not stored.
      this.store.audit('drop', `${m.channel} message from a non-owner sender`);
      return;
    }

    this.store.addMessage(m.channel, { role: 'user', text: m.text }, m.at);
    try {
      const reply = await this.brain.reply(this.store.recentMessages(HISTORY_TURNS));
      this.store.audit('model', `${reply.model} in=${reply.inputTokens} out=${reply.outputTokens}`);
      this.store.addMessage(m.channel, { role: 'assistant', text: reply.text }, new Date());
      await this.send(m, reply.text);
    } catch (e) {
      this.store.audit('error', `brain: ${errText(e)}`);
      await this.send(m, TEXT.brainDown);
    }
  }

  private async handleUnpaired(m: InboundMessage): Promise<void> {
    const key = `${m.channel}:${m.senderId}`;
    const text = m.text.trim();

    if (text === '/start') {
      if (this.gate.isLocked()) return this.send(m, TEXT.locked);
      this.awaitingCode.add(key);
      return this.send(m, TEXT.askCode);
    }

    if (!this.awaitingCode.has(key)) {
      this.store.audit('drop', `${m.channel} message before pairing`);
      return;
    }

    const result = this.gate.tryPair(m.channel, m.senderId, text);
    this.store.audit('pair', result);
    if (result === 'paired') {
      this.awaitingCode.clear();
      return this.send(m, TEXT.paired);
    }
    if (result === 'locked') {
      this.awaitingCode.clear();
      return this.send(m, TEXT.locked);
    }
    return this.send(m, TEXT.wrongCode);
  }

  private async send(m: InboundMessage, text: string): Promise<void> {
    await this.channel.send({ channel: m.channel, to: m.senderId, text });
    this.store.audit('send', `${m.channel} ${text.length} chars`);
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}
