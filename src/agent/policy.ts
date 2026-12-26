import type { Store } from '../store.js';
import type { BrainReply } from '../types.js';
import { dayKey } from '../time.js';

export const DEFAULT_CAP_USD = 2;

// Used only when the brain does not report a cost itself. US dollars per million tokens.
const EST_INPUT_PER_M = 4;
const EST_OUTPUT_PER_M = 20;

export function costOf(reply: BrainReply): number {
  if (typeof reply.costUsd === 'number' && Number.isFinite(reply.costUsd) && reply.costUsd >= 0) return reply.costUsd;
  return (reply.inputTokens * EST_INPUT_PER_M + reply.outputTokens * EST_OUTPUT_PER_M) / 1_000_000;
}

/**
 * Daily spend cap. The day is the owner's local day. On a Claude plan the
 * figure is the cost Claude Code reports for the run, an estimate and not a bill.
 */
export class Budget {
  constructor(
    private store: Store,
    private tz: string,
    private now: () => Date,
  ) {}

  private day(): string {
    return dayKey(this.now(), this.tz);
  }

  cap(): number {
    const v = Number(this.store.getKv('budget_cap_usd'));
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_CAP_USD;
  }

  setCap(usd: number): void {
    this.store.setKv('budget_cap_usd', String(usd));
    // A changed cap can be reached again today, and the owner must be told again.
    this.store.setKv(`budget_told:${this.day()}`, '');
  }

  spent(): number {
    const v = Number(this.store.getKv(`spend:${this.day()}`) ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  add(usd: number): void {
    // One run can never count for more than this, so a wild figure cannot overflow the total.
    const safe = typeof usd === 'number' && Number.isFinite(usd) && usd > 0 ? Math.min(usd, 1000) : 0;
    this.store.setKv(`spend:${this.day()}`, String(this.spent() + safe));
  }

  reached(): boolean {
    return this.spent() >= this.cap();
  }

  /** True the first time it is asked on a day, false after. */
  tellOnce(): boolean {
    const key = `budget_told:${this.day()}`;
    if (this.store.getKv(key)) return false;
    this.store.setKv(key, '1');
    return true;
  }
}
