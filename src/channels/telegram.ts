import type { ChannelAdapter, InboundMessage, OutboundMessage } from '../types.js';

const API = 'https://api.telegram.org';
const POLL_SECONDS = 30;
const MAX_MESSAGE = 4096;

interface TgUpdate {
  update_id: number;
  message?: {
    date: number;
    text?: string;
    caption?: string;
    chat: { id: number; type: string };
    from?: { id: number };
  };
}

interface TgReply {
  ok: boolean;
  result?: unknown;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

class TelegramError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Cuts text into pieces Telegram accepts, at a line or word break where one is near, never inside an emoji. */
export function chunks(text: string, max = MAX_MESSAGE): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let end = max;
    const br = Math.max(rest.lastIndexOf('\n', max), rest.lastIndexOf(' ', max));
    if (br > max / 2) end = br + 1;
    else if (/[\ud800-\udbff]/.test(rest[end - 1] ?? '')) end -= 1; // do not split a surrogate pair
    out.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest.trim()) out.push(rest);
  return out;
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
  private retryAfter = 1;

  constructor(
    private token: string,
    private log: (line: string) => void = () => {},
  ) {}

  async start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    // A bad token fails at once. A network that is not up yet (PC just started) is waited for.
    for (let wait = 5000; ; wait = Math.min(wait * 2, 60_000)) {
      try {
        await this.call('getMe', {});
        break;
      } catch (e) {
        if (e instanceof TelegramError || this.abort.signal.aborted) throw e;
        this.log(`cannot reach Telegram yet, trying again in ${wait / 1000} s`);
        await sleep(wait);
      }
    }
    this.running = true;
    void this.loop(onMessage);
  }

  stop(): void {
    this.running = false;
    this.abort.abort();
  }

  async send(m: OutboundMessage): Promise<void> {
    for (const text of chunks(m.text)) {
      const body = { chat_id: m.to, text, link_preview_options: { is_disabled: true } };
      for (let attempt = 1; ; attempt++) {
        try {
          await this.call('sendMessage', body);
          break;
        } catch (e) {
          // Telegram says how long to wait when messages go out too fast.
          if (!(e instanceof TelegramError) || e.code !== 429 || attempt >= 3) throw e;
          await sleep(Math.min(this.retryAfter, 30) * 1000);
        }
      }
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
          if (!msg?.from || msg.chat.type !== 'private') continue;
          // A photo with a caption is read as its caption. Anything else without text is passed on
          // marked as such, so the owner is told instead of met with silence.
          const text = msg.text ?? msg.caption ?? '';
          const m: InboundMessage = { channel: 'telegram', senderId: String(msg.from.id), text, at: new Date(msg.date * 1000) };
          if (!text) m.unsupported = true;
          onMessage(m).catch(() => this.log('a message could not be handled'));
        }
      } catch (e) {
        if (!this.running) return;
        if (e instanceof TelegramError && e.code === 409) {
          this.log('Another copy of this bot is running with the same token, so messages may go to it. Stop the other copy. Trying again in 60 s.');
          await sleep(60_000);
          continue;
        }
        this.log(`telegram poll failed, retrying in 5 s: ${e instanceof Error ? e.message : String(e)}`);
        await sleep(5000);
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
    const json = (await res.json()) as TgReply;
    // The token is part of the URL, so errors carry only Telegram's own text.
    if (!json.ok) {
      this.retryAfter = json.parameters?.retry_after ?? 1;
      throw new TelegramError(`telegram ${method}: ${json.description ?? res.status}`, json.error_code ?? res.status);
    }
    return json.result;
  }
}
