export type Channel = 'telegram' | 'whatsapp' | 'imessage';

export interface InboundMessage {
  channel: Channel;
  senderId: string;
  text: string;
  at: Date;
  /** True for a message with no text in it (photo, voice note, sticker). */
  unsupported?: boolean;
  /** A tap on a card button. The text is then empty. */
  tap?: Tap;
  /** The chat the message or tap came from, when the adapter knows it. For Telegram a private chat has the sender's id. */
  chatId?: string;
  /** The chat app's id of this message, when it has one. Used to react to it. */
  messageId?: string;
  /** M11: the ids of his earlier lines that were read together with this one as one turn. */
  joinedIds?: string[];
  /** Photos and documents (Sprint 2, P rows). Bytes stay in memory for the one turn (law 12). */
  attachments?: Attachment[];
  /**
   * Photos and documents not fetched yet. The app checks the sender and the limits first and
   * only then calls download(), so a stranger's file or a refused one is never fetched.
   */
  files?: InboundFile[];
  /** M5 law 4: the chat app marks the message as forwarded, so its text or caption is not the owner's own words. */
  forwarded?: boolean;
  /** Set by an adapter for a message with files: what its revive() needs to make the message again after a restart (src/work.ts). */
  raw?: string;
  /** Set by the app on a message whose work was cut off by a restart and is carried on now (src/work.ts). */
  resumed?: { rowIn: boolean; tries: number; cutAt?: Date };
  /** Made by the app from his tap on a choice button: it is his answer, and never waits to be merged with what he types next. */
  viaTap?: boolean;
  /**
   * Sprint 5 (S5-F5): not a message but his reaction on one, as it changed. The text is then empty.
   * The app reads it only for the lines it sent on its own; it is never a message, a run, a tool or a card.
   */
  reaction?: Reaction;
  /**
   * Sprint 6, milestone 3 (S6-V2): the data a page opened from a `web_app` keyboard button sent back (Telegram's
   * `web_app_data` service message). Only the secure login page sends it: an encrypted block. Never a message: it
   * goes to the login desk only, and is never kept in the chat, shown to a brain or written to the audit.
   */
  webAppData?: { data: string; buttonText: string };
}

export interface Reaction {
  /** The id of the message the reaction is on. */
  messageId: string;
  /** The emoji on it before and after the change. Custom and paid reactions are left out. */
  before: string[];
  after: string[];
}

export interface InboundFile {
  /**
   * What the chat app says it is. The app checks the bytes itself. 'voice' is a recorded voice
   * note, 'audio' an uploaded sound file (Sprint 3, V rows). 'other' is video, sticker and the like.
   */
  kind: Attachment['kind'] | 'office' | 'voice' | 'audio' | 'other';
  mediaType?: string;
  name?: string;
  /** The size the chat app reports, when it does. Checked before download. */
  size?: number;
  /** Voice and audio: the length in seconds the chat app reports. Checked before download. */
  duration?: number;
  /** Voice and audio: the chat app marks it as forwarded from someone else (S3 law 13). */
  forwarded?: boolean;
  /** Fetches the bytes, and fails with FileTooBig past max bytes. Its errors never carry a URL. */
  download?(max: number, signal?: AbortSignal): Promise<Uint8Array>;
}

export interface Tap {
  /** As the button carried it. The app checks it; the adapter does not trust it. */
  proposalId: string;
  choice: 'approve' | 'cancel';
  /** What the adapter needs to answer the tap (Telegram callback_query id). */
  ackId?: string;
  /**
   * The button's own data when it is not an approval card's (`ap:` / `cx:`): a reminder
   * button or a choice. Then proposalId is empty. The app checks it; nothing here is trusted.
   */
  data?: string;
  /** The id of the message the button sits under, when the chat app gives it. */
  messageId?: string;
}

export interface Attachment {
  kind: 'image' | 'pdf' | 'text';
  /** A Word, Excel or PowerPoint file whose words were taken out: `bytes` is that text. */
  office?: 'Word' | 'Excel' | 'PowerPoint';
  mediaType: string;
  name?: string;
  bytes: Uint8Array;
}

export interface Button {
  label: string;
  data: string;
  /** A button that opens this https address instead of sending a tap. Only the app sets it, never the model. */
  url?: string;
}

export interface OutboundMessage {
  channel: Channel;
  to: string;
  text: string;
  /** One row of buttons under the message. An adapter without buttons ignores them. */
  buttons?: Button[];
  /** Several rows of buttons. When given, it is used instead of `buttons`. */
  buttonRows?: Button[][];
  /** The id of the owner's message this answers, shown as a quote. An adapter without quotes ignores it. */
  replyTo?: string;
  /** The text is the app's own Sources block under a web answer. Only then may an adapter show its links as site names. */
  sources?: boolean;
  /** Sent without a sound on his phone (the live status line). An adapter without that ignores it. */
  silent?: boolean;
  /**
   * Sprint 6, milestone 3 (S6-V2): one keyboard button under the chat's text field that opens this https page as a
   * Telegram Web App (a reply keyboard with one `web_app` button; private chats only). Only Telegram has it.
   */
  webApp?: { label: string; url: string };
  /** Takes the keyboard of `webApp` away again (Telegram's ReplyKeyboardRemove). */
  removeKeyboard?: boolean;
}

/** One per chat app. All app-specific rules stay inside the adapter. */
export interface ChannelAdapter {
  readonly channel: Channel;
  start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void>;
  /** Resolves to the id of the sent message (the last piece when it was cut), when the app has one. */
  send(m: OutboundMessage): Promise<string | undefined>;
  /** Changes a sent message's text and removes its buttons, or sets the given rows of buttons instead. */
  edit?(to: string, messageId: string, text: string, buttonRows?: Button[][]): Promise<void>;
  /** Takes a sent message of the app's own out of the chat (the live status line, once the answer is there). */
  remove?(to: string, messageId: string): Promise<void>;
  /** Sends a voice note (Ogg Opus bytes). Only Telegram has it; the bytes are not kept (S3-T6). */
  sendVoice?(to: string, ogg: Uint8Array): Promise<void>;
  /**
   * Hands: sends a picture (PNG or JPEG bytes) with an optional caption. Resolves to the sent message's id when there is one.
   * `replyTo` is the id of the owner's message it answers, shown as a quote. An adapter without quotes ignores it.
   */
  sendPhoto?(to: string, image: Uint8Array, caption?: string, channel?: Channel, replyTo?: string): Promise<string | undefined>;
  /** Hands: sends a file he can open or save, with an optional caption, and `replyTo` as for a picture. */
  sendFile?(to: string, name: string, bytes: Uint8Array, caption?: string, channel?: Channel, replyTo?: string): Promise<string | undefined>;
  /** Answers a tap so the button stops spinning, with an optional short toast. */
  ack?(ackId: string, text?: string): Promise<void>;
  /** Puts one emoji reaction on the owner's message. Best effort: a failure is never an error for the turn. */
  react?(to: string, messageId: string, emoji: string, channel?: Channel): Promise<void>;
  /** M11: takes the app's own reaction off the owner's message again. Best effort. */
  unreact?(to: string, messageId: string, channel?: Channel): Promise<void>;
  /**
   * M11, live writing: shows `text` as a message still being written (Telegram's sendMessageDraft, private chats).
   * The same `draftId` (not 0) changes the same bubble. It is not a message: the answer is still sent the usual way.
   * `false`: this chat app does not take previews, nothing was shown.
   */
  draft?(to: string, draftId: number, text: string, channel?: Channel): Promise<void | false>;
  /** Makes a message with files again from its `raw`, after a restart. Undefined: this message cannot be made again. */
  revive?(raw: string, channel?: Channel): InboundMessage | undefined;
  /** Shows "typing" for a few seconds. The app repeats it while it works. */
  typing?(to: string, channel?: Channel): Promise<void>;
  stop(): void;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  /** Written from text the owner did not type (S2 law 4). Present only when true. */
  tainted?: boolean;
}

export interface BrainReply {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** What the run cost, when the brain reports it. */
  costUsd?: number;
}

export interface BrainOptions {
  /** The note is one question of the app's own about his lines: the answer goes to the app, never to him. */
  check?: boolean;
  /** Extra system text for this turn only, such as the current time. */
  note?: string;
  /** Aborting it must stop the model call. */
  signal?: AbortSignal;
  /** Photos and files sent with the owner's last message. In memory for this turn only (S2 law 12). */
  attachments?: Attachment[];
  /** A text-only call that needs longer than usual (the morning dashboard writes a whole page). A brain may ignore it. */
  timeoutMs?: number;
}

/** The model behind the agent. The real one calls Claude. */
export interface Brain {
  reply(history: ChatTurn[], opts?: BrainOptions): Promise<BrainReply>;
}

export interface WebResult {
  text: string;
  costUsd?: number;
  /** For the log: the reader's steps and when each began, in ms. Tool names of Claude Code only, never search words or page text. */
  trace?: string;
}

/** Looks things up on the open web. It is given the search words and nothing private. */
export interface WebReader {
  search(query: string, signal?: AbortSignal): Promise<WebResult>;
}

export type AuditKind = 'drop' | 'pair' | 'model' | 'send' | 'error' | 'stop' | 'job' | 'command' | 'memory' | 'web' | 'mail' | 'approval' | 'voice' | 'errand' | 'login' | 'app' | 'skill';
