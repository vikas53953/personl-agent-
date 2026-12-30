import type { Button, Channel, ChannelAdapter, InboundFile, InboundMessage, OutboundMessage, Tap } from '../types.js';
import { FileTooBig, LIMITS, declaredKind, plainName } from '../media.js';
import { namedSources } from '../links.js';

const TELEGRAM_API = 'https://api.telegram.org';

/**
 * Where the Bot API is. Always Telegram itself, except for the golden-chat player (tests/golden/play.ts), which runs
 * the whole real bot against a recorder on this same computer. Only a loopback address is ever taken, so no setting
 * can send the bot token to another machine.
 */
/** Marks an upload that must not be sent a second time. */
class NoRetry extends Error {}

/** The wait before the one second try of an upload whose connection dropped. */
const UPLOAD_RETRY_MS = 700;

export function telegramApi(raw: string | undefined): string {
  const v = raw?.trim();
  if (!v) return TELEGRAM_API;
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(v)) throw new Error('AGENT_TELEGRAM_API may only be http://127.0.0.1:<port> (the golden-chat recorder on this computer). Leave it out for the real Telegram.');
  return v;
}
const POLL_SECONDS = 30;
const MAX_MESSAGE = 4096;
/** Telegram bots download files up to 20 MB [unverified]; a bigger one is refused before download. */
export const TELEGRAM_FILE_MAX = 20 * 1024 * 1024;
const DOWNLOAD_MS = 60_000;

interface TgPhotoSize {
  file_id?: string;
  file_size?: number;
}

interface TgDocument {
  file_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

/** Bot API `Voice` and `Audio` [verified for voice: core.telegram.org/bots/api#voice, per the Sprint 3 spec]. */
interface TgSound {
  file_id?: string;
  duration?: number;
  mime_type?: string;
  file_size?: number;
  file_name?: string;
}

interface TgUpdate {
  update_id: number;
  message?: {
    message_id?: number;
    date: number;
    text?: string;
    caption?: string;
    chat: { id: number; type: string };
    from?: { id: number };
    /** Photos sent together as an album come as one message each with the same group id. */
    media_group_id?: string;
    photo?: TgPhotoSize[];
    document?: TgDocument;
    voice?: TgSound;
    audio?: TgSound;
    /** Bot API 7.0+: set on a forwarded message [verified: spec, law 13]. */
    forward_origin?: unknown;
    via_bot?: unknown;
    /** Older forward fields, replaced by forward_origin in Bot API 7.0 [unverified that none still arrive]; read too, to be safe. */
    forward_date?: number;
    forward_from?: unknown;
    forward_from_chat?: unknown;
    forward_sender_name?: string;
    is_automatic_forward?: boolean;
    /** Sprint 6, milestone 3: data a Web App opened from a keyboard button sent back (core.telegram.org/bots/api#webappdata). */
    web_app_data?: { data?: unknown; button_text?: unknown };
    video?: unknown;
    video_note?: unknown;
    sticker?: unknown;
    animation?: unknown;
  };
  callback_query?: {
    id: string;
    from?: { id: number };
    message?: { message_id: number; chat: { id: number; type: string } };
    data?: string;
  };
  /**
   * Bot API 7.0+: a reaction on a message changed (core.telegram.org/bots/api#messagereactionupdated). Sent only when
   * asked for in allowed_updates. [unverified] that a private chat delivers it for a reaction on the bot's own message.
   */
  message_reaction?: TgReactionUpdate;
}

interface TgReactionType {
  type?: string;
  emoji?: string;
}

export interface TgReactionUpdate {
  chat?: { id?: number; type?: string };
  message_id?: number;
  /** Missing when the reaction is anonymous (a channel or a group admin): never the owner then. */
  user?: { id?: number };
  date?: number;
  old_reaction?: TgReactionType[];
  new_reaction?: TgReactionType[];
}

/**
 * S5-F5: his reaction as the app gets it, or undefined when it is not one to pass on: not in a private
 * chat, from no user, or with no message id. Only plain emoji are read; custom and paid ones are left out.
 * Who it is from is checked by the app against the paired owner, as for every message.
 */
export function reactionOf(r: TgReactionUpdate | undefined): InboundMessage | undefined {
  if (!r || r.chat?.type !== 'private' || typeof r.chat.id !== 'number' || typeof r.user?.id !== 'number') return undefined;
  if (typeof r.message_id !== 'number' || r.message_id <= 0) return undefined;
  const emoji = (list: TgReactionType[] | undefined) =>
    (Array.isArray(list) ? list : []).flatMap((x) => (x?.type === 'emoji' && typeof x.emoji === 'string' && x.emoji.length <= 16 ? [x.emoji] : []));
  return {
    channel: 'telegram',
    senderId: String(r.user.id),
    chatId: String(r.chat.id),
    text: '',
    at: typeof r.date === 'number' ? new Date(r.date * 1000) : new Date(),
    reaction: { messageId: String(r.message_id), before: emoji(r.old_reaction), after: emoji(r.new_reaction) },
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

/** `ap:{id}` approves, `cx:{id}` cancels. The id is checked by the app, not here. */
export function parseTapData(data: string | undefined): Tap {
  const m = /^(ap|cx):(.{0,64})$/s.exec(data ?? '');
  // Anything else is passed on as a tap on no card, so the app logs the drop.
  if (!m) return { proposalId: '', choice: 'cancel' };
  return { proposalId: m[2] ?? '', choice: m[1] === 'ap' ? 'approve' : 'cancel' };
}

/**
 * A tap as the app gets it. Approval cards (`ap:` / `cx:`) are read exactly as before. Any other
 * button data (a reminder button, a choice) is passed on as `data` for the app to check;
 * Telegram allows 64 bytes, and longer or odd data is not passed on at all.
 */
export function tapOf(data: string | undefined): Tap {
  const tap = parseTapData(data);
  if (!tap.proposalId && data && !/^(ap|cx):/.test(data) && /^[\w:.-]{1,64}$/.test(data)) tap.data = data;
  return tap;
}

const keyboard = (rows: Button[][]) => rows.filter((r) => r.length > 0).map((r) => r.map((b) => (b.url ? { text: b.label, url: b.url } : { text: b.label, callback_data: b.data })));

/**
 * The reactions this agent uses, all from Telegram's allowed list
 * (core.telegram.org/bots/api#reactiontypeemoji). A wave, a tick and a clock are not on that list.
 */
export const TELEGRAM_REACTIONS: ReadonlySet<string> = new Set([
  '👀', '👍', '✍', '🙏', '🎉', '❤', '👌', '🤗', '🤔', '😢', '🤣', '🫡', '🔥',
  // 13 Dec 2026: a wider choice, so the reaction can follow what he said. All on Telegram's list.
  '😁', '👏', '🤯', '😱', '🤩', '💯', '🏆', '😎', '🤝', '😴', '🤷', '💔', '🤨', '⚡', '😇', '🤓', '👨‍💻', '🥰', '😭', '🙈',
]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What getUpdates asks for. S5-F5: his reactions too, when they are switched on. */
const UPDATES = ['message', 'callback_query'];
const WITH_REACTIONS = [...UPDATES, 'message_reaction'];

export interface TelegramOptions {
  /** S5-F5: his reactions on messages reach the app. Off unless set; on in src/main.ts. */
  reactions?: boolean;
  /** Where the Bot API is (see telegramApi). Left out: Telegram itself. */
  api?: string;
  /**
   * Where reading stood, kept across restarts (src/telegram-position.ts), so an update handed on before a stop is not handed on again
   * after it. That note is also what saved() then waits for, so Telegram never forgets a message while the file is held.
   */
  position?: { get(): number; set(next: number): void };
  /** Resolves true once all the bot has noted is on disk, false when not within `maxMs` (src/aside-db.ts). Left out: each note is written at once. */
  saved?: (maxMs?: number) => Promise<boolean>;
  savedSoon?: (maxMs: number) => Promise<boolean>;
}

/** A line waits this long at most for what was noted before it to be on disk: he does not wait for a held file. */
const SEND_WAIT_MS = 1500;
/** While the file is held, Telegram is asked this often for new messages. */
const HELD_POLL_MS = 1000;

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
  /** The next update to hand on. */
  private offset = 0;
  /** Up to here the updates are on the bot's record on disk, so Telegram may forget them. */
  private ticked = 0;
  private running = false;
  private abort = new AbortController();
  private retryAfter = 1;

  private log: (line: string) => void;
  private opts: TelegramOptions;
  private position: TelegramOptions['position'];
  /** Telegram itself unless the golden-chat player gave a recorder on this computer (see telegramApi). */
  private api: string;

  constructor(
    private token: string,
    log: (line: string) => void = () => {},
    /** Writes a `drop` audit row (S3-V12). Never given the text. */
    private drop: (detail: string) => void = () => {},
    /** Its settings; or, from the golden-chat player's tests, the recorder's address alone. */
    how: TelegramOptions | string = {},
  ) {
    // The token is part of every Telegram URL. Whatever an error carries, it never reaches the log.
    this.log = (line) => log(token ? line.split(token).join('<token>') : line);
    this.opts = typeof how === 'string' ? {} : how;
    this.api = typeof how === 'string' ? how : (how.api ?? TELEGRAM_API);
    this.position = this.opts.position;
  }

  private readonly groupDrops = new Map<string, number>();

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
    this.offset = this.position?.get() ?? 0;
    this.ticked = this.offset;
    void this.loop(onMessage);
  }

  stop(): void {
    this.running = false;
    this.abort.abort();
  }

  /** What was noted before a line goes out is on disk first, so a stop right after it does not send it again. Never long: once the file is held, the lines go on. */
  private noted = async (): Promise<void> => {
    await this.opts.savedSoon?.(SEND_WAIT_MS);
  };

  /** Resolves to the id of the last piece sent; buttons go under that last piece. */
  async send(m: OutboundMessage): Promise<string | undefined> {
    await this.noted();
    const pieces = chunks(m.text);
    // A card must be one message: split in two, its buttons would sit under text that may not show who it goes to.
    const rows = m.buttonRows?.some((r) => r.length > 0) ? m.buttonRows : m.buttons?.length ? [m.buttons] : [];
    if (rows.length > 0 && pieces.length > 1) throw new Error('card too long');
    let id: string | undefined;
    for (const [i, piece] of pieces.entries()) {
      // A message that is exactly the Sources block shows each link as its site name; the tap opens the full link.
      const named = m.sources ? namedSources(piece) : undefined;
      const text = named?.text ?? piece;
      const body: Record<string, unknown> = { chat_id: m.to, text, link_preview_options: { is_disabled: true } };
      if (named) body.entities = named.links.map((l) => ({ type: 'text_link', offset: l.offset, length: l.length, url: l.url }));
      // M2-9: the first piece quotes the message it answers; if that message is gone it is sent plain.
      if (m.replyTo && i === 0 && /^\d{1,15}$/.test(m.replyTo)) body.reply_parameters = { message_id: Number(m.replyTo), allow_sending_without_reply: true };
      if (rows.length > 0 && i === pieces.length - 1) body.reply_markup = { inline_keyboard: keyboard(rows) };
      // S6-V2: one keyboard button that opens the secure login page (KeyboardButton.web_app, private chats only),
      // or that keyboard taken away again (ReplyKeyboardRemove). Never together with buttons under the message.
      else if (m.webApp && /^https:\/\//.test(m.webApp.url) && i === pieces.length - 1) body.reply_markup = { keyboard: [[{ text: m.webApp.label.slice(0, 64), web_app: { url: m.webApp.url } }]], resize_keyboard: true, one_time_keyboard: true, input_field_placeholder: 'Tap the button below' };
      else if (m.removeKeyboard && i === pieces.length - 1) body.reply_markup = { remove_keyboard: true };
      if (m.silent) body.disable_notification = true;
      const sent = (await this.retrying('sendMessage', body)) as { message_id?: number } | undefined;
      if (typeof sent?.message_id === 'number') id = String(sent.message_id);
    }
    return id;
  }

  /**
   * Changes a sent message and takes its buttons away (an empty inline keyboard).
   * A card longer than one piece was sent in several; only its last piece can change,
   * so the last piece of the new text is used.
   */
  async edit(to: string, messageId: string, text: string, buttonRows?: Button[][]): Promise<void> {
    const last = chunks(text).at(-1) ?? text.slice(0, MAX_MESSAGE);
    await this.retrying('editMessageText', {
      chat_id: to,
      message_id: Number(messageId),
      text: last,
      link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: keyboard(buttonRows ?? []) },
    });
  }

  /** Takes one of the bot's own messages out of the chat. */
  async remove(to: string, messageId: string): Promise<void> {
    if (!/^\d{1,15}$/.test(messageId)) return;
    await this.call('deleteMessage', { chat_id: to, message_id: Number(messageId) });
  }

  /** One emoji on the owner's message. Telegram takes only emoji from its own list; anything else is not sent. */
  async react(to: string, messageId: string, emoji: string): Promise<void> {
    if (!TELEGRAM_REACTIONS.has(emoji) || !/^\d{1,15}$/.test(messageId)) return;
    await this.call('setMessageReaction', { chat_id: to, message_id: Number(messageId), reaction: [{ type: 'emoji', emoji }] });
  }

  /** M11: takes the bot's own reaction off a message again (the "seen" eyes, once the answer is there). */
  async unreact(to: string, messageId: string): Promise<void> {
    if (!/^\d{1,15}$/.test(messageId)) return;
    await this.call('setMessageReaction', { chat_id: to, message_id: Number(messageId), reaction: [] });
  }

  /** M11: live writing (core.telegram.org/bots/api#sendmessagedraft, Bot API 9.5). Plain text, private chats only. */
  private noDraft = false;
  async draft(to: string, draftId: number, text: string): Promise<void | false> {
    if (this.noDraft || draftId === 0 || !text.trim() || !/^\d{1,15}$/.test(to)) return false;
    try {
      await this.call('sendMessageDraft', { chat_id: Number(to), draft_id: draftId, text: text.slice(0, 4096) });
    } catch (e) {
      // A server or chat that does not know the method (400, 404): not tried again in this run of the app. The answer goes out the usual way.
      // A busy moment or a network slip (429, 5xx, no answer) switches nothing off.
      if (e instanceof TelegramError && (e.code === 400 || e.code === 404)) this.noDraft = true;
      throw e;
    }
  }

  /** "typing" for 5 seconds or until a message goes out (core.telegram.org/bots/api#sendchataction). */
  async typing(to: string): Promise<void> {
    await this.call('sendChatAction', { chat_id: to, action: 'typing' });
  }

  /** Stops the button's spinner, with a short toast when there is text. */
  async ack(ackId: string, text?: string): Promise<void> {
    await this.call('answerCallbackQuery', text ? { callback_query_id: ackId, text: text.slice(0, 200) } : { callback_query_id: ackId });
  }

  private async retrying(method: string, body: unknown): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.call(method, body);
      } catch (e) {
        // Telegram says how long to wait when messages go out too fast.
        if (!(e instanceof TelegramError) || e.code !== 429 || attempt >= 3) throw e;
        await sleep(Math.min(this.retryAfter, 30) * 1000);
      }
    }
  }

  /**
   * One Telegram message as the app takes it, files not downloaded. `raw` is set only when it has files:
   * it is what revive() needs to make the same message again after a restart.
   */
  private inbound(msg: NonNullable<TgUpdate['message']>): { m: InboundMessage; files: InboundFile[]; text: string } {
    // A caption is read as the text. Photos and documents are passed on undownloaded: the app
    // fetches them only after it has checked the sender and the limits. Anything else
    // without text is passed on marked as such, so the owner is told instead of met with silence.
    const text = msg.text ?? msg.caption ?? '';
    const files = this.filesOf(msg);
    const m: InboundMessage = {
      channel: 'telegram',
      senderId: String(msg.from!.id),
      text,
      at: new Date(msg.date * 1000),
      chatId: String(msg.chat.id),
    };
    if (typeof msg.message_id === 'number' && msg.message_id > 0) m.messageId = String(msg.message_id);
    // M5 law 4: forwarded text or a forwarded caption is someone else's words (the same fields as for a voice note, below).
    if (msg.forward_origin !== undefined || msg.forward_date !== undefined || msg.forward_from !== undefined || msg.forward_from_chat !== undefined || msg.forward_sender_name !== undefined || msg.is_automatic_forward === true || msg.via_bot !== undefined) m.forwarded = true;
    if (files.length > 0) {
      m.files = files;
      m.raw = JSON.stringify([msg]);
    } else if (!text) m.unsupported = true;
    return { m, files, text };
  }

  /**
   * A message with files, made again from what inbound() kept of it: the same words and marks, the files to be fetched afresh.
   * Undefined when the text is not what this adapter wrote. Only private chats, as in the loop.
   */
  revive(raw: string): InboundMessage | undefined {
    let msgs: unknown;
    try {
      msgs = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!Array.isArray(msgs) || msgs.length === 0) return undefined;
    let out: InboundMessage | undefined;
    for (const x of msgs as NonNullable<TgUpdate['message']>[]) {
      if (!x || typeof x !== 'object' || !x.from || !x.chat || x.chat.type !== 'private' || typeof x.date !== 'number') return undefined;
      const { m, files, text } = this.inbound(x);
      if (!out) out = m;
      else {
        out.files = [...(out.files ?? []), ...files];
        if (!out.text) out.text = text;
      }
    }
    if (out) out.raw = raw;
    return out;
  }

  private async loop(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    while (this.running) {
      try {
        // Asking for the next updates makes Telegram forget the ones before them. So that is done only once those are on disk; while
        // the file is held it is asked again from the old place, and what was handed on already is passed over.
        if (this.ticked < this.offset && (!this.opts.saved || (await this.opts.saved(HELD_POLL_MS)))) this.ticked = this.offset;
        const held = this.ticked < this.offset;
        const got = (await this.call('getUpdates', {
          offset: this.ticked,
          timeout: held ? 0 : POLL_SECONDS,
          // Telegram keeps the last list when this is left out, so it names all of them every time.
          allowed_updates: this.opts.reactions ? WITH_REACTIONS : UPDATES,
        })) as TgUpdate[];
        const updates = held ? got.filter((u) => u.update_id >= this.offset) : got;
        // An album is one message per photo; photos of one album in this batch are passed on as one message.
        let album: { group: string; m: InboundMessage } | undefined;
        const flush = () => {
          if (album) onMessage(album.m).catch(() => this.log('a message could not be handled'));
          album = undefined;
        };
        for (const u of updates) {
          this.offset = u.update_id + 1;
          if (u.message_reaction) {
            const r = this.opts.reactions ? reactionOf(u.message_reaction) : undefined;
            if (r) {
              flush();
              onMessage(r).catch(() => this.log('a reaction could not be handled'));
            }
            continue;
          }
          const q = u.callback_query;
          if (q?.from) {
            flush();
            // The app checks the sender and the chat against the owner and logs a drop, before anything else.
            const tap: InboundMessage = {
              channel: 'telegram',
              senderId: String(q.from.id),
              text: '',
              at: new Date(),
              tap: { ...tapOf(q.data), ackId: q.id },
            };
            // Only for the new button families, so an approval tap looks exactly as it always did.
            if (tap.tap!.data !== undefined && q.message && typeof q.message.message_id === 'number') tap.tap!.messageId = String(q.message.message_id);
            if (q.message && q.message.chat.type === 'private') tap.chatId = String(q.message.chat.id);
            onMessage(tap).catch(() => this.log('a button press could not be handled'));
            continue;
          }
          const msg = u.message;
          if (!msg?.from) continue;
          if (msg.chat.type !== 'private') {
            // One row per chat per hour: a busy group must not push everything else out of /log.
            const key = String(msg.chat.id);
            const last = this.groupDrops.get(key) ?? 0;
            if (Date.now() - last >= 3_600_000) {
              if (this.groupDrops.size > 500) this.groupDrops.clear();
              this.groupDrops.set(key, Date.now());
              this.drop(`telegram message from a ${msg.chat.type === 'channel' ? 'channel' : 'group'}`);
            }
            continue;
          }
          // S6-V2: the secure login page's encrypted block. Passed on as data only, never as text (the app checks the sender).
          if (msg.web_app_data) {
            flush();
            const d = msg.web_app_data;
            const wa: InboundMessage = {
              channel: 'telegram',
              senderId: String(msg.from.id),
              chatId: String(msg.chat.id),
              text: '',
              at: new Date(msg.date * 1000),
              webAppData: { data: typeof d.data === 'string' ? d.data.slice(0, 4096) : '', buttonText: typeof d.button_text === 'string' ? d.button_text.slice(0, 200) : '' },
            };
            onMessage(wa).catch(() => this.log('a web app answer could not be handled'));
            continue;
          }
          const { m, files, text } = this.inbound(msg);
          if (album && msg.media_group_id === album.group && album.m.senderId === m.senderId) {
            album.m.files = [...(album.m.files ?? []), ...files];
            if (!album.m.text) album.m.text = text;
            album.m.raw = JSON.stringify([...(JSON.parse(album.m.raw ?? '[]') as unknown[]), msg]);
            continue;
          }
          flush();
          if (msg.media_group_id && files.length > 0) album = { group: msg.media_group_id, m };
          else onMessage(m).catch(() => this.log('a message could not be handled'));
        }
        flush();
        // Kept only after every update of the batch has been handed on, so a stop in between has them delivered again, never lost.
        if (updates.length > 0) this.position?.set(this.offset);
      } catch (e) {
        if (!this.running) return;
        if (e instanceof TelegramError && e.code === 409) {
          this.log('Another copy of this bot is running with the same token, so messages may go to it. Stop the other copy. Trying again in 60 s.');
          await sleep(60_000);
          continue;
        }
        this.log(`telegram poll failed at ${new Date().toISOString()}, retrying in 5 s: ${e instanceof Error ? e.message : String(e)}`);
        await sleep(5000);
      }
    }
  }

  /** The photo, document or other media of a message, not downloaded. */
  private filesOf(msg: NonNullable<TgUpdate['message']>): InboundFile[] {
    const sound = this.soundOf(msg);
    if (sound) return [sound];
    // An animation also carries a document field; it is not a document to read.
    if (msg.voice || msg.audio || msg.video || msg.video_note || msg.sticker || msg.animation) return [{ kind: 'other' }];
    const out: InboundFile[] = [];
    const sizes = (msg.photo ?? []).filter((p) => typeof p.file_id === 'string' && p.file_id);
    if (sizes.length > 0) {
      // Telegram lists the sizes small to large. The largest that fits the limit is taken.
      const p = sizes.filter((s) => (s.file_size ?? 0) <= LIMITS.image).at(-1) ?? sizes.at(-1)!;
      const f: InboundFile = { kind: 'image', mediaType: 'image/jpeg', download: (max, signal) => this.download(p.file_id!, max, signal) };
      if (typeof p.file_size === 'number') f.size = p.file_size;
      out.push(f);
    }
    const d = msg.document;
    if (d && typeof d.file_id === 'string' && d.file_id) {
      const f: InboundFile = { kind: declaredKind(d.mime_type, d.file_name), download: (max, signal) => this.download(d.file_id!, max, signal) };
      if (d.mime_type) f.mediaType = d.mime_type;
      if (d.file_name) f.name = d.file_name;
      if (typeof d.file_size === 'number') f.size = d.file_size;
      out.push(f);
    }
    return out;
  }

  /**
   * S3 section V: a voice note (`voice`) or a sound file (`audio`), not downloaded. Its
   * reported length and size are checked by the app first; `forwarded` is law 13.
   */
  private soundOf(msg: NonNullable<TgUpdate['message']>): InboundFile | undefined {
    const kind = msg.voice ? 'voice' : msg.audio ? 'audio' : undefined;
    const v = msg.voice ?? msg.audio;
    if (!kind || !v || typeof v.file_id !== 'string' || !v.file_id) return undefined;
    const id = v.file_id;
    const forwarded =
      msg.forward_origin !== undefined ||
      msg.forward_date !== undefined ||
      msg.forward_from !== undefined ||
      msg.forward_from_chat !== undefined ||
      msg.forward_sender_name !== undefined ||
      msg.is_automatic_forward === true ||
      // Sent through an inline bot: not his own recording.
      msg.via_bot !== undefined;
    const f: InboundFile = { kind, forwarded, download: (max, signal) => this.download(id, max, signal) };
    if (typeof v.duration === 'number') f.duration = v.duration;
    if (typeof v.file_size === 'number') f.size = v.file_size;
    if (typeof v.mime_type === 'string') f.mediaType = v.mime_type;
    if (typeof v.file_name === 'string') f.name = v.file_name;
    return f;
  }

  /**
   * S3-T1: one voice note, uploaded as multipart with Node's own FormData. The bytes are
   * not kept. Errors carry Telegram's text only, never the address with the token.
   */
  async sendVoice(to: string, ogg: Uint8Array): Promise<void> {
    await this.noted();
    const form = new FormData();
    form.append('chat_id', to);
    // Telegram shows a voice bubble only for Ogg Opus. Anything else (a WAV from the cloud voice
    // when no converter is installed) goes as a sound file he taps to play.
    const isOgg = ogg.length > 4 && ogg[0] === 0x4f && ogg[1] === 0x67 && ogg[2] === 0x67 && ogg[3] === 0x53;
    const method = isOgg ? 'sendVoice' : 'sendDocument';
    if (isOgg) form.append('voice', new Blob([new Uint8Array(ogg)], { type: 'audio/ogg' }), 'voice.ogg');
    else form.append('document', new Blob([new Uint8Array(ogg)], { type: 'audio/wav' }), 'answer.wav');
    let json: TgReply;
    try {
      const res = await fetch(`${this.api}/bot${this.token}/${method}`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(DOWNLOAD_MS)]),
      });
      json = (await res.json()) as TgReply;
    } catch {
      throw new Error('telegram sendVoice failed');
    }
    if (!json.ok) throw new TelegramError(`telegram sendVoice: ${json.description ?? 'failed'}`, json.error_code);
  }

  /** Hands: one picture, uploaded as multipart. A picture Telegram will not show as a photo (too tall, too big) goes as a file instead. */
  async sendPhoto(to: string, image: Uint8Array, caption?: string, _channel?: Channel, replyTo?: string): Promise<string | undefined> {
    const jpeg = image.length > 2 && image[0] === 0xff && image[1] === 0xd8;
    const type = jpeg ? 'image/jpeg' : 'image/png';
    const name = jpeg ? 'picture.jpg' : 'picture.png';
    try {
      return await this.upload('sendPhoto', 'photo', to, new Blob([new Uint8Array(image)], { type }), name, caption, replyTo);
    } catch (e) {
      if (!(e instanceof TelegramError) || e.code !== 400) throw e;
      return this.upload('sendDocument', 'document', to, new Blob([new Uint8Array(image)], { type }), name, caption, replyTo);
    }
  }

  /**
   * Hands: one file he can open or save. The name is reduced to plain characters: letters and digits of any
   * script (LB4), never a path part, a control or direction-override character, or a name Windows keeps for a device.
   */
  async sendFile(to: string, name: string, bytes: Uint8Array, caption?: string, _channel?: Channel, replyTo?: string): Promise<string | undefined> {
    const plain = plainName(name).replace(/^\.+/, '').slice(0, 80) || 'file.txt';
    const safe = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(plain) ? `_${plain.length >= 80 ? plain.slice(1) : plain}` : plain;
    // A PDF is named as one, so the phone shows and opens it as a PDF.
    const type = /\.pdf$/i.test(safe) ? 'application/pdf' : 'application/octet-stream';
    return this.upload('sendDocument', 'document', to, new Blob([new Uint8Array(bytes)], { type }), safe, caption, replyTo);
  }

  /** One multipart upload. Errors carry Telegram's text only, never the address with the token. */
  private async upload(method: string, field: string, to: string, blob: Blob, name: string, caption?: string, replyTo?: string): Promise<string | undefined> {
    await this.noted();
    let json: TgReply | undefined;
    // A connection that dropped is tried once more: a picture that took a minute to make is not lost to one failed send.
    for (let attempt = 0; attempt < 2 && !json; attempt++) {
      const form = new FormData();
      form.append('chat_id', to);
      if (caption) form.append('caption', caption.slice(0, 1000));
      // S4-T1: a picture or file quotes the message it answers, as a text does (see send); if that message is gone it is sent plain.
      if (replyTo && /^\d{1,15}$/.test(replyTo)) form.append('reply_parameters', JSON.stringify({ message_id: Number(replyTo), allow_sending_without_reply: true }));
      form.append(field, blob, name);
      try {
        const res = await fetch(`${this.api}/bot${this.token}/${method}`, {
          method: 'POST',
          body: form,
          signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(DOWNLOAD_MS)]),
        });
        try {
          json = (await res.json()) as TgReply;
        } catch {
          // An answer came but could not be read: the upload may have gone through, so it is not sent again.
          throw new NoRetry();
        }
      } catch (e) {
        // Only a connection that failed is tried again. After a timeout the chat app may already hold the picture.
        const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
        if (attempt === 1 || e instanceof NoRetry || timedOut || this.abort.signal.aborted) throw new Error(`telegram ${method} failed`);
        await new Promise((r) => setTimeout(r, UPLOAD_RETRY_MS));
      }
    }
    if (!json) throw new Error(`telegram ${method} failed`);
    if (!json.ok) throw new TelegramError(`telegram ${method}: ${json.description ?? 'failed'}`, json.error_code);
    const id = (json.result as { message_id?: unknown } | undefined)?.message_id;
    return typeof id === 'number' ? String(id) : undefined;
  }

  /**
   * Fetches a file into memory, never past max bytes. The download address holds the bot
   * token, so no error from here carries it: every failure is one fixed phrase.
   */
  private async download(fileId: string, max: number, signal?: AbortSignal): Promise<Uint8Array> {
    const limit = Math.min(max, TELEGRAM_FILE_MAX);
    const failed = () => new Error('telegram file download failed');
    let info: { file_path?: unknown; file_size?: unknown };
    try {
      info = (await this.call('getFile', { file_id: fileId })) as typeof info;
    } catch {
      throw failed();
    }
    if (typeof info?.file_size === 'number' && info.file_size > limit) throw new FileTooBig();
    const path = typeof info?.file_path === 'string' ? info.file_path : '';
    if (!/^[\w\-./]{1,256}$/.test(path) || path.includes('..')) throw failed();
    const signals = [this.abort.signal, AbortSignal.timeout(DOWNLOAD_MS), ...(signal ? [signal] : [])];
    try {
      const res = await fetch(`${this.api}/file/bot${this.token}/${path}`, { signal: AbortSignal.any(signals) });
      if (!res.ok || !res.body) throw failed();
      if (Number(res.headers.get('content-length') ?? 0) > limit) {
        await res.body.cancel().catch(() => undefined);
        throw new FileTooBig();
      }
      const parts: Uint8Array[] = [];
      let total = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel().catch(() => undefined);
          throw new FileTooBig();
        }
        parts.push(value);
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.byteLength;
      }
      return out;
    } catch (e) {
      if (e instanceof FileTooBig) throw e;
      throw failed();
    }
  }

  private async call(method: string, body: unknown): Promise<unknown> {
    const res = await fetch(`${this.api}/bot${this.token}/${method}`, {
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
