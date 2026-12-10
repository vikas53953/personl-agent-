/**
 * The thin wall between the agent and whatever carries iMessage (Sprint 3, section I).
 * No real backend exists yet: the route (imsg on a Mac, or a hosted relay) waits for the
 * owner's choice (rows I9 to I12, ROUTE). The unit tests drive a fake that implements this.
 */

/** One message as the backend delivered it, cut down to what the adapter decides on. */
export interface IMessageRaw {
  /** Who sent it: an E.164 phone number or an email address, as the backend gives it. */
  handle: string;
  chatKind: 'direct' | 'group';
  /** Sent by the agent's own account (an echo of our own send, or typed on that Mac). */
  fromMe: boolean;
  text?: string;
  /** A photo, voice note or other file. Never downloaded here (I12 waits for the route). */
  media?: 'image' | 'voice' | 'other';
  at: Date;
}

export interface IMessageBackend {
  /**
   * Starts receiving. Rejects when it cannot start. `onClose` (spec gap: not in the spec's
   * interface) is called when a started backend drops, so the adapter can say so and retry.
   */
  start(onRaw: (r: IMessageRaw) => void, onClose?: () => void): Promise<void>;
  /** Sends plain text to one handle. Resolves to the sent message's id when there is one. */
  sendText(handle: string, text: string): Promise<string | undefined>;
  stop(): void;
}

/** IMESSAGE_ROUTE values the spec allows (S3-I2). Neither backend is built yet. */
export const IMESSAGE_ROUTES = ['imsg', 'photon'] as const;
export type IMessageRoute = (typeof IMESSAGE_ROUTES)[number];

/** IMESSAGE_ENABLED=1 and a known IMESSAGE_ROUTE, or undefined: iMessage stays off. */
export function imessageRoute(env: NodeJS.ProcessEnv = process.env): IMessageRoute | undefined {
  if (env.IMESSAGE_ENABLED?.trim() !== '1') return undefined;
  const r = env.IMESSAGE_ROUTE?.trim().toLowerCase();
  return (IMESSAGE_ROUTES as readonly string[]).includes(r ?? '') ? (r as IMessageRoute) : undefined;
}
