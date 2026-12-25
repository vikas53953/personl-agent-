import type { Proposal, ProposalKind, Store } from '../store.js';
import { APPROVAL_TTL_MS, type ReminderPayload } from './proposal.js';
import { EVENT_INSERT_URL, MAIL_SEND_URL, NOT_SENT, type GoogleAuth } from '../google/oauth.js';
import { errText } from '../errors.js';
import {
  checkEvent,
  checkMail,
  countSend,
  insertBody,
  calendarLink,
  rememberAddresses,
  sendBody,
} from './google-write.js';

/**
 * S5-R2: told of each mail that went out, so its bounce checks can start. Never throws back.
 * `id` and `threadId`: Gmail's, from its answer, when it gave them. `card`: the card's own id. `tainted`: the card was
 * made with text he did not write in view, so a correction naming its address is kept marked (RA7).
 */
export type OnMailSent = (sent: { to: string[]; at: Date; id?: string; threadId?: string; card: string; tainted: boolean }) => void;

/**
 * What runs a proposal once the owner tapped Approve. The approval module calls it
 * only with a proposal it has moved to `executing` and whose hash still matches, and
 * only with the stored payload: the model is never asked between the tap and the run.
 *
 * S2 law 6: this is the only module that may make a Google request that is not a GET,
 * through `GoogleAuth.write`, which itself checks the address and the proposal's status.
 */
export type ExecResult =
  /**
   * It went out. `at` is when, for the done text. `line`: the app's own line the whole card becomes (a watcher's "Watching: ...").
   * `link`: an added event's own Google Calendar link, already checked (S5-R1).
   */
  | { ok: true; at: Date; line?: string; link?: string }
  /** Refused or failed; nothing went out. `google` gives the failure text, `not-connected` the reconnect text. */
  | { ok: false; why: 'google' | 'not-connected' | 'cap' | 'unknown' };

export interface Executor {
  readonly kind: ProposalKind;
  run(p: Proposal, payload: unknown, now: Date): Promise<ExecResult>;
}

/** Sets the reminder exactly as the card showed it. */
export class ReminderExecutor implements Executor {
  readonly kind = 'reminder' as const;
  constructor(private store: Store) {}
  async run(p: Proposal, payload: unknown, now: Date): Promise<ExecResult> {
    const r = payload as ReminderPayload;
    // A card made with outside text in view: his tap sets it, and the mark stays on it (Sprint 4, law 4).
    this.store.addJob(new Date(r.at), r.repeat, r.text, r.urgent, p.tainted);
    return { ok: true, at: now };
  }
}

/**
 * Sends one mail or adds one event from the stored payload, once. The payload is checked
 * again, and nothing is retried: a refusal or a timeout
 * leaves the proposal `failed` and the owner decides whether to ask again (S2-M6).
 */
abstract class GoogleWrite implements Executor {
  abstract readonly kind: 'mail' | 'event';
  constructor(
    protected google: GoogleAuth,
    protected store: Store,
    protected tz: string,
  ) {}

  /** `after` runs once it went out, with what Google answered (undefined when that could not be read); it may give back the event's link. */
  protected abstract request(
    payload: Record<string, unknown>,
    now: Date,
    p: Proposal,
  ): { url: string; body: unknown; after?: (reply: Record<string, unknown> | undefined) => string | undefined } | undefined;

  async run(p: Proposal, payload: unknown, now: Date): Promise<ExecResult> {
    if (!this.google.writeAllowed()) return { ok: false, why: 'not-connected' };
    const req = payload && typeof payload === 'object' ? this.request(payload as Record<string, unknown>, now, p) : undefined;
    if (!req) return { ok: false, why: 'google' };
    let res: { ok: boolean; status: number; reply?: unknown };
    try {
      res = await this.google.write(req.url, req.body, p.id);
    } catch (e) {
      const why = errText(e);
      this.store.audit('error', `${this.kind} ${p.id}: ${why}`);
      // The sign-in was refused before the request left: nothing went out and nothing is counted.
      if (/google (is not connected|sign-in expired)/.test(why)) return { ok: false, why: 'not-connected' };
      if (why.includes(NOT_SENT)) return { ok: false, why: 'google' };
      // No answer: it may have gone. It is counted, and he is told to check before asking again,
      // so a second card cannot quietly send the same mail twice.
      countSend(this.store, this.kind, now, this.tz, 1);
      return { ok: false, why: 'unknown' };
    }
    countSend(this.store, this.kind, now, this.tz, 1);
    // 25 Dec 2026: a fault on Google's side (5xx, or 408) comes after the request was handed over, so it may have gone out all
    // the same. Only a plain refusal (the other 4xx) is known to have sent nothing. Unsure is said as unsure, as with no answer.
    if (!res.ok && (res.status === 408 || res.status < 400 || res.status >= 500)) {
      this.store.audit('error', `${this.kind} ${p.id}: google said ${res.status}, it may have gone out`);
      return { ok: false, why: 'unknown' };
    }
    if (!res.ok) {
      countSend(this.store, this.kind, now, this.tz, -1);
      this.store.audit('error', `${this.kind} ${p.id}: google said ${res.status}`);
      return { ok: false, why: 'google' };
    }
    const reply = res.reply && typeof res.reply === 'object' && !Array.isArray(res.reply) ? (res.reply as Record<string, unknown>) : undefined;
    let link: string | undefined;
    try {
      link = req.after?.(reply);
    } catch (e) {
      // It went out: what is kept after a send must not make it read as failed.
      this.store.audit('error', `${this.kind} ${p.id}: after the send: ${errText(e)}`);
    }
    return { ok: true, at: now, ...(link ? { link } : {}) };
  }
}

export class MailExecutor extends GoogleWrite {
  readonly kind = 'mail' as const;
  constructor(google: GoogleAuth, store: Store, tz: string, private onSent?: OnMailSent) {
    super(google, store, tz);
  }
  protected request(payload: Record<string, unknown>, now: Date, p: Proposal) {
    const mail = checkMail(payload);
    if (!mail) return undefined;
    const after = (reply: Record<string, unknown> | undefined): undefined => {
      rememberAddresses(this.store, mail.to);
      // Gmail's ids for the mail and its thread when it gave them: a notice counts only in that thread (S5-R2).
      const gmail = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,100}$/.test(v) ? v : undefined);
      const id = gmail(reply?.id);
      const threadId = gmail(reply?.threadId);
      this.onSent?.({ to: mail.to, at: now, card: p.id, tainted: p.tainted, ...(id ? { id } : {}), ...(threadId ? { threadId } : {}) });
      return undefined;
    };
    return { url: MAIL_SEND_URL, body: sendBody(mail), after };
  }
}

export class EventExecutor extends GoogleWrite {
  readonly kind = 'event' as const;
  protected request(payload: Record<string, unknown>, now: Date) {
    // Approve comes within the card's life, so the event may have started a few minutes ago by then.
    const event = checkEvent(payload, new Date(now.getTime() - APPROVAL_TTL_MS));
    // S5-R1: Google's own link to the event, shown only when it is on Google Calendar.
    return event ? { url: EVENT_INSERT_URL, body: insertBody(event), after: (reply: Record<string, unknown> | undefined) => calendarLink(reply?.htmlLink) } : undefined;
  }
}

export class Executors {
  private byKind = new Map<ProposalKind, Executor>();
  register(e: Executor): this {
    this.byKind.set(e.kind, e);
    return this;
  }
  get(kind: ProposalKind): Executor | undefined {
    return this.byKind.get(kind);
  }
}
