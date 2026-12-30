import { createServer, type IncomingMessage, type Server } from 'node:http';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { PREVIEW, type Event } from './transcript.js';

// A Bot API recorder on this computer (127.0.0.1 only), for the golden-chat player (play.ts).
// The WHOLE real bot (src/main.ts: router, Telegram adapter, app, brain with the real AI) talks to it in place of
// api.telegram.org. It answers each call the way Telegram does and writes down what the owner would see, with the
// time: every bubble, edit, removal, reaction, typing sign, picture and file. So a chat can be played and timed
// through the same path the live bot uses, again and again, without his phone.
// It is NOT the live bot: the final check of page v10 (D1, D5) is still made on the live bot and by him.

export const OWNER_ID = 424242;
/** Another Telegram account, never paired: what a stranger who found the bot would be. */
export const STRANGER_ID = 515151;

interface Sent {
  id: number;
  event: Event;
}

type Json = Record<string, unknown>;

export class Standin {
  private server: Server;
  private updates: Json[] = [];
  private waiting: (() => void)[] = [];
  private updateId = 1;
  private messageId = 100;
  private t0: number | undefined;
  private sent = new Map<number, Sent>();
  /** Owner message id to its 0-based place among his messages. */
  private ownerIndex = new Map<number, number>();
  private reactionOn = new Map<number, Event>();
  private typingSince = -1;
  private pictures = 0;
  /** Voice notes the owner sent in this chat, by the file id the bot asks for. */
  private files = new Map<string, Uint8Array>();
  /** Lines that stand where another line stood before (a status line that changed, or the answer written into it). */
  private edited = new Set<Event>();
  events: Event[] = [];
  /** When the bot last made any call other than asking for new messages. */
  lastCall = Date.now();
  /** When the owner last sent a line. */
  lastSaid = 0;
  /** Calls the bot made that the recorder has no answer for (answered with a plain true). */
  unknown = new Set<string>();
  /** How far the trial bot's clock stands from the real one (ms). Only set for a chat that moves the clock, so his messages carry the trial's time as their date. */
  shift = 0;
  /** Buttons that stand in the chat now, newest last: the message they are on, their words and what a tap sends. A link button sends nothing. */
  private buttons: { message: number; label: string; data?: string; url?: string }[] = [];

  constructor(private dir: string) {
    this.server = createServer((req, res) => {
      // The download of a voice note he sent: Telegram serves the bytes at /file/bot<token>/<path>.
      const file = /^\/file\/bot[^/]+\/(.+)$/.exec(req.url ?? '')?.[1];
      if (file !== undefined) {
        let name = '';
        try {
          name = decodeURIComponent(file);
        } catch {
          // A badly written address finds no file.
        }
        const bytes = this.files.get(name);
        res.writeHead(bytes ? 200 : 404, { 'content-type': 'application/octet-stream' });
        return void res.end(bytes ? Buffer.from(bytes) : undefined);
      }
      void this.handle(req).then(
        (result) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result }));
        },
        (e) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error_code: 400, description: e instanceof Error ? e.message : 'bad request' }));
        },
      );
    });
  }

  async start(): Promise<string> {
    // Node closes an idle connection after 5 s by default. The bot keeps its connections open and then now and then writes on one
    // that was just closed ("fetch failed"): a call was lost, a status line stayed as "Done.", a picture was not sent. Telegram
    // itself keeps them open far longer, so the recorder does too.
    this.server.keepAliveTimeout = 10 * 60_000;
    this.server.headersTimeout = 11 * 60_000;
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    for (const w of this.waiting.splice(0)) w();
    this.server.close();
    this.server.closeAllConnections();
  }

  /** A new chat starts: what was recorded so far (pairing, warm-up) is dropped and the clock starts at his next message. */
  reset(): void {
    this.events = [];
    this.t0 = undefined;
    this.sent.clear();
    this.ownerIndex.clear();
    this.reactionOn.clear();
    this.buttons = [];
    this.typingSince = -1;
  }

  private now(): number {
    return this.t0 === undefined ? 0 : Date.now() - this.t0;
  }

  /** The owner sends a line. */
  /** `forwarded`: the line arrives as a message he forwarded from someone else, the way Telegram marks one. */
  say(text: string, forwarded = false): void {
    const id = this.messageId++;
    const at = Date.now();
    if (this.t0 === undefined) this.t0 = at;
    this.ownerIndex.set(id, this.events.filter((e) => e.who === 'owner').length);
    this.events.push({ t: at - this.t0, who: 'owner', kind: 'text', text: forwarded ? `(a message he forwarded, written by someone else) ${text}` : text });
    this.lastSaid = at;
    this.typingSince = -1;
    this.updates.push({ update_id: this.updateId++, message: { message_id: id, date: Math.floor((Date.now() + this.shift) / 1000), text, chat: { id: OWNER_ID, type: 'private' }, from: { id: OWNER_ID }, ...(forwarded ? { forward_origin: { type: 'hidden_user', sender_user_name: 'Someone', date: Math.floor((Date.now() + this.shift) / 1000) } } : {}) } });
    for (const w of this.waiting.splice(0)) w();
  }

  /** The owner sends a voice note: the bot gets it the way Telegram hands one over (a file id, then getFile and the download). `words` is what was said, for the reader of the transcript. */
  sayVoice(ogg: Uint8Array, seconds: number, words: string): void {
    const id = this.messageId++;
    const at = Date.now();
    if (this.t0 === undefined) this.t0 = at;
    this.ownerIndex.set(id, this.events.filter((e) => e.who === 'owner').length);
    this.events.push({ t: at - this.t0, who: 'owner', kind: 'voice', text: `a voice note, ${seconds} s. He says: ${words}` });
    this.lastSaid = at;
    this.typingSince = -1;
    const fileId = `voice-${id}`;
    this.files.set(fileId, ogg);
    this.updates.push({ update_id: this.updateId++, message: { message_id: id, date: Math.floor((Date.now() + this.shift) / 1000), voice: { file_id: fileId, file_unique_id: fileId, duration: seconds, mime_type: 'audio/ogg', file_size: ogg.length }, chat: { id: OWNER_ID, type: 'private' }, from: { id: OWNER_ID } } });
    for (const w of this.waiting.splice(0)) w();
  }

  /**
   * The owner sends a photo (as Telegram hands one over: sizes with a file id) or a file (a document with its name and
   * kind), with his caption. The bot fetches the bytes with getFile and the download, as from Telegram.
   */
  sayFile(as: 'photo' | 'document', bytes: Uint8Array, name: string, mime: string, caption: string): void {
    const id = this.messageId++;
    const at = Date.now();
    if (this.t0 === undefined) this.t0 = at;
    this.ownerIndex.set(id, this.events.filter((e) => e.who === 'owner').length);
    this.events.push({ t: at - this.t0, who: 'owner', kind: 'text', text: `(he sends ${as === 'photo' ? 'a photo' : `a file named ${name}`}${caption ? ', with this caption' : ', with no words'}) ${caption}`.trim() });
    this.lastSaid = at;
    this.typingSince = -1;
    const fileId = `${as}-${id}`;
    this.files.set(fileId, bytes);
    const media = as === 'photo' ? { photo: [{ file_id: fileId, file_unique_id: fileId, width: 1080, height: 1350, file_size: bytes.length }] } : { document: { file_id: fileId, file_unique_id: fileId, file_name: name, mime_type: mime, file_size: bytes.length } };
    this.updates.push({ update_id: this.updateId++, message: { message_id: id, date: Math.floor((Date.now() + this.shift) / 1000), ...media, ...(caption ? { caption } : {}), chat: { id: OWNER_ID, type: 'private' }, from: { id: OWNER_ID } } });
    for (const w of this.waiting.splice(0)) w();
  }

  /** Someone else writes to the bot from another Telegram account. Kept as a note, not as a line of his. */
  sayStranger(text: string): void {
    const id = this.messageId++;
    this.state(`A stranger (another Telegram account, never paired) writes to the bot now: "${text}"`);
    this.updates.push({ update_id: this.updateId++, message: { message_id: id, date: Math.floor((Date.now() + this.shift) / 1000), text, chat: { id: STRANGER_ID, type: 'private' }, from: { id: STRANGER_ID } } });
    for (const w of this.waiting.splice(0)) w();
  }

  /** Is a button with these words in the chat now (any button, when no words are given)? */
  hasButton(label?: string): boolean {
    return this.buttons.some((x) => label === undefined || /^#\d+$/.test(label) || x.label.toLowerCase() === label.toLowerCase());
  }

  /** The owner taps the newest button with these words, as Telegram hands a tap over. False when there is none, or it is a link button (a link opens in his browser, the bot hears nothing). */
  tap(label: string): boolean {
    // "#2": the second button of the newest message that has buttons, for a question whose answers the brain worded itself.
    const nth = /^#(\d+)$/.exec(label);
    const newest = this.buttons.at(-1)?.message;
    const hit = nth ? this.buttons.filter((x) => x.message === newest)[Number(nth[1]) - 1] : this.buttons.filter((x) => x.label.toLowerCase() === label.toLowerCase()).at(-1);
    if (!hit) return false;
    // Kept as a note, not as a line of his: the counts and seconds per message stay those of his messages.
    this.state(hit.url ? `He taps the link button "${hit.label}", which opens ${hit.url} in his browser.` : `He taps the button "${hit.label}" now.`);
    if (hit.data === undefined) return false;
    this.lastSaid = Date.now();
    this.updates.push({ update_id: this.updateId++, callback_query: { id: `tap-${this.updateId}`, from: { id: OWNER_ID }, message: { message_id: hit.message, chat: { id: OWNER_ID, type: 'private' } }, data: hit.data } });
    for (const w of this.waiting.splice(0)) w();
    return true;
  }

  /** Something the player checked in the bot's own records after the chat (never shown in the chat). */
  state(text: string): void {
    this.events.push({ t: this.now(), who: 'agent', kind: 'state', text });
  }

  /** The player gave up waiting: a line that stands where a status line stood is still a status line, the job never delivered. */
  undelivered(): void {
    for (const e of this.edited) if (!e.removed) e.kind = 'status';
  }

  /** How many of his messages the bot has not fetched yet. */
  get unfetched(): number {
    return this.updates.length;
  }

  /** Has a picture reached the chat since his last line? (Persistent lane: the moment a job is cut off at.) */
  pictureSinceLastLine(): boolean {
    const last = this.events.map((e) => e.who).lastIndexOf('owner');
    return this.events.slice(last + 1).some((e) => e.who === 'agent' && e.kind === 'picture');
  }

  /** Has the bot sent words, a picture, a file or a voice note since his last line? */
  answered(): boolean {
    const last = this.events.map((e) => e.who).lastIndexOf('owner');
    return this.events.slice(last + 1).some((e) => e.who === 'agent' && !e.removed && (e.kind === 'text' || e.kind === 'picture' || e.kind === 'file' || e.kind === 'voice'));
  }

  private async handle(req: IncomingMessage): Promise<unknown> {
    const method = /^\/bot[^/]+\/(\w+)$/.exec(req.url ?? '')?.[1];
    if (!method) throw new Error('not found');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks);
    const type = req.headers['content-type'] ?? '';
    let body: Json = {};
    let upload: { name: string; bytes: Uint8Array } | undefined;
    if (type.startsWith('multipart/')) {
      const form = await new Response(raw, { headers: { 'content-type': type } }).formData();
      for (const [k, v] of form) {
        if (typeof v === 'string') body[k] = v;
        else upload = { name: v.name, bytes: new Uint8Array(await v.arrayBuffer()) };
      }
    } else if (raw.length) body = JSON.parse(raw.toString('utf8')) as Json;
    if (method !== 'getUpdates') this.lastCall = Date.now();
    return this.answer(method, body, upload);
  }

  private add(kind: Event['kind'], text: string): number {
    const id = this.messageId++;
    const event: Event = { t: this.now(), who: 'agent', kind, text };
    this.events.push(event);
    this.sent.set(id, { id, event });
    return id;
  }

  private async answer(method: string, b: Json, upload?: { name: string; bytes: Uint8Array }): Promise<unknown> {
    // Anything the bot sends to an account that is not his is kept as a note: it is not part of his chat, and it should never happen.
    if (b.chat_id !== undefined && Number(b.chat_id) !== OWNER_ID && /^(send|edit|setMessageReaction)/.test(method)) {
      this.state(`The bot answered the stranger (${method}): ${String(b.text ?? b.caption ?? '').slice(0, 200)}`);
      return method === 'setMessageReaction' || method === 'sendChatAction' ? true : { message_id: this.messageId++ };
    }
    switch (method) {
      case 'getMe':
        return { id: 1, is_bot: true, first_name: 'Trial', username: 'golden_trial_bot' };
      case 'getUpdates': {
        const offset = Number(b.offset ?? 0);
        this.updates = this.updates.filter((u) => (u.update_id as number) >= offset);
        if (this.updates.length === 0) {
          const ms = Math.min(Number(b.timeout ?? 0), 25) * 1000;
          await new Promise<void>((r) => {
            const t = setTimeout(r, ms);
            this.waiting.push(() => {
              clearTimeout(t);
              r();
            });
          });
        }
        return [...this.updates];
      }
      case 'sendMessage': {
        const rows = (b.reply_markup as { inline_keyboard?: { text: string; callback_data?: string; url?: string }[][] } | undefined)?.inline_keyboard;
        const buttons = rows?.length ? `\n[buttons: ${rows.flat().map((x) => (x.url ? `${x.text} (opens ${x.url})` : x.text)).join(' | ')}]` : '';
        const quoted = b.reply_parameters ? '(quoting his message) ' : '';
        // Words that are a link he can tap (Telegram's text_link) are recorded as "[words](address)": without this the record
        // showed a tappable source as a bare site name, and the judge and the code checks read it as no link (24 Dec 2026).
        let text = String(b.text ?? '');
        const links = (Array.isArray(b.entities) ? (b.entities as { type?: string; offset?: number; length?: number; url?: string }[]) : [])
          .filter((e) => e.type === 'text_link' && typeof e.url === 'string' && Number.isInteger(e.offset) && Number.isInteger(e.length))
          .sort((x, y) => y.offset! - x.offset!);
        for (const e of links) text = `${text.slice(0, e.offset!)}[${text.slice(e.offset!, e.offset! + e.length!)}](${e.url})${text.slice(e.offset! + e.length!)}`;
        const id = this.add('text', `${quoted}${text}${buttons}`);
        for (const x of rows?.flat() ?? []) this.buttons.push({ message: id, label: x.text, data: x.callback_data, url: x.url });
        return { message_id: id };
      }
      case 'editMessageText': {
        // What stood there before was a line that changed under his eyes: a status line.
        const old = this.sent.get(Number(b.message_id));
        // An edit with no buttons of its own takes the old ones off, as in Telegram.
        this.buttons = this.buttons.filter((x) => x.message !== Number(b.message_id));
        const kept = (b.reply_markup as { inline_keyboard?: { text: string; callback_data?: string; url?: string }[][] } | undefined)?.inline_keyboard?.flat() ?? [];
        for (const x of kept) this.buttons.push({ message: Number(b.message_id), label: x.text, data: x.callback_data, url: x.url });
        // Only the buttons came off, the words are the same: he sees one message, not a second one (run 39, chat 62).
        if (old && kept.length === 0 && old.event.text.replace(/\n\[buttons: .*\]$/s, '') === String(b.text ?? '')) return { message_id: Number(b.message_id) };
        if (old) {
          old.event.kind = 'status';
          old.event.removed = true;
          old.event.goneAt = this.now();
        }
        const event: Event = { t: this.now(), who: 'agent', kind: 'text', text: `${String(b.text ?? '')}${kept.length ? `\n[buttons: ${kept.map((x) => x.text).join(' | ')}]` : ''}` };
        this.events.push(event);
        this.sent.set(Number(b.message_id), { id: Number(b.message_id), event });
        this.edited.add(event);
        return { message_id: Number(b.message_id) };
      }
      case 'deleteMessage': {
        const old = this.sent.get(Number(b.message_id));
        if (old) {
          old.event.kind = 'status';
          old.event.removed = true;
          old.event.goneAt = this.now();
        }
        return true;
      }
      case 'setMessageReaction': {
        const id = Number(b.message_id);
        const before = this.reactionOn.get(id);
        if (before) {
          before.removed = true;
          before.goneAt = this.now();
        }
        this.reactionOn.delete(id);
        const emoji = (b.reaction as { emoji?: string }[] | undefined)?.[0]?.emoji;
        const on = this.ownerIndex.get(id);
        if (emoji && on !== undefined) {
          const event: Event = { t: this.now(), who: 'agent', kind: 'reaction', text: emoji, on };
          this.events.push(event);
          this.reactionOn.set(id, event);
        }
        return true;
      }
      case 'sendChatAction':
      case 'sendMessageDraft': {
        // Every "typing" sign is kept with its time (the chat app shows one for about 5 s), so the record says whether the sign stayed up while he waited.
        this.events.push({ t: this.now(), who: 'agent', kind: 'typing', text: method === 'sendChatAction' ? 'typing' : `${PREVIEW}${String(b.text ?? '')}` });
        return true;
      }
      case 'sendPhoto':
      case 'sendDocument':
      case 'sendVoice': {
        const kind = method === 'sendPhoto' ? 'picture' : method === 'sendVoice' ? 'voice' : 'file';
        let saved = '';
        if (upload) {
          const stem = `${String(++this.pictures).padStart(2, '0')}-${upload.name.replace(/[^\w.-]/g, '_')}`;
          // Chats of one run share the folder: a file never takes the place of another chat's (run of 26 Dec: chat 130 wrote over the csv of 175).
          let name = stem;
          for (let i = 2; existsSync(join(this.dir, name)); i++) name = stem.replace(/(\.[^.]*)?$/, (end) => `-${i}${end}`);
          writeFileSync(join(this.dir, name), upload.bytes);
          // What he sees: a picture in the chat, or a file with its name. The recorder's own file name is not part of the chat.
          saved = kind === 'picture' ? 'a picture, shown in the chat' : kind === 'voice' ? 'a voice note' : `a file named ${upload.name}, ${Math.round(upload.bytes.length / 1024)} KB`;
        }
        const caption = b.caption ? ` Caption: ${String(b.caption)}` : '';
        return { message_id: this.add(kind, `${saved}.${caption}`) };
      }
      case 'getFile': {
        const bytes = this.files.get(String(b.file_id ?? ''));
        if (!bytes) throw new Error('file not found');
        return { file_id: b.file_id, file_unique_id: b.file_id, file_size: bytes.length, file_path: String(b.file_id) };
      }
      case 'answerCallbackQuery':
      case 'setMyCommands':
      case 'deleteWebhook':
        return true;
      default:
        this.unknown.add(method);
        return true;
    }
  }
}
