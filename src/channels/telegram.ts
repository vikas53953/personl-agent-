import type { ChannelAdapter, InboundMessage, OutboundMessage } from '../types.js';

const API = 'https://api.telegram.org';
const POLL_SECONDS = 30;
const MAX_MESSAGE = 4096;

interface TgUpdate {
  update_id: number;
  message?: { date: number; text?: string; chat: { id: number; type: string }; from?: { id: number } };
}

/**
 * Telegram over long polling. The agent dials out to Telegram; it opens no
 * port (law 2). Only private chats with text are passed on.
 */
export class TelegramAdapter implements ChannelAdapter {
  readonly channel = 'telegram' as const;
  private offset = 0;
  private running = false;
  private abort = new AbortController();

  constructor(
    private token: string,
    private log: (line: string) => void = () => {},
  ) {}

  async start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    await this.call('getMe', {}); // fails fast on a bad token
    this.running = true;
    void this.loop(onMessage);
  }

  stop(): void {
    this.running = false;
    this.abort.abort();
  }

  async send(m: OutboundMessage): Promise<void> {
    for (let i = 0; i < m.text.length; i += MAX_MESSAGE) {
      await this.call('sendMessage', { chat_id: m.to, text: m.text.slice(i, i + MAX_MESSAGE) });
    }
  }

  private async loop(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    while (this.running) {
      try {
        const updates = (await this.call('getUpdates', {
          offset: this.offset,
          timeout: POLL_SECONDS,
          allowed_updates: ['message'],
        })) as TgUpdate[];
        for (const u of updates) {
          this.offset = u.update_id + 1;
          const msg = u.message;
          if (!msg?.text || !msg.from || msg.chat.type !== 'private') continue;
          void onMessage({
            channel: 'telegram',
            senderId: String(msg.from.id),
            text: msg.text,
            at: new Date(msg.date * 1000),
          });
        }
      } catch (e) {
        if (!this.running) return;
        this.log(`telegram poll failed, retrying in 5 s: ${e instanceof Error ? e.message : String(e)}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  private async call(method: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${API}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout((POLL_SECONDS + 15) * 1000)]),
    });
    const json = (await res.json()) as { ok: boolean; result?: unknown; description?: string };
    // The token is part of the URL, so errors carry only Telegram's own text.
    if (!json.ok) throw new Error(`telegram ${method}: ${json.description ?? res.status}`);
    return json.result;
  }
}
