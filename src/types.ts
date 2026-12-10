export type Channel = 'telegram' | 'whatsapp' | 'imessage';

export interface InboundMessage {
  channel: Channel;
  senderId: string;
  text: string;
  at: Date;
  /** True for a message with no text in it (photo, voice note, sticker). */
  unsupported?: boolean;
}

export interface OutboundMessage {
  channel: Channel;
  to: string;
  text: string;
}

/** One per chat app. All app-specific rules stay inside the adapter. */
export interface ChannelAdapter {
  readonly channel: Channel;
  start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void>;
  send(m: OutboundMessage): Promise<void>;
  stop(): void;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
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
  /** Extra system text for this turn only, such as the current time. */
  note?: string;
  /** Aborting it must stop the model call. */
  signal?: AbortSignal;
}

/** The model behind the agent. The real one calls Claude. */
export interface Brain {
  reply(history: ChatTurn[], opts?: BrainOptions): Promise<BrainReply>;
}

export interface WebResult {
  text: string;
  costUsd?: number;
}

/** Looks things up on the open web. It is given the search words and nothing private. */
export interface WebReader {
  search(query: string, signal?: AbortSignal): Promise<WebResult>;
}

export type AuditKind = 'drop' | 'pair' | 'model' | 'send' | 'error' | 'stop' | 'budget' | 'job' | 'command' | 'memory' | 'web' | 'mail';
