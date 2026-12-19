import type { Store } from './store.js';
import { showPrice, type Traps } from './traps.js';
import { inQuietHours } from './time.js';

/**
 * Runs the traps for the scheduler: checks them, and sends what fired.
 *
 * An alert is written to the store before it is sent and taken out only after it went, so a chat app that
 * is down for a minute delays an alert and never loses it. A trap he set goes out at once, day or night:
 * he asked for it (page v10, C4).
 *
 * A trap that cannot see its price is told to him once (his pick of 19 Dec 2026: "Jigri is about to stop
 * working" is the one emergency sent without a trap), not at night, and at most once in twelve hours.
 */

const QUEUE = 'trap_alerts';
const TOLD = 'trap_blind_told2';
const AGAIN_MS = 12 * 3_600_000;

export class TrapWatch {
  private running = false;

  constructor(
    private store: Store,
    readonly traps: Traps,
    private tz: string,
    private shown: (symbol: string) => string = (s) => s,
    private now: () => Date = () => new Date(),
  ) {}

  private list<T>(key: string): T[] {
    try {
      const v = JSON.parse(this.store.getKv(key) ?? '[]') as unknown;
      return Array.isArray(v) ? (v as T[]) : [];
    } catch {
      return [];
    }
  }

  /** Alerts written but not yet sent. */
  waiting(): number {
    return this.list<string>(QUEUE).length;
  }

  /** One round. Never throws. A round still going when the next tick comes is left to finish. */
  async tick(send: (text: string) => Promise<void>): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const fired = await this.traps.tick(AbortSignal.timeout(30_000));
      if (fired.length > 0) this.store.setKv(QUEUE, JSON.stringify([...this.list<string>(QUEUE), ...fired.map((a) => a.text)]));
      for (;;) {
        const queue = this.list<string>(QUEUE);
        const next = queue[0];
        if (next === undefined) break;
        await send(next);
        this.store.setKv(QUEUE, JSON.stringify(this.list<string>(QUEUE).slice(1)));
      }
      await this.blind(send);
    } catch (e) {
      this.store.audit('error', `traps: ${e instanceof Error ? e.name : 'error'}, trying again each tick`);
    } finally {
      this.running = false;
    }
  }

  private async blind(send: (text: string) => Promise<void>): Promise<void> {
    const blind = this.traps.blind();
    const t = this.now().getTime();
    // Once per trap in twelve hours, however often its price page comes and goes.
    const told = this.list<{ id: number; at: number }>(TOLD).filter((x) => typeof x?.id === 'number' && t - x.at < AGAIN_MS);
    const fresh = blind.filter((b) => !told.some((x) => x.id === b.id));
    if (fresh.length > 0 && !inQuietHours(this.now(), this.tz)) {
      const names = [...new Set(fresh.map((b) => `${this.shown(b.symbol)} ${showPrice(b.level)}`))];
      await send(names.length === 1 ? `can't read live prices right now, so your ${names[0]} trap is blind. still trying` : `can't read live prices right now, so these traps are blind: ${names.join(', ')}. still trying`);
      told.push(...fresh.map((b) => ({ id: b.id, at: t })));
      this.store.audit('job', `traps: ${fresh.length} blind, he was told`);
    }
    this.store.setKv(TOLD, JSON.stringify(told));
  }
}
