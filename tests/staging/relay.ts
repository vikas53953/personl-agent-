import { appendFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

// Stands between the test bot and Telegram, on this computer only (127.0.0.1). Every call is passed on unchanged to the
// real Telegram and its real answer handed back; the call, its seconds and Telegram's own error words are written to a
// file on this computer. The key is never written.

type Json = Record<string, unknown>;

export interface Line {
  at: string;
  /** Seconds since the relay started, to one thousandth. */
  s: number;
  who: 'he' | 'bot';
  what: string;
  ms?: number;
  ok?: boolean;
  error?: string;
  detail?: Json;
}

const obj = (v: unknown): Json => (v !== null && typeof v === 'object' ? (v as Json) : {});

/** What of an update is written down: enough to see what he did and match it with the bot's answers. */
export function updateLine(u: Json): { what: string; detail: Json } {
  const m = obj(u.message);
  if (u.callback_query) {
    const c = obj(u.callback_query);
    return { what: 'tap', detail: { data: c.data, message_id: obj(c.message).message_id } };
  }
  if (u.message_reaction) return { what: 'reaction', detail: { message_id: obj(u.message_reaction).message_id, to: obj(u.message_reaction).new_reaction } };
  const kind = ['text', 'voice', 'photo', 'document', 'audio', 'video', 'sticker'].find((k) => k in m) ?? 'other';
  return { what: kind, detail: { message_id: m.message_id, sent: m.date, ...(m.text !== undefined ? { text: m.text } : {}), ...(m.caption !== undefined ? { caption: m.caption } : {}) } };
}

export class Relay {
  private server: Server;
  private t0 = Date.now();
  private closing = new AbortController();

  constructor(
    private key: string,
    private file: string,
    private upstream = 'https://api.telegram.org',
  ) {
    this.server = createServer((req, res) => void this.pass(req, res).catch(() => res.destroy()));
    // As long as Telegram keeps them: a connection closed early loses the bot's next call (see tests/golden/standin.ts).
    this.server.keepAliveTimeout = 10 * 60_000;
    this.server.headersTimeout = 11 * 60_000;
  }

  async start(): Promise<string> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.closing.abort();
    this.server.close();
    this.server.closeAllConnections();
  }

  private write(l: Omit<Line, 'at' | 's'>, when = Date.now()): void {
    const line: Line = { at: new Date(when).toISOString(), s: (when - this.t0) / 1000, ...l };
    try {
      appendFileSync(this.file, `${JSON.stringify(line).split(this.key).join('<key>')}\n`);
    } catch (e) {
      // Telegram has the call already: the bot must still get its answer, or it would send the same thing again.
      console.error(`The record missed a line: ${l.what} (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  }

  private async pass(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? '';
    const method = url.startsWith(`/bot${this.key}/`) ? url.slice(this.key.length + 5) : undefined;
    if (method === undefined && !url.startsWith(`/file/bot${this.key}/`)) {
      res.writeHead(404);
      return void res.end();
    }
    const parts: Buffer[] = [];
    for await (const p of req) parts.push(p as Buffer);
    const body = Buffer.concat(parts);
    const type = req.headers['content-type'];
    const began = Date.now();
    let status = 502;
    let answer: Buffer;
    let answerType = 'application/json';
    let failed: string | undefined;
    // The bot giving up (its own time limit) or the relay stopping ends the call to Telegram too.
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    try {
      const up = await fetch(`${this.upstream}${url}`, {
        method: req.method,
        ...(type ? { headers: { 'content-type': type } } : {}),
        ...(body.length ? { body } : {}),
        signal: AbortSignal.any([gone.signal, this.closing.signal]),
      });
      status = up.status;
      answerType = up.headers.get('content-type') ?? answerType;
      answer = Buffer.from(await up.arrayBuffer());
    } catch (e) {
      failed = `Telegram not reached (${e instanceof Error ? e.name : 'error'})`;
      this.note(method, type, body, began, undefined, failed);
      // The bot sees what it would see without the relay: a connection that broke.
      return void res.destroy();
    }
    this.note(method, type, body, began, { status, answer, type: answerType }, failed);
    res.writeHead(status, { 'content-type': answerType });
    res.end(answer);
  }

  private note(method: string | undefined, type: string | undefined, body: Buffer, began: number, got: { status: number; answer: Buffer; type: string } | undefined, failed: string | undefined): void {
    const ms = Date.now() - began;
    if (method === undefined) return this.write({ who: 'bot', what: 'download', ms, ok: got?.status === 200, ...(failed || got?.status !== 200 ? { error: failed ?? `${got?.status} ${got?.answer.toString('utf8').slice(0, 200) ?? ''}` } : {}), detail: { bytes: got?.answer.length ?? 0 } });
    let reply: Json = {};
    try {
      if (got) reply = obj(JSON.parse(got.answer.toString('utf8')));
    } catch {
      // not Telegram's own answer: the status below says so
    }
    const ok = reply.ok === true;
    const error = failed ?? (ok ? undefined : `${String(reply.error_code ?? got?.status)} ${String(reply.description ?? '')}`.trim());
    if (method === 'getUpdates') {
      for (const u of Array.isArray(reply.result) ? reply.result : []) this.write({ who: 'he', ...updateLine(obj(u)) });
      if (!error || this.closing.signal.aborted) return;
    }
    let detail: Json;
    if (type?.startsWith('application/json')) {
      try {
        detail = obj(JSON.parse(body.toString('utf8')));
        delete detail.chat_id;
      } catch {
        detail = { bytes: body.length };
      }
    } else detail = { bytes: body.length };
    const id = obj(reply.result).message_id;
    this.write({ who: 'bot', what: method, ms, ok, ...(error ? { error } : {}), detail: { ...detail, ...(id !== undefined ? { sent_id: id } : {}) } });
  }
}
