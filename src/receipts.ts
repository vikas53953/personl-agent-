import type { Store } from './store.js';
import type { GoogleAuth } from './google/oauth.js';
import { listMail, type Mail } from './google/gmail.js';
import { dayKey, formatTime, formatWhen, inQuietHours } from './time.js';

/**
 * Sprint 5, milestone 3 (CR-10, S5-R2 and R3): a mail that comes back.
 *
 * After a mail he approved went out, the app looks in his inbox five times (2 minutes, 15 minutes, 1 hour,
 * 6 hours and 24 hours after the send) for a delivery failure notice: from mailer-daemon or postmaster, newer
 * than the send, naming one of the addresses the mail went to. When one is found it texts him once, in fixed
 * words: the address he approved and the time it went. Nothing of the notice itself is shown or kept.
 *
 * Law 4: a check only reads (one Gmail search, senders, subjects and preview lines), and the notice is read for
 * one thing only: does it name one of his addresses. It can make the app say its fixed line, nothing else.
 * Law 2: nothing here listens. Checks are started by the scheduler's tick and run off to the side.
 *
 * Kept in kv, so it holds across a restart: each mail being checked, which of the five checks are done, and
 * whether its correction is waiting, on its way or sent. A correction found half sent after a restart is
 * dropped, never sent twice.
 */

/** S5-R2: when the inbox is looked at, after the send. Choice 12 of the spec. */
export const BOUNCE_CHECKS_MS = [2 * 60_000, 15 * 60_000, 3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;

/** The app's own line. Fixed words around his own address and the time it went. */
export const RECEIPT_TEXT = {
  correction: (to: string, at: string) => `Correction: my mail to ${to} at ${at} came back undelivered. It did not arrive.`,
} as const;

const KV = 'receipts_pending';
/** Mails being checked at most. The daily cap is 20 mails and a mail is checked for a day, so this is never reached in use. */
const KEEP = 60;
/** Notices looked at per check: Gmail's newest first. */
const MAIL_MAX = 10;
const BOUNCER = /\b(mailer-daemon|postmaster)@/i;
const errName = (e: unknown) => (e instanceof Error ? e.name : 'error');

interface Pending {
  /** Gmail's id of the mail, or the card's own. */
  id: string;
  to: string[];
  /** When it went, ms. */
  at: number;
  /** How many of the five checks are done or passed. */
  done: number;
  /** checking: still looked for. found: a correction waits to go out. sending: on its way (found so after a restart: dropped). */
  state: 'checking' | 'found' | 'sending';
  /** The addresses the notice named, from `to`, as he approved them. */
  bounced?: string[];
  /** S5-R3: a check that could not run was noted in the audit log once for this mail. */
  failNoted?: boolean;
}

function isPending(v: unknown): v is Pending {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Pending;
  return (
    typeof o.id === 'string' &&
    Array.isArray(o.to) &&
    o.to.every((a) => typeof a === 'string') &&
    typeof o.at === 'number' &&
    typeof o.done === 'number' &&
    (o.state === 'checking' || o.state === 'found' || o.state === 'sending')
  );
}

/** The address as a whole word in the text: not part of a longer address or a longer domain. */
export function names(text: string, address: string): boolean {
  const esc = address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9.!#$%&'*+/=?^_\`{|}~-])${esc}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9-])`, 'i').test(text);
}

/**
 * S5-R2: the addresses of a sent mail that a delivery failure notice in `mails` names. A notice counts only when it
 * is from mailer-daemon or postmaster and arrived after the send. Only `to` comes back out, never the notice's words.
 */
export function bouncedOf(mails: Mail[], to: string[], sentAt: number): string[] {
  const notices = mails.filter((m) => BOUNCER.test(m.from) && m.date !== undefined && m.date.getTime() > sentAt);
  return to.filter((a) => notices.some((m) => names(m.subject, a) || names(m.snippet, a)));
}

export class Receipts {
  /** The checks being made now, one after the other, so the same check never runs twice at once. */
  private working: Promise<void> | undefined;
  private flights = new Set<AbortController>();
  /** Lines that went out but whose store update failed, so they are not sent twice. */
  private delivered = new Set<string>();
  /** The first tick after a start drops what was found half sent. */
  private started = false;
  private lastFailureAt = -Infinity;

  constructor(
    private store: Store,
    private tz: string,
    private now: () => Date = () => new Date(),
    /** Without it, or while it is not connected, a check cannot run (S5-R3). */
    private google?: GoogleAuth,
  ) {}

  /** S5-R2: a mail he approved went out. Its five checks start counting from `at`. Never throws. */
  sent(m: { to: string[]; at: Date; id: string }): void {
    try {
      if (m.to.length === 0) return;
      const list = this.read().filter((p) => p.id !== m.id);
      list.push({ id: m.id, to: [...m.to], at: m.at.getTime(), done: 0, state: 'checking' });
      this.write(list.slice(-KEEP));
      this.store.audit('mail', `mail ${m.id}: bounce checks start`); // never its addresses
    } catch (e) {
      this.store.audit('error', `bounce checks not started: ${errName(e)}`);
    }
  }

  /** Mails still being checked or with a correction waiting. For tests. */
  pending(): number {
    return this.read().length;
  }

  /**
   * Scheduler tick. Starts the checks that are due, not waited for, then sends a correction that is ready, never
   * from 22:00 to 07:00. Never throws.
   */
  async tick(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    try {
      if (!this.started) {
        this.started = true;
        // Found half sent when the app stopped: it may have gone out. Dropped, so it is never sent twice.
        const list = this.read();
        const half = list.filter((p) => p.state === 'sending');
        if (half.length > 0) {
          this.write(list.filter((p) => p.state !== 'sending'));
          this.store.audit('job', `${half.length} correction(s) found half sent at start: dropped, never sent twice`);
        }
      }
      this.poke(now);
      if (!inQuietHours(now, this.tz)) await this.deliver(now, send);
    } catch (e) {
      // A correction that could not be sent stays and is tried again next tick. At most one log line every ten minutes.
      if (now.getTime() - this.lastFailureAt >= 600_000 || now.getTime() < this.lastFailureAt) {
        this.lastFailureAt = now.getTime();
        this.store.audit('error', `receipts: a correction was not sent (${errName(e)}), trying again each tick`);
      }
    }
  }

  /** Resolves when no check is being made. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  /** Shutdown: a check being made now is given up. It runs again after the next start. */
  stop(): void {
    for (const c of this.flights) c.abort();
  }

  /** How many of the five checks have their time come by `t`. */
  private passed(p: Pending, t: number): number {
    return BOUNCE_CHECKS_MS.filter((ms) => t >= p.at + ms).length;
  }

  private due(t: number): Pending[] {
    return this.read().filter((p) => p.state === 'checking' && p.done < BOUNCE_CHECKS_MS.length && this.passed(p, t) > p.done);
  }

  /** Starts the checks that are due, off to the side, one after the other. */
  private poke(now: Date): void {
    if (this.working || this.due(now.getTime()).length === 0) return;
    const tried = new Set<string>();
    this.working = (async () => {
      for (;;) {
        const next = this.due(this.now().getTime()).find((p) => !tried.has(p.id));
        if (!next) return;
        tried.add(next.id);
        await this.check(next);
      }
    })()
      .catch((e) => this.store.audit('error', `bounce check: ${errName(e)}`))
      .finally(() => (this.working = undefined));
  }

  /**
   * One check of one mail: one read-only Gmail search. Checks whose time passed while the bot was off are not made
   * up: this one counts for all of them. A check that cannot run sends nothing (S5-R3).
   */
  private async check(p: Pending): Promise<void> {
    const ctl = new AbortController();
    this.flights.add(ctl);
    let bounced: string[] | undefined;
    let failed: unknown;
    try {
      const google = this.google;
      if (!google?.connected()) throw new Error('google is not connected');
      // The search narrows it; what counts is decided here, by sender, time and address.
      const mails = await listMail(google, `from:(mailer-daemon OR postmaster) after:${Math.floor(p.at / 1000)}`, MAIL_MAX, ctl.signal);
      this.store.audit('mail', `mail ${p.id}: inbox read for a delivery failure, senders, subjects and preview lines only`);
      bounced = bouncedOf(mails, p.to, p.at);
    } catch (e) {
      // Given up at shutdown: not a check, it runs again after the next start.
      if (ctl.signal.aborted) return;
      failed = e;
    } finally {
      this.flights.delete(ctl);
    }
    const t = this.now().getTime();
    this.update(p.id, (cur) => {
      if (cur.state !== 'checking') return cur;
      const done = Math.max(cur.done + 1, this.passed(cur, t));
      if (bounced && bounced.length > 0) return { ...cur, done, state: 'found', bounced };
      // S5-R3: nothing is guessed and nothing is sent. Noted once for this mail, not at every check.
      if (failed !== undefined && !cur.failNoted) {
        this.store.audit('error', `mail ${cur.id}: bounce check could not run (${errName(failed)}); nothing said, his receipt already says delivery is not known`);
        cur = { ...cur, failNoted: true };
      }
      // The last check is done and nothing came back: it is no longer looked for.
      return done >= BOUNCE_CHECKS_MS.length ? undefined : { ...cur, done };
    });
    if (bounced && bounced.length > 0) this.store.audit('job', `mail ${p.id}: came back undelivered, one correction to send`);
  }

  /** Sends each correction that is ready, once. */
  private async deliver(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    for (const p of this.read()) {
      if (p.state !== 'found') continue;
      const key = `bounce:${p.id}`;
      if (!this.delivered.has(key)) {
        // Marked before it leaves: a stop between here and the send's end drops it at the next start, never sends it twice.
        this.update(p.id, (cur) => ({ ...cur, state: 'sending' }));
        try {
          await send(this.line(p, now));
        } catch (e) {
          this.update(p.id, (cur) => ({ ...cur, state: 'found' }));
          throw e;
        }
        this.delivered.add(key);
      }
      this.update(p.id, () => undefined);
      this.delivered.delete(key);
      this.store.audit('job', `mail ${p.id}: told him it came back`);
    }
  }

  /** The correction: the addresses he approved that the notice named, and when the mail went, with its day when that was not today. */
  private line(p: Pending, now: Date): string {
    const to = p.bounced && p.bounced.length > 0 ? p.bounced : p.to;
    const sentAt = new Date(p.at);
    const at = dayKey(sentAt, this.tz) === dayKey(now, this.tz) ? formatTime(sentAt, this.tz) : `${formatWhen(sentAt, this.tz).split(',')[0] ?? ''}, ${formatTime(sentAt, this.tz)}`;
    const who = to.length === 1 ? to[0]! : `${to.slice(0, -1).join(', ')} and ${to.at(-1)!}`;
    return RECEIPT_TEXT.correction(who, at);
  }

  private read(): Pending[] {
    try {
      const v: unknown = JSON.parse(this.store.getKv(KV) ?? '[]');
      return Array.isArray(v) ? v.filter(isPending) : [];
    } catch {
      return [];
    }
  }

  private write(list: Pending[]): void {
    if (list.length === 0) this.store.deleteKv(KV);
    else this.store.setKv(KV, JSON.stringify(list));
  }

  /** Changes one mail's row as it stands now; undefined from `fn` removes it. */
  private update(id: string, fn: (p: Pending) => Pending | undefined): void {
    const list = this.read();
    const i = list.findIndex((p) => p.id === id);
    if (i < 0) return;
    const next = fn(list[i]!);
    if (next) list[i] = next;
    else list.splice(i, 1);
    this.write(list);
  }
}
