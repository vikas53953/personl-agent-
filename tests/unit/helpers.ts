import type { Brain, BrainReply, ChannelAdapter, ChatTurn, InboundMessage, OutboundMessage } from '../../src/types.js';

/**
 * Scripted stand-ins for unit tests only. Results from these are a pre-check:
 * they never count as proof that a feature works. That proof is tests/real-ai.
 */
export class FakeChannel implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  sent: OutboundMessage[] = [];
  async start(): Promise<void> {}
  async send(m: OutboundMessage): Promise<void> {
    this.sent.push(m);
  }
  stop(): void {}
}

export class FakeBrain implements Brain {
  calls: ChatTurn[][] = [];
  fail = false;
  async reply(history: ChatTurn[]): Promise<BrainReply> {
    this.calls.push(history);
    // A real model takes time. An instant fake hides ordering bugs.
    await new Promise((r) => setTimeout(r, 30));
    if (this.fail) throw new Error('model unreachable');
    const last = history[history.length - 1]?.text ?? '';
    return { text: `echo: ${last}`, model: 'fake', inputTokens: 1, outputTokens: 1 };
  }
}

export function msg(senderId: string, text: string): InboundMessage {
  return { channel: 'telegram', senderId, text, at: new Date() };
}
