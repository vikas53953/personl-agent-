import { createHash, randomBytes } from 'node:crypto';
import type { Store } from '../store.js';

/** Reading mail and the calendar: what Sprint 1 asked for. Without both, nothing is connected. */
export const READ_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.readonly',
] as const;
/**
 * Sending mail and adding events (S2 law 6): the narrowest scopes that do it. Without both,
 * Google stays read-only (S2-M7). Nothing here can delete or change a mail.
 */
export const WRITE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/calendar.events.owned',
] as const;
/** Exactly these four, asked for together at every sign-in. */
export const SCOPES = [...READ_SCOPES, ...WRITE_SCOPES] as const;
/** Sprint 6 (S6-A1, way b): the mailbox of Jigri's own is read only. No send, no calendar. */
export const ERRAND_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'] as const;

/** The only two addresses a request that is not a GET may go to (S2 law 6). */
export const MAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
export const EVENT_INSERT_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none';
/**
 * Nothing listens at this address, on purpose: the agent never opens a port.
 * After sign-in the browser lands on a page that cannot load, and the owner
 * copies the address, which holds the one-time code, into the chat.
 */
export const REDIRECT = 'http://127.0.0.1:1/';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
/** The only addresses a signed request may go to: list and read, in Gmail and in the main calendar. */
const READ_ONLY =
  /^https:\/\/(gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages|www\.googleapis\.com\/calendar\/v3\/calendars\/primary\/events)([/?]|$)/;
/** Sprint 6 (S6-A1): Gmail's profile of the signed-in account, read once for its own address. Exactly this address. */
export const PROFILE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';
const PENDING_MS = 10 * 60_000;
const TIMEOUT_MS = 20_000;
const EARLY_MS = 60_000;

/**
 * Sprint 6 (S6-A1): a second sign-in, for the mailbox of Jigri's own, is the same class with its own keys in the store
 * and its own scopes. Left out: the main account, exactly as before (the `google_*` keys and the four scopes).
 */
export interface GoogleAccount {
  /** The start of its keys in the store: `{prefix}_refresh`, `{prefix}_access`, `{prefix}_expiry`, `{prefix}_scopes`. */
  prefix?: string;
  /** The scopes a sign-in must grant, or nothing is kept. */
  read?: readonly string[];
  /** The scopes that allow a write. None: it can never write. */
  write?: readonly string[];
  /**
   * Sprint 6 (S6-A1 b): keep a mark when Google ends the sign-in by itself (a refused refresh), so the app can tell him
   * once and does not take another way in its place. Left out: no mark, as before.
   */
  markEnd?: boolean;
}

/** Sprint 6 (S6-A1 b): a sign-in whose tokens came back from Google but are not kept yet, so it can be checked first. */
export interface HeldSignIn {
  /** One signed GET of Gmail's profile with the new tokens: the only request a held sign-in can make. */
  profile(signal?: AbortSignal): Promise<unknown>;
}

/** The small part of fetch this uses, so a test can pass a fake. */
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; headers?: { get(name: string): string | null } }>;

/** 'read-only': signed in with the two read scopes but not both write scopes (S2-M7). */
export type SignIn = 'connected' | 'read-only' | 'expired' | 'state' | 'denied' | 'failed' | 'partial';

/**
 * The address the browser ends on after sign-in, wherever it sits in the message and
 * whatever was typed in front of it (http, https or nothing). Undefined when there is none.
 */
export function pastedAddress(text: string): string | undefined {
  const m = /(?:https?:\/\/)?127\.0\.0\.1:1\/\S*/i.exec(text);
  return m ? `http://${m[0].replace(/^https?:\/\//i, '')}` : undefined;
}

/** True when the message holds the sign-in address. */
export function isRedirect(text: string): boolean {
  return pastedAddress(text) !== undefined;
}

/** What a bare sign-in code from Google looks like, if the owner copies only that. */
export function isBareCode(text: string): boolean {
  return /^4\/[\w.%-]{10,}$/.test(text.trim());
}

/** A write that failed before its request was made: the sign-in could not be renewed just now. */
export const NOT_SENT = 'google sign-in not renewed, nothing was sent';

/**
 * The Google sign-in and every signed request. Tokens stay in the local store
 * and in this class: they never go to the model, the chat or the log. Errors
 * thrown here are fixed phrases, so nothing Google sent back can reach the log.
 */
export class GoogleAuth {
  /** How long a send or insert may take before it counts as failed. A test makes it short. */
  writeTimeoutMs = TIMEOUT_MS;
  /** Lives in memory only. A restart or ten minutes ends a half-done sign-in. */
  private waiting: { verifier: string; state: string; until: number } | undefined;
  private readonly key: { refresh: string; access: string; expiry: string; scopes: string; since: string; ended: string };
  private readonly readScopes: readonly string[];
  private readonly writeScopes: readonly string[];
  private readonly markEnd: boolean;
  /** Sprint 6 (S6-A3): Google's clock less the PC's, from the Date line of Google's last answer, and when it was read (PC clock). */
  private skew: { ms: number; at: number } | undefined;
  /** Sprint 6 (S6-A1 b): sign-ins whose tokens are held until they are checked, by their one-time handle. */
  private readonly held = new WeakMap<HeldSignIn, { refresh: string; access: string; expiresIn: number; granted: string[] }>();

  constructor(
    private store: Store,
    private clientId: string | undefined,
    private clientSecret: string | undefined,
    private fetchFn: FetchLike = (url, init) => globalThis.fetch(url, init),
    private now: () => Date = () => new Date(),
    account: GoogleAccount = {},
  ) {
    const prefix = account.prefix ?? 'google';
    this.key = { refresh: `${prefix}_refresh`, access: `${prefix}_access`, expiry: `${prefix}_expiry`, scopes: `${prefix}_scopes`, since: `${prefix}_since`, ended: `${prefix}_ended` };
    this.readScopes = account.read ?? READ_SCOPES;
    this.writeScopes = account.write ?? (account.read ? [] : WRITE_SCOPES);
    this.markEnd = account.markEnd === true;
  }

  /**
   * Sprint 6 (S6-A3): Google's own time now, from the Date line of its last answer (read within the last 6 hours),
   * else undefined. Never the PC's clock alone.
   */
  googleNow(): Date | undefined {
    const s = this.skew;
    const now = this.now().getTime();
    if (!s || now - s.at > 6 * 3_600_000 || now < s.at - 60_000) return undefined;
    return new Date(now + s.ms);
  }

  /** Keeps Google's clock from the Date line of an answer. */
  private clockFrom(res: { headers?: { get(name: string): string | null } }): void {
    let raw: string | null | undefined;
    try {
      raw = res.headers?.get('date');
    } catch {
      raw = undefined;
    }
    const ms = raw ? Date.parse(raw) : NaN;
    if (!Number.isFinite(ms)) return;
    const now = this.now().getTime();
    this.skew = { ms: ms - now, at: now };
  }

  /** Sprint 6 (S6-A4): when this sign-in was kept, by the PC's clock. Undefined: not connected, or kept before this was recorded. */
  since(): number | undefined {
    if (!this.connected()) return undefined;
    const v = Number(this.store.getKv(this.key.since));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  }

  /** Sprint 6 (S6-A1 b): true when Google ended this sign-in by itself and nothing has replaced or cleared it since. */
  ended(): boolean {
    return this.markEnd && !this.connected() && this.store.getKv(this.key.ended) !== undefined;
  }

  /** Clears the mark of an ended sign-in (he chose another way). */
  clearEnded(): void {
    this.store.deleteKv(this.key.ended);
  }

  /** Every scope a sign-in asks for, together. */
  private get scopes(): string[] {
    return [...this.readScopes, ...this.writeScopes];
  }

  /** False until the owner has put a Google client id and secret in .env. */
  configured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  connected(): boolean {
    return this.configured() && Boolean(this.store.getKv(this.key.refresh));
  }

  /**
   * Sprint 6 (S6-A1): a short fingerprint of the sign-in kept now (never the token itself), so what was learned about
   * this account (its address) is known to belong to this sign-in and not to one before it. Undefined: none.
   */
  grant(): string | undefined {
    const refresh = this.connected() ? this.store.getKv(this.key.refresh) : undefined;
    return refresh ? createHash('sha256').update(refresh).digest('base64url').slice(0, 16) : undefined;
  }

  /**
   * Sprint 6 (S6-A1): true when the pasted sign-in address answers this account's own waiting sign-in: its state value is
   * the one this sign-in's link carried. Two sign-ins can wait at once (his own and the mailbox's); the address is matched
   * to its sign-in by that value, never by which was started last.
   */
  owns(pasted: string): boolean {
    const w = this.waiting;
    const address = pastedAddress(pasted);
    if (!w || !this.pending() || !address) return false;
    try {
      return new URL(address).searchParams.get('state') === w.state;
    } catch {
      return false;
    }
  }

  /**
   * True only when the stored grant holds both write scopes. A sign-in from Sprint 1 has no
   * stored list and only the two read scopes, so it stays read-only with no new consent.
   */
  writeAllowed(): boolean {
    if (!this.connected()) return false;
    if (this.writeScopes.length === 0) return false;
    const granted = (this.store.getKv(this.key.scopes) ?? '').split(' ');
    return this.writeScopes.every((s) => granted.includes(s));
  }

  pending(): boolean {
    return this.waiting !== undefined && this.waiting.until > this.now().getTime();
  }

  /** Starts a sign-in and returns the link for the owner to open. */
  begin(): string {
    const verifier = randomBytes(48).toString('base64url');
    const state = randomBytes(16).toString('base64url');
    this.waiting = { verifier, state, until: this.now().getTime() + PENDING_MS };
    const q = new URLSearchParams({
      client_id: this.clientId ?? '',
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: this.scopes.join(' '),
      state,
      // PKCE: only the program that made this link can turn the code into a token.
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
    });
    return `${AUTH_URL}?${q.toString()}`;
  }

  /** Takes the pasted address (or bare code) and finishes the sign-in. */
  async finish(pasted: string, signal?: AbortSignal): Promise<SignIn> {
    const r = await this.finishHeld(pasted, signal);
    if (r.held) this.keep(r.held);
    return r.result;
  }

  /**
   * Sprint 6 (S6-A1 b): finishes the sign-in with Google but keeps nothing yet. With `held`, the new sign-in can read
   * its own profile; `keep` then puts it in place of the one before, and dropping the handle forgets it (nothing is
   * revoked at Google: the same account may be his main sign-in).
   */
  async finishHeld(pasted: string, signal?: AbortSignal): Promise<{ result: SignIn; held?: HeldSignIn }> {
    const result = await this.exchange(pasted, signal);
    return typeof result === 'string' ? { result } : result;
  }

  /** Keeps a held sign-in in place of the one before. */
  keep(h: HeldSignIn): void {
    const t = this.held.get(h);
    if (!t) return;
    this.held.delete(h);
    this.store.setKv(this.key.refresh, t.refresh);
    this.keepScopes(t.granted);
    this.keepAccess({ access_token: t.access, expires_in: t.expiresIn });
    this.store.setKv(this.key.since, String(this.now().getTime()));
    this.store.deleteKv(this.key.ended);
  }

  private async exchange(pasted: string, signal?: AbortSignal): Promise<SignIn | { result: SignIn; held: HeldSignIn }> {
    const w = this.waiting;
    if (!w || !this.pending()) {
      this.waiting = undefined;
      return 'expired';
    }
    let code = pasted.trim();
    const address = pastedAddress(pasted);
    if (address) {
      let q: URLSearchParams;
      try {
        q = new URL(address).searchParams;
      } catch {
        return 'failed';
      }
      // The state proves this answer belongs to the link this program made.
      if (q.get('state') !== w.state) return 'state';
      if (q.get('error')) {
        this.waiting = undefined;
        return 'denied';
      }
      code = q.get('code') ?? '';
    }
    if (!code) return 'failed';
    this.waiting = undefined; // a code works once
    const res = await this.post(
      TOKEN_URL,
      {
        grant_type: 'authorization_code',
        code,
        code_verifier: w.verifier,
        client_id: this.clientId ?? '',
        client_secret: this.clientSecret ?? '',
        redirect_uri: REDIRECT,
      },
      signal,
    );
    if (!res.ok) return 'failed';
    const t = (await res.json()) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown };
    if (typeof t.refresh_token !== 'string' || !t.refresh_token) return 'failed';
    // If the owner unticked a read box, reading breaks: nothing is kept, and he is told why.
    // Without a scope list (Google always sends one) only reading is assumed.
    const granted = typeof t.scope === 'string' ? t.scope.split(/\s+/) : [...this.readScopes];
    if (!this.readScopes.every((s) => granted.includes(s))) return 'partial';
    if (typeof t.access_token !== 'string' || !t.access_token) return 'failed';
    const access = t.access_token;
    const handle: HeldSignIn = {
      profile: async (sig?: AbortSignal) => {
        if (!this.held.has(handle)) throw new Error('google request failed');
        const res = await this.fetchFn(PROFILE_URL, { method: 'GET', headers: { authorization: `Bearer ${access}` }, signal: limit(sig) });
        if (!res.ok) throw new Error('google request failed');
        this.clockFrom(res);
        return res.json();
      },
    };
    this.held.set(handle, { refresh: t.refresh_token, access, expiresIn: typeof t.expires_in === 'number' ? t.expires_in : 0, granted });
    return { result: this.writeScopes.length > 0 && this.writeScopes.every((s) => granted.includes(s)) ? 'connected' : 'read-only', held: handle };
  }

  /** Sprint 6 (S6-A1 b): deletes the sign-in here only, with no revoke at Google (the same account may be his main sign-in). */
  drop(): void {
    this.forget();
  }

  /** Revokes the sign-in at Google, then deletes it here whatever Google said. True when Google confirmed. */
  async disconnect(signal?: AbortSignal): Promise<boolean> {
    const refresh = this.store.getKv(this.key.refresh);
    try {
      if (!refresh) return false;
      return (await this.post(REVOKE_URL, { token: refresh }, signal)).ok;
    } catch {
      return false;
    } finally {
      this.forget();
      this.store.deleteKv(this.key.ended);
    }
  }

  /** One signed, read-only GET. Anything outside the read-only list is refused before it leaves. */
  async get(url: string, signal?: AbortSignal): Promise<unknown> {
    // Checked on the address as it will be sent: a path with ".." in it could end somewhere else.
    const path = url.split('?')[0] ?? '';
    if (!(READ_ONLY.test(url) || url === PROFILE_URL) || /\.\.|%2e|\\/i.test(path)) throw new Error('google request failed');
    for (let attempt = 1; ; attempt++) {
      const token = await this.token(signal);
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: limit(signal),
      });
      if (res.status === 401 && attempt === 1) {
        this.store.deleteKv(this.key.access); // stale early; get a new one and try once more
        continue;
      }
      if (!res.ok) throw new Error('google request failed');
      this.clockFrom(res);
      return res.json();
    }
  }

  /**
   * The one way to make a Google request that is not a GET (S2 law 6). Only the two exact
   * addresses, only with POST, only for a proposal of the matching kind that the approval
   * module has moved to `executing`, and only with both write scopes granted. Sent once:
   * never retried here. Resolves with Google's answer; throws when no answer came back.
   */
  async write(url: string, body: unknown, proposalId: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; reply?: unknown }> {
    const kind = url === MAIL_SEND_URL ? 'mail' : url === EVENT_INSERT_URL ? 'event' : undefined;
    const p = this.store.getProposal(proposalId);
    if (!kind || !p || p.kind !== kind || p.status !== 'executing') throw new Error('google request failed');
    if (!this.writeAllowed()) throw new Error('google is not connected');
    const token = await this.token(signal).catch((e: unknown) => {
      // Nothing has left yet, whatever went wrong with the sign-in: said apart from a send that got no answer.
      if (e instanceof Error && /google (is not connected|sign-in expired)/.test(e.message)) throw e;
      throw new Error(NOT_SENT);
    });
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body),
      signal: limit(signal, this.writeTimeoutMs),
    });
    // Not retried: a stale token gets renewed before the owner's next try.
    if (res.status === 401) this.store.deleteKv(this.key.access);
    if (!res.ok) return { ok: false, status: res.status };
    // Sprint 5 (S5-R1, R2): what Google says it made (the mail's id, the event's link). It went out whether or not this can be read.
    let reply: unknown;
    try {
      reply = await res.json();
    } catch {
      reply = undefined;
    }
    return { ok: true, status: res.status, reply };
  }

  /** Only the known scopes are kept, so the list cannot grow into something else. */
  private keepScopes(granted: string[]): void {
    this.store.setKv(this.key.scopes, this.scopes.filter((s) => granted.includes(s)).join(' '));
  }

  /** A working access token, renewed when it has run out. */
  private async token(signal?: AbortSignal): Promise<string> {
    const refresh = this.store.getKv(this.key.refresh);
    if (!this.configured() || !refresh) throw new Error('google is not connected');
    const access = this.store.getKv(this.key.access);
    const expiry = Number(this.store.getKv(this.key.expiry) ?? 0);
    if (access && expiry - EARLY_MS > this.now().getTime()) return access;
    const res = await this.post(
      TOKEN_URL,
      {
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: this.clientId ?? '',
        client_secret: this.clientSecret ?? '',
      },
      signal,
    );
    if (res.status === 400 || res.status === 401) {
      // Google no longer accepts the sign-in (removed, or expired). Keeping it would fail forever.
      this.forget();
      if (this.markEnd) this.store.setKv(this.key.ended, String(this.now().getTime()));
      throw new Error('google sign-in expired');
    }
    if (!res.ok) throw new Error('google request failed');
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown; scope?: unknown };
    const fresh = this.keepAccess(body);
    if (!fresh) throw new Error('google request failed');
    // A grant cut down at Google since the sign-in shows here; it can only shrink what is kept.
    if (typeof body.scope === 'string' && this.store.getKv(this.key.scopes) !== undefined) {
      const now = body.scope.split(/\s+/);
      this.keepScopes((this.store.getKv(this.key.scopes) ?? '').split(' ').filter((s) => now.includes(s)));
    }
    return fresh;
  }

  private keepAccess(t: { access_token?: unknown; expires_in?: unknown }): string | undefined {
    if (typeof t.access_token !== 'string' || !t.access_token) return undefined;
    const seconds = typeof t.expires_in === 'number' && t.expires_in > 0 ? t.expires_in : 0;
    this.store.setKv(this.key.access, t.access_token);
    this.store.setKv(this.key.expiry, String(this.now().getTime() + seconds * 1000));
    return t.access_token;
  }

  private forget(): void {
    for (const k of [this.key.refresh, this.key.access, this.key.expiry, this.key.scopes, this.key.since]) this.store.deleteKv(k);
    this.waiting = undefined;
  }

  private post(url: string, form: Record<string, string>, signal?: AbortSignal) {
    return this.fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      signal: limit(signal),
    });
  }
}

/** /stop or a slow Google, whichever comes first, ends the request. */
function limit(signal?: AbortSignal, ms = TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** One line of text from Google, safe to put in a list: no line breaks, no control characters, not too long. */
export function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
