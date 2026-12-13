import type { InboundMessage } from './types.js';

/** Button data of a choice: `ch:{token}:{index}`. */
export const CHOICE_DATA = /^ch:/;

/**
 * Answers offered as buttons under a question ([[CHOICES ...]]). A tap is handled exactly as
 * if the owner had typed the answer. Only ever made from a reply that saw his own words only.
 */
export class Choices {
  /** A tap on a choice button. The caller has already checked that it is the owner in his private chat. `ack` answers the tap once. */
  async tap(_m: InboundMessage, ack: (text?: string) => Promise<void>): Promise<void> {
    await ack();
  }
}
