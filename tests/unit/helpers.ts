import type { Brain, BrainOptions, BrainReply, ChannelAdapter, ChatTurn, InboundMessage, OutboundMessage } from '../../src/types.js';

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
  notes: (string | undefined)[] = [];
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
