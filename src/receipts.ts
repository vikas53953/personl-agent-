import type { Store } from './store.js';
import type { GoogleAuth } from './google/oauth.js';
import { listMail, sentMail, type Mail } from './google/gmail.js';
import { dayKey, formatTime, formatWhen, inQuietHours } from './time.js';

/**
 * Sprint 5, milestone 3 (CR-10, S5-R2 and R3): a mail that comes back.
 *
 * After a mail he approved went out, the app looks in his inbox five times (2 minutes, 15 minutes, 1 hour, 6 hours
 * and 24 hours after the send) for Gmail's own failure notice. One counts only when all hold (choices 20 and 21):
 * its sender address is exactly mailer-daemon@googlemail.com, it sits in the Gmail thread of the sent mail, its
 * subject is Gmail's tag for a final failure, "Delivery Status Notification (Failure)" (a "(Delay)" notice is never
 * a bounce), and it names the address. Anything else is silence. When one is found it texts him once per address,
 * in fixed words: the address he approved and the time it went. Nothing of the notice is shown or kept.
 *
 * Law 4: a check only reads (the sent mail once, for its thread and Google's time; then one Gmail search per address,
 * senders, subjects and preview lines), and the notice is read for one thing only: is it Gmail's failure notice for
 * one of his addresses. It can make the app say its fixed line, nothing else. A correction for a mail whose card was
 * made with outside text in view is kept in the chat marked as such, since it carries that card's address.
 * Law 2: nothing here listens. Checks are started by the scheduler's tick and run off to the side.
 *
 * Kept in kv, so it holds across a restart: each mail being checked, which of the five checks are done, which
 * addresses came back and are waiting, on their way or told. A correction found on its way after a restart is sent
 * again unless the chat already holds that exact line (honesty over the small risk of a repeat).
 */

/** S5-R2: when the inbox is looked at, after the send. Choice 12 of the spec. */
export const BOUNCE_CHECKS_MS = [2 * 60_000, 15 * 60_000, 3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;
/** The last check, when it fails, is made again each hour, at most this many more times. */
export const LAST_CHECK_RETRIES = 6;
const RETRY_MS = 3_600_000;
const DAY_MS = 24 * 3_600_000;

/** The app's own line. Fixed words around his own address and the time it went. */
export const RECEIPT_TEXT = {
  correction: (to: string, at: string) => `Correction: my mail to ${to} at ${at} came back undelivered. It did not arrive.`,
} as const;

/** Gmail's own sender of its delivery notices, and its subject tag for a final failure: Google's fixed format, not a phrase list. */
export const GMAIL_DAEMON = 'mailer-daemon@googlemail.com';
export const GMAIL_FAILURE = 'Delivery Status Notification (Failure)';

const KV = 'receipts_pending';
/** Mails being checked at most. A mail is checked for a day; there is no daily limit on mails since 25 Dec 2026, so past this many in a day the oldest lose their check. */
const KEEP = 60;
/** Notices looked at per address per check, Gmail's newest first. The search names the address, so others cannot crowd it out. */
const MAIL_MAX = 10;
/** How many recent chat lines are looked at for a correction found on its way after a restart. */
const CHAT_LOOK = 100;
const errName = (e: unknown) => (e instanceof Error ? e.name : 'error');

interface Pending {
  /** Gmail's id of the mail. */
  id: string;
  to: string[];
  /** When it went by the PC's clock, ms: for the checks' times and his line only, never to match a notice. */
  at: number;
  /** The Gmail thread of the sent mail: a notice counts only there. */
  thread?: string;
  /** Google's own time of the sent mail, ms, once read (a day before `at` if Gmail gave none): the search's `after:`. */
  since?: number;
  /** How many of the five checks are done or passed. */
  done: number;
  /** The last check failed: when it is tried next, and how many tries were made before. */
  retry?: { n: number; at: number };
  /** Addresses that came back and wait to be told. */
  found: string[];
  /** Addresses he was told about. Never told twice. */
  told: string[];
  /** A correction on its way: its exact line and the addresses in it. */
  sending?: { to: string[]; line: string };
  /** The card was made with text he did not write in view. */
  tainted?: boolean;
  /** S5-R3: a check that could not run was noted in the audit log once for this mail. */
  failNoted?: boolean;
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((a) => typeof a === 'string');

function isPending(v: unknown): v is Pending {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Pending;
  return (
    typeof o.id === 'string' &&
    strings(o.to) &&
    typeof o.at === 'number' &&
    typeof o.done === 'number' &&
    strings(o.found) &&
    strings(o.told) &&
    (o.thread === undefined || typeof o.thread === 'string') &&
    (o.since === undefined || typeof o.since === 'number') &&
    (o.retry === undefined || (typeof o.retry === 'object' && o.retry !== null && typeof o.retry.n === 'number' && typeof o.retry.at === 'number')) &&
    (o.sending === undefined || (typeof o.sending === 'object' && o.sending !== null && strings(o.sending.to) && typeof o.sending.line === 'string'))
  );
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const without = (list: string[], gone: string[]) => list.filter((a) => !gone.some((g) => same(a, g)));

/** The address as a whole word in the text: not part of a longer address or a longer domain. */
export function names(text: string, address: string): boolean {
  const esc = address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9.!#$%&'*+/=?^_\`{|}~-])${esc}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9-])`, 'i').test(text);
}

/** The sender's address itself: the one in angle brackets, or the bare address. Never the display name, which any sender picks. */
export function senderAddress(from: string): string | undefined {
  const m = /^(?:[^<>]*<([^<>\s]+)>|([^<>\s"]+))$/.exec(from.trim());
  return m ? (m[1] ?? m[2])?.toLowerCase() : undefined;
}

/**
 * S5-R2: the addresses of a sent mail that Gmail's failure notice in `mails` names. A notice counts only from Gmail's
 * own sender address, in the sent mail's thread, with Gmail's final-failure subject, not older than Google's time of
 * the sent mail. Without a thread nothing counts. Only `to` comes back out, never the notice's words.
 */
export function bouncedOf(mails: Mail[], to: string[], since: number, thread?: string): string[] {
  if (!thread) return [];
  const notices = mails.filter(
    (m) =>
      senderAddress(m.from) === GMAIL_DAEMON &&
      m.threadId === thread &&
      m.subject.trim() === GMAIL_FAILURE &&
      m.date !== undefined &&
      m.date.getTime() >= since,
  );
  return to.filter((a) => notices.some((m) => names(m.subject, a) || names(m.snippet, a)));
}

/** The Gmail search of one check for one address: Gmail's sender, the address quoted, since Google's time of the send. */
export function bounceSearch(address: string, since: number): string {
  // A second earlier: a notice in the very second of the send is still listed. What counts is decided by bouncedOf.
  return `from:${GMAIL_DAEMON} "${address}" after:${Math.floor(since / 1000) - 1}`;
}

/** With the checks switched off, mails still waiting are forgotten, so their addresses do not stay in kv. Never throws. */
export function forgetReceipts(store: Store): void {
  try {
    if (store.getKv(KV) === undefined) return;
    store.deleteKv(KV);
    store.audit('job', 'bounce checks are off: the mails still waiting are no longer looked for');
  } catch (e) {
    store.audit('error', `bounce checks: ${errName(e)}`);
  }
}

/** Sends one correction; `outside`: kept in the chat marked as written from outside text. */
export type ReceiptSend = (text: string, how?: { outside?: boolean }) => Promise<void>;

export class Receipts {
  /** The checks being made now, one after the other, so the same check never runs twice at once. */
  private working: Promise<void> | undefined;
  private flights = new Set<AbortController>();
  /** Lines that went out but whose store update failed, so they are not sent twice. */
  private delivered = new Set<string>();
  /** The first tick after a start settles what was found on its way. */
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
  sent(m: { to: string[]; at: Date; id?: string; threadId?: string; card: string; tainted: boolean }): void {
    try {
      if (m.to.length === 0) return;
      if (!m.id) {
        // Nothing to read it back by, so no thread: a notice could not be told apart from a forged one.
        this.store.audit('mail', `mail ${m.card}: Gmail gave no id for it, so it is not watched for a bounce`);
        return;
      }
      const list = this.read().filter((p) => p.id !== m.id);
      list.push({ id: m.id, to: [...m.to], at: m.at.getTime(), done: 0, found: [], told: [], ...(m.threadId ? { thread: m.threadId } : {}), ...(m.tainted ? { tainted: true } : {}) });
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
  async tick(now: Date, send: ReceiptSend): Promise<void> {
    try {
      if (!this.started) {
        this.started = true;
        this.settleHalfSent();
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

  /**
   * A correction found on its way when the app stopped. If the chat holds that exact line it went out and is not told
   * again; if not, it is told now. It may have reached him with the app stopping before the chat kept it: a rare
   * repeat, rather than a known bounce never told.
   */
  private settleHalfSent(): void {
    const list = this.read();
    if (!list.some((p) => p.sending)) return;
    const chat = this.store.recentMessages(CHAT_LOOK).filter((t) => t.role === 'assistant').map((t) => t.text);
    for (const p of list) {
      if (!p.sending) continue;
      const went = chat.includes(p.sending.line);
      this.update(p.id, (cur) =>
        this.settled(
          went
            ? { ...cur, told: [...cur.told, ...(cur.sending?.to ?? [])], sending: undefined }
            : { ...cur, found: [...(cur.sending?.to ?? []), ...cur.found], sending: undefined },
        ),
      );
      this.store.audit('job', went ? `mail ${p.id}: a correction found on its way at start is in the chat: not told again` : `mail ${p.id}: a correction found on its way at start is not in the chat: told now`);
    }
  }

  /** How many of the five checks have their time come by `t`. */
  private passed(p: Pending, t: number): number {
    return BOUNCE_CHECKS_MS.filter((ms) => t >= p.at + ms).length;
  }

  /** The addresses still looked for: not found, not on their way, not told. */
  private wanted(p: Pending): string[] {
    return without(p.to, [...p.found, ...p.told, ...(p.sending?.to ?? [])]);
  }

  /** The checks are over: the five were made (and the last one worked or ran out of tries), or nothing is left to look for. */
  private over(p: Pending): boolean {
    return (p.done >= BOUNCE_CHECKS_MS.length && p.retry === undefined) || this.wanted(p).length === 0;
  }

  /** The record as it should stand: gone once the checks are over and nothing waits to be told. */
  private settled(p: Pending): Pending | undefined {
    return this.over(p) && p.found.length === 0 && !p.sending ? undefined : p;
  }

  private due(t: number): Pending[] {
    return this.read().filter(
      (p) => !this.over(p) && ((p.done < BOUNCE_CHECKS_MS.length && this.passed(p, t) > p.done) || (p.retry !== undefined && t >= p.retry.at)),
    );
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
   * One check of one mail: the first one reads the sent mail back once (its thread, Google's time), then one
   * read-only Gmail search per address still looked for. Checks whose time passed while the bot was off are not made
   * up: this one counts for all of them. A check that cannot run sends nothing (S5-R3).
   */
  private async check(p: Pending): Promise<void> {
    const ctl = new AbortController();
    this.flights.add(ctl);
    let bounced: string[] | undefined;
    let failed: unknown;
    let back: { thread?: string; since: number } | undefined;
    try {
      const google = this.google;
      if (!google?.connected()) throw new Error('google is not connected');
      let { thread, since } = p;
      if (since === undefined) {
        // The thread from the send's answer, else from this read; Google's own time of the mail, never the PC's.
        try {
          const own = await sentMail(google, p.id, ctl.signal);
          thread = thread ?? own.threadId;
          since = own.at ?? p.at - DAY_MS; // Gmail always gives it; without it a day's margin, the thread decides anyway
          back = { ...(thread ? { thread } : {}), since };
        } catch (e) {
          // With the thread from the send's answer the search can still be made: a day's margin for this check
          // only (the thread decides), and Google's time is read again at the next one. Without it, a failed check.
          if (!thread || ctl.signal.aborted) throw e;
          since = p.at - DAY_MS;
        }
      }
      if (thread) {
        const found: string[] = [];
        for (const a of this.wanted(p)) {
          const mails = await listMail(google, bounceSearch(a, since), MAIL_MAX, ctl.signal);
          found.push(...bouncedOf(mails, [a], since, thread));
        }
        this.store.audit('mail', `mail ${p.id}: inbox read for Gmail's failure notice, senders, subjects and preview lines only`);
        bounced = found;
      }
    } catch (e) {
      // Given up at shutdown: not a check, it runs again after the next start.
      if (ctl.signal.aborted) return;
      failed = e;
    } finally {
      this.flights.delete(ctl);
    }
    const t = this.now().getTime();
    this.update(p.id, (cur) => {
      let next: Pending = back ? { ...cur, ...back } : cur;
      if (next.since !== undefined && !next.thread) {
        // With no thread at all, a notice could not be told apart from a forged one.
        this.store.audit('mail', `mail ${cur.id}: Gmail gave no thread for it, so it is not watched for a bounce`);
        return undefined;
      }
      const retrying = cur.done >= BOUNCE_CHECKS_MS.length;
      const done = retrying ? cur.done : Math.max(cur.done + 1, this.passed(cur, t));
      next = { ...next, done };
      if (failed === undefined) {
        const fresh = without(bounced ?? [], [...next.found, ...next.told, ...(next.sending?.to ?? [])]);
        if (fresh.length > 0) this.store.audit('job', `mail ${cur.id}: came back undelivered, one correction to send`);
        return this.settled({ ...next, found: [...next.found, ...fresh], retry: undefined });
      }
      // S5-R3: nothing is guessed and nothing is sent. Noted once for this mail, not at every check.
      if (!cur.failNoted) {
        this.store.audit('error', `mail ${cur.id}: bounce check could not run (${errName(failed)}); nothing said, his receipt already says delivery is not known`);
        next = { ...next, failNoted: true };
      }
      if (!this.google?.connected() && t >= cur.at + DAY_MS) {
        // Google gone a day after the send: no longer looked for, so the addresses do not stay.
        this.store.audit('job', `mail ${cur.id}: Google not connected a day after the send, no longer looked for`);
        return this.settled({ ...next, done: BOUNCE_CHECKS_MS.length, retry: undefined });
      }
      if (done < BOUNCE_CHECKS_MS.length) return next;
      // The last check failed: tried again each hour, at most six more times.
      const n = retrying ? (cur.retry?.n ?? 0) + 1 : 0;
      if (n >= LAST_CHECK_RETRIES) {
        this.store.audit('job', `mail ${cur.id}: the last bounce check failed ${LAST_CHECK_RETRIES} more times, no longer looked for`);
        return this.settled({ ...next, retry: undefined });
      }
      return { ...next, retry: { n, at: t + RETRY_MS } };
    });
  }

  /** Sends each correction that is ready, once per address. */
  private async deliver(now: Date, send: ReceiptSend): Promise<void> {
    for (const { id } of this.read()) {
      const p = this.read().find((x) => x.id === id);
      if (!p || p.sending || p.found.length === 0) continue;
      const line = this.line(p, p.found, now);
      const key = `${p.id}\n${line}`;
      if (!this.delivered.has(key)) {
        // Marked before it leaves, with its exact line: after a stop the chat tells whether it went.
        this.update(p.id, (cur) => ({ ...cur, found: [], sending: { to: cur.found, line } }));
        try {
          await send(line, p.tainted ? { outside: true } : undefined);
        } catch (e) {
          this.update(p.id, (cur) => ({ ...cur, found: [...(cur.sending?.to ?? []), ...cur.found], sending: undefined }));
          throw e;
        }
        this.delivered.add(key);
      }
      this.update(p.id, (cur) => this.settled({ ...cur, told: [...cur.told, ...(cur.sending?.to ?? [])], sending: undefined }));
      this.delivered.delete(key);
      this.store.audit('job', `mail ${p.id}: told him it came back`);
    }
  }

  /** The correction: the addresses he approved that came back, and when the mail went, with its day when that was not today. */
  private line(p: Pending, to: string[], now: Date): string {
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
