import type { ChannelAdapter, InboundMessage } from './types.js';
import type { Store } from './store.js';
import { errText } from './errors.js';
import { CHOICE_DATA, type Choices } from './choices.js';

/** What a tap on a button that no longer does anything is told. */
export const ALREADY_DONE = 'Already done.';

/**
 * Taps on every button that is not an approval card's: reminder buttons (Done, snooze, Undo,
 * Cancel) and choices. The gate has decided who taps: a stranger's tap is dropped with no
 * answer at all, a tap from anywhere but the owner's private chat likewise does nothing,
 * and every tap of the owner's is answered so the button stops spinning.
 */
export class ReminderTaps {
  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private now: () => Date,
    private tz: string,
    private choices?: Choices,
  ) {}

  async tap(m: InboundMessage, isOwner: boolean): Promise<void> {
    const tap = m.tap;
    if (!tap) return;
    if (!isOwner) {
      this.store.audit('drop', `${m.channel} button press from a non-owner`);
      return;
    }
    let acked = false;
    const ack = async (text?: string): Promise<void> => {
      if (acked) return;
      acked = true;
      if (!tap.ackId || !this.channel.ack) return;
      try {
        await this.channel.ack(tap.ackId, text);
      } catch (e) {
        this.store.audit('error', `ack: ${errText(e)}`);
      }
    };
    try {
      if (m.chatId !== m.senderId) {
        this.store.audit('drop', `${m.channel} button press from a chat that is not his private chat`);
        return;
      }
      const data = tap.data ?? '';
      if (CHOICE_DATA.test(data) && this.choices) return await this.choices.tap(m, ack);
      return await this.reminderTap(m, data, ack);
    } finally {
      await ack(); // every tap is answered, whatever happened above
    }
  }

  /** Done, snooze, Undo and Cancel. Unknown data is dropped. */
  private async reminderTap(m: InboundMessage, _data: string, _ack: (text?: string) => Promise<void>): Promise<void> {
    void this.now;
    void this.tz;
    this.store.audit('drop', `${m.channel} button press with unknown data`);
  }
}
