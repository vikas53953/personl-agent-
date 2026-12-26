import { createHash } from 'node:crypto';
import type { Store } from './store.js';

/** A stored reading position older than this is not used: Telegram starts its numbers afresh after a week of quiet. */
const POSITION_MAX_MS = 24 * 3_600_000;
const POSITION_KEY = 'telegram_position';

/**
 * Where Telegram reading stood, with the time it was noted. `bot` names the bot (its token, never kept: only a short
 * fingerprint of it is), so a position noted for one bot is never used for another.
 */
export function telegramPosition(store: Store, now: () => Date = () => new Date(), bot = ''): { get(): number; set(next: number): void } {
  const key = bot ? `${POSITION_KEY}:${createHash('sha256').update(bot).digest('hex').slice(0, 12)}` : POSITION_KEY;
  return {
    get() {
      try {
        const v = JSON.parse(store.getKv(key) ?? 'null') as { next?: unknown; at?: unknown } | null;
        if (!v || typeof v.next !== 'number' || !Number.isSafeInteger(v.next) || v.next < 0 || typeof v.at !== 'number') return 0;
        const age = now().getTime() - v.at;
        return age >= 0 && age <= POSITION_MAX_MS ? v.next : 0;
      } catch {
        return 0;
      }
    },
    set(next: number) {
      try {
        store.setKv(key, JSON.stringify({ next, at: now().getTime() }));
      } catch {
        // A busy store: the message was handed on, and its id still keeps it from being answered twice.
      }
    },
  };
}
