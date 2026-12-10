export type Channel = 'telegram' | 'whatsapp' | 'imessage';

export interface InboundMessage {
  channel: Channel;
  senderId: string;
  text: string;
  at: Date;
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
}

/** The model behind the agent. The real one calls Claude. */
export interface Brain {
  reply(history: ChatTurn[]): Promise<BrainReply>;
}

export type AuditKind = 'drop' | 'pair' | 'model' | 'send' | 'error';
