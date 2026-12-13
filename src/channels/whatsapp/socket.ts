/**
 * The thin wall between the agent and the WhatsApp library (Sprint 2, W rows).
 * Only `baileys-socket.ts` talks to Baileys; everything else, and every unit test,
 * sees these types. The fake in tests/unit/whatsapp-fake.ts implements them too.
 */

/** One message as WhatsApp delivered it, cut down to what the adapter decides on. */
export interface WaRawMessage {
  /**
   * The chat it came from: a person's phone id (`...@s.whatsapp.net`), a person's LID
   * (`...@lid`), a group (`...@g.us`), `status@broadcast`, a broadcast list or a channel
   * (`...@newsletter`).
   */
  chat: string;
  /** The same person's other id (LID for a phone id, or the other way round), when WhatsApp gave it. */
  chatAlt?: string;
  /** Written by the spare number itself: on the spare phone, or an echo of our own send. */
  fromMe: boolean;
  /** The words of a text message, or a photo's caption. */
  text?: string;
  /** A photo, PDF or other file, voice note, video or sticker. Never downloaded here. */
  media?: 'image' | 'document' | 'other';
  /** Law 4: WhatsApp marks the message as forwarded, so its words are not the sender's own. */
  forwarded?: boolean;
  at: Date;
}

/** Why the link dropped. */
export type WaClose =
  /** The phone removed the device, or we logged out. The session is dead. */
  | 'loggedOut'
  /** WhatsApp asks for a fresh connection, as it does right after a link. */
  | 'restart'
  /** Another program opened the same session. */
  | 'replaced'
  /** The network or the server dropped it. Worth trying again. */
  | 'other';

export interface WaEvents {
  open(): void;
  close(why: WaClose): void;
  message(m: WaRawMessage): void;
  /** Someone rang the spare number. The call is never answered and never rejected (law 11). */
  call(): void;
  /** The socket is up and waiting for a phone to link it: a pairing code can be asked for now. */
  readyToLink(): void;
}

export interface WaSocket {
  /** The 8-character code to type on the spare phone. `digits` is the spare number, country code first. */
  requestPairingCode(digits: string): Promise<string>;
  /** Sends plain text. Resolves to the sent message's id when WhatsApp gives one. */
  sendText(jid: string, text: string): Promise<string | undefined>;
  /** Removes this linked device from the spare phone's account. */
  logout(): Promise<void>;
  /** Closes the connection without logging out. */
  end(): void;
}

export interface WaBackend {
  /** True when the session folder holds a finished link. Must not load the library. */
  linked(dir: string): boolean;
  /** Opens one connection with the session in `dir`. A closed socket is not reused. */
  connect(dir: string, events: WaEvents): Promise<WaSocket>;
}

/** Thrown by a backend whose library is not installed. */
export class WaMissing extends Error {
  constructor() {
    super('the WhatsApp library is not installed');
    this.name = 'WaMissing';
  }
}
