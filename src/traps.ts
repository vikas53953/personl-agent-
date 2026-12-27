import type { Store } from './store.js';

/**
 * Traps (goal page v10: C4 and G16). "Nifty 24,000 tode to batana": he names a level, the app
 * watches the price and tells him the moment it is crossed. Everything he did not set a trap for waits.
 *
 * This file is the engine only. It knows nothing about where prices come from: a PriceFeed is handed
 * in, and which feed that is remains the owner's choice. A check is plain code, no model call, so it
 * can run on every scheduler tick and the alert can go out inside a minute. The words of the alert are
 * written when the trap is set (by the brain, from his own message, in his language); the engine only
 * adds the price and time it saw.
 *
 * A trap tells him once and is then spent. Nothing here sends on its own account: tick() hands the
 * alerts to the caller, and what counts as a trap "gone blind" being worth a message is the caller's
 * matter too.
 */

export const TRAP_LIMITS = {
  /** Armed at one time. */
  armed: 20,
  symbol: 40,
  said: 200,
  line: 200,
  /** A quote older than this comes from a closed market or a page that runs behind: said when a trap is set. */
  freshMs: 3 * 60_000,
  /** Reads failing for this long while armed and its market open: the trap is blind. */
  blindMs: 5 * 60_000,
  /**
   * With no look at the seconds for longer than this (the PC slept, or only the plain price came through), what was traded
   * meanwhile is not looked up: it would be old news. Under the 1,000 seconds one read of the feed can hold.
   */
  lookBackMs: 15 * 60_000,
  /** Spent traps are kept this long, for the daily summary. */
  keepMs: 7 * 86_400_000,
} as const;

export type TrapSide = 'above' | 'below';

export interface Trap {
  id: number;
  /** As the feed names it, for example "NIFTY 50" or "BTCUSDT". */
  symbol: string;
  level: number;
  /** Which way the level has to be crossed. Left open ("breaks 24,000") it is set from the first quote. */
  side?: TrapSide;
  /** His own words when he set it. */
  said: string;
  /** The line he gets when it fires, written when the trap was set. */
  line: string;
  created: number;
  state: 'armed' | 'fired';
  /** The last usable quote. */
  lastPrice?: number;
  lastAt?: number;
  /** Up to which second the trades between two reads have been looked at, by the EXCHANGE's clock. Only for feeds that give them. */
  seen?: number;
  /** Where `seen` started: the exchange's second at which the alert was armed. For reading back in a test run. */
  armedFrom?: number;
  /** When `seen` was last moved, by the app's clock. */
  seenAt?: number;
  /** When checking last worked, by the app's clock. */
  lastOkAt?: number;
  /** Since when every read has failed, by the app's clock. Unset while reads work. */
  failSince?: number;
  firedAt?: number;
  firedPrice?: number;
}

export interface Quote {
  price: number;
  /** When the exchange or feed says this price was true. */
  at: Date;
  /** Where the feed has it: the highest and lowest trade of each second since `since` (only the newest second without it), oldest first, by the exchange's clock. */
  recent?: { at: number; high: number; low: number }[];
  /** Who gave this price, and a page anyone can open that shows the same thing. */
  from?: { name: string; page: string };
}

export interface PriceFeed {
  name: string;
  /** Throws when the symbol is unknown or the feed cannot be read. */
  quote(symbol: string, signal?: AbortSignal, since?: number): Promise<Quote>;
  /** False while this symbol's market is shut: it is then not asked for at all, and its trap is not called blind. */
  open?(symbol: string, at: Date): boolean;
}

export interface TrapAlert {
  trap: Trap;
  text: string;
}

export type AddResult = { ok: true; trap: Trap } | { ok: false; why: 'full' | 'bad_level' | 'bad_symbol' | 'no_words' | 'same' };

const KEY = 'traps';
const SEQ = 'traps_seq';

const oneLine = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max);

/** 24000 -> "24,000", 98250.5 -> "98,250.5". Indian grouping is not used: the level is shown as he would type it. */
export function showPrice(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 4 : 2 });
}

export class Traps {
  constructor(
    private store: Store,
    private feed: PriceFeed | undefined,
    private now: () => Date = () => new Date(),
    /** The name he is shown for a stored symbol. */
    private shown: (symbol: string) => string = (s) => s,
  ) {}

  private read(): Trap[] {
    try {
      const v = JSON.parse(this.store.getKv(KEY) ?? '[]') as unknown;
      return Array.isArray(v) ? (v as Trap[]) : [];
    } catch {
      return [];
    }
  }

  private write(traps: Trap[]): void {
    this.store.setKv(KEY, JSON.stringify(traps));
  }

  /** Armed traps, oldest first: the numbers he and the brain use are positions in this list, from 1. */
  armed(): Trap[] {
    return this.read().filter((t) => t.state === 'armed');
  }

  /** Traps that fired at or after `since`, for the daily summary. */
  firedSince(since: Date): Trap[] {
    return this.read().filter((t) => t.state === 'fired' && (t.firedAt ?? 0) >= since.getTime());
  }

  /**
   * Armed traps whose reads have been failing for too long. Counted from the first failed read, so a PC that
   * was asleep does not make a trap blind by waking up. With no feed at all, every armed trap is blind.
   */
  blind(): Trap[] {
    const t = this.now().getTime();
    return this.armed().filter((x) => !this.feed || (x.failSince !== undefined && t - x.failSince > TRAP_LIMITS.blindMs));
  }

  add(input: { symbol: string; level: number; side?: TrapSide; said: string; line: string; seen?: number }): AddResult {
    const symbol = oneLine(input.symbol, TRAP_LIMITS.symbol);
    const said = oneLine(input.said, TRAP_LIMITS.said);
    const line = oneLine(input.line, TRAP_LIMITS.line);
    if (!symbol) return { ok: false, why: 'bad_symbol' };
    if (!Number.isFinite(input.level) || input.level <= 0) return { ok: false, why: 'bad_level' };
    if (!said || !line) return { ok: false, why: 'no_words' };
    const all = this.read();
    if (all.some((t) => t.state === 'armed' && t.symbol === symbol && t.level === input.level && (t.side ?? input.side) === input.side)) return { ok: false, why: 'same' };
    if (all.filter((t) => t.state === 'armed').length >= TRAP_LIMITS.armed) return { ok: false, why: 'full' };
    const id = Number(this.store.getKv(SEQ) ?? '0') + 1;
    this.store.setKv(SEQ, String(id));
    const trap: Trap = { id, symbol, level: input.level, said, line, created: this.now().getTime(), state: 'armed' };
    if (input.side) trap.side = input.side;
    if (input.seen !== undefined) Object.assign(trap, { seen: input.seen, armedFrom: input.seen, seenAt: trap.created });
    all.push(trap);
    this.write(all);
    this.store.audit('job', `trap ${id} armed`);
    return { ok: true, trap };
  }

  /** By its number in armed(), from 1. */
  cancel(n: number): Trap | undefined {
    const hit = this.armed()[n - 1];
    if (!hit) return undefined;
    this.write(this.read().filter((t) => t.id !== hit.id));
    this.store.audit('job', `trap ${hit.id} cancelled`);
    return hit;
  }

  /** By its own id, whatever its place in the list is now. */
  drop(id: number): Trap | undefined {
    const hit = this.armed().find((t) => t.id === id);
    if (!hit) return undefined;
    this.write(this.read().filter((t) => t.id !== id));
    this.store.audit('job', `trap ${id} cancelled`);
    return hit;
  }

  /**
   * One round of checks. Each symbol is read once, however many traps sit on it, all at the same time, and a
   * symbol whose market is shut is not read at all. A read that fails fires nothing. A trap fires on the
   * newest price the feed has: a page that runs some minutes behind fires that much later, which he is told
   * when he sets the trap. Returns the alerts for traps that fired in this round; those traps are already
   * marked spent, so a failed send must be retried by the caller, not by a new check.
   */
  async tick(signal?: AbortSignal): Promise<TrapAlert[]> {
    const feed = this.feed;
    const before = this.armed();
    if (!feed || before.length === 0) return [];
    const at = this.now();
    const now = at.getTime();
    const symbols = [...new Set(before.map((t) => t.symbol))].filter((s) => feed.open?.(s, at) !== false);
    const quotes = new Map<string, Quote | undefined>();
    const asked = new Set(before.map((t) => t.id));
    const mark = (t: Trap): number | undefined => {
      const gone = now - (t.seenAt ?? t.created);
      // Below zero: the PC's clock was set back, so how long ago it was is not known.
      return gone >= 0 && gone <= TRAP_LIMITS.lookBackMs ? t.seen : undefined;
    };
    await Promise.all(
      symbols.map(async (symbol) => {
        try {
          const marks = before.filter((t) => t.symbol === symbol).flatMap((t) => mark(t) ?? []);
          const q = await feed.quote(symbol, signal, marks.length ? Math.min(...marks) : undefined);
          quotes.set(symbol, Number.isFinite(q.price) && q.price > 0 ? q : undefined);
        } catch {
          quotes.set(symbol, undefined);
        }
      }),
    );
    // Read again: he may have set or cancelled one while the feed was being read.
    const all = this.read();
    const alerts: TrapAlert[] = [];
    for (const t of all) {
      // One set while this round was reading: the price in hand may be from before he asked. The next round has it.
      if (t.state !== 'armed' || !asked.has(t.id)) continue;
      if (!quotes.has(t.symbol)) {
        // Market shut: nothing was asked, so nothing failed.
        delete t.failSince;
        continue;
      }
      const q = quotes.get(t.symbol);
      if (!q) {
        t.failSince ??= now;
        continue;
      }
      delete t.failSince;
      // The mark only moves on what was really looked at: after a read without the seconds, the next one goes back to it.
      const from = mark(t);
      const newest = q.recent?.at(-1)?.at;
      if (newest !== undefined) {
        t.seen = from === undefined ? newest : Math.max(from, newest);
        t.seenAt = now;
      }
      t.lastOkAt = now;
      if (!t.side) {
        // "Breaks 24,000": the way is the one the price has to travel from where it stands now.
        if (q.price === t.level) continue;
        t.side = q.price < t.level ? 'above' : 'below';
        t.lastPrice = q.price;
        t.lastAt = q.at.getTime();
        continue;
      }
      // What was traded between this read and the last one of this trap counts too: a spike that is over again before the next
      // read did cross his level (25 Dec, real Bitcoin run: 49,583 against a level of 49,574 was missed). Never from before the
      // mark, which starts at the read made when he asked, so nothing that happened before can fire it.
      const between = from === undefined ? [] : (q.recent ?? []).filter((r) => r.at >= from);
      const far = t.side === 'above' ? Math.max(q.price, ...between.map((r) => r.high)) : Math.min(q.price, ...between.map((r) => r.low));
      t.lastPrice = q.price;
      t.lastAt = q.at.getTime();
      const beyond = (p: number) => (t.side === 'above' ? p >= t.level : p <= t.level);
      if (!beyond(far)) continue;
      const still = beyond(q.price);
      t.state = 'fired';
      t.firedAt = now;
      t.firedPrice = still ? q.price : far;
      // Over again by now: he is told both, so the alert does not read as if the price were still there.
      alerts.push({ trap: { ...t }, text: `${t.line}\n${this.shown(t.symbol)} ${still ? showPrice(q.price) : `${showPrice(far)} (now ${showPrice(q.price)})`}` });
      this.store.audit('job', `trap ${t.id} fired`);
    }
    this.write(all.filter((t) => t.state === 'armed' || now - (t.firedAt ?? now) <= TRAP_LIMITS.keepMs));
    return alerts;
  }
}
