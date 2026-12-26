import { randomInt, timingSafeEqual } from 'node:crypto';
import type { Channel } from './types.js';
import type { Store } from './store.js';

export const MAX_WRONG_CODES = 3;
export const LOCK_MINUTES = 15;

export type PairResult = 'paired' | 'wrong' | 'locked';

/**
 * Law 1: owner only. Until someone proves they sit at the host by typing the
 * code printed on its console, nobody is the owner. After pairing, every other
 * sender is dropped before any model call.
 */
export class Gate {
  private code: string | undefined;

  constructor(
    private store: Store,
    private now: () => Date = () => new Date(),
  ) {}

  isOwner(channel: Channel, senderId: string): boolean {
    return this.store.getOwner(channel) === senderId;
  }

  isPaired(channel: Channel): boolean {
    return this.store.getOwner(channel) !== undefined;
  }

  /** A fresh 6-digit code for this run. Shown on the host console only. */
  newPairingCode(): string {
    this.code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    return this.code;
  }

  isLocked(): boolean {
    const until = this.store.getKv('pair_locked_until');
    return until !== undefined && new Date(until) > this.now();
  }

  tryPair(channel: Channel, senderId: string, attempt: string): PairResult {
    if (this.isPaired(channel) || this.code === undefined) return 'locked';
    if (this.isLocked()) return 'locked';

    const a = Buffer.from(attempt.trim().padEnd(6).slice(0, 6));
    const b = Buffer.from(this.code);
    const ok = attempt.trim().length === 6 && a.length === b.length && timingSafeEqual(a, b);

    if (ok) {
      this.store.setOwner(channel, senderId, this.now());
      this.store.setKv('pair_wrong', '0');
      this.code = undefined;
      return 'paired';
    }

    const wrong = Number(this.store.getKv('pair_wrong') ?? '0') + 1;
    if (wrong >= MAX_WRONG_CODES) {
      const until = new Date(this.now().getTime() + LOCK_MINUTES * 60_000);
      this.store.setKv('pair_locked_until', until.toISOString());
      this.store.setKv('pair_wrong', '0');
      return 'locked';
    }
    this.store.setKv('pair_wrong', String(wrong));
    return 'wrong';
  }
}
