import type { Store } from './store.js';
import type { GoogleAuth } from './google/oauth.js';
import { PROFILE_URL, oneLine } from './google/oauth.js';
import { mailIds, type Mail } from './google/gmail.js';
import { plain } from './followups.js';
import { withoutLinks } from './links.js';
import { pageText } from './picture.js';
import { dayKey, formatTime, formatWhen, inQuietHours } from './time.js';

/**
 * Sprint 6, milestone 4 (CR-14, S6-A1 to S6-A5): Jigri's own mail address, for sign-ups and bookings.
 *
 * Two ways, and the second wins as soon as it is connected (S6-A1):
 * - (a) "plus": his own Gmail address with "+jigri" before the @. His address is read once from Gmail's profile and
 *   kept (never guessed). Every read is tied to mail delivered to exactly that address by the app: the search holds
 *   `deliveredto:{address}`, and after reading, a mail counts only when the first Delivered-To line Gmail put on it is
 *   that address. A search word can therefore never widen what is read to his other mail.
 * - (b) "box": a second Google account he makes for Jigri and connects with `/connect errands`, read only (one scope,
 *   gmail.readonly). Its address is read from its profile too. All of its mail is errand mail.
 *
 * Law 4: whoever reads this mail (the runner through read_my_mail, the brain through read_mail with box "jigri", the
 * scheduler's look for new mail) gets it as outside text. The runner gives no search words at all. The scheduler's
 * line about a new mail is the app's own words around a cleaned sender and subject, kept in the chat as written from
 * outside text, and it never acts. Nothing is ever sent from the address.
 * Law 2: nothing here listens. The look for new mail is started by the scheduler's tick and runs off to the side.
 */

export const ERRAND_MAIL_TAG = 'jigri';
/** S6-A3: the runner reads at most this many mails per call, from at most this many minutes back, and calls at most this often per errand. */
export const ERRAND_MAIL_LIMITS = {
  letters: 5,
  minutesMax: 60,
  textMax: 1500,
  callsPerErrand: 10,
  /** S6-A4: the scheduler looks this often, at most. */
  everyMs: 30 * 60_000,
  /** S6-A4: lines about new mail on one of his days. */
  perDay: 3,
  senderMax: 60,
  subjectMax: 100,
} as const;

const HOUR_MS = 3_600_000;
/** After Google did not give an account's address, it is asked again only after this long. */
const LEARN_RETRY_MS = 10 * 60_000;
/** Ids one look asks Gmail for, and the most it opens; the rest wait for the next look. */
const LOOK_LIST = 100;
const LOOK_READ = 30;
/** Ids of mail already looked at, kept. */
const SEEN_KEEP = 300;
/** Mails waiting to be told, kept at most. */
const QUEUE_KEEP = 100;
/** Bytes of a mail's text decoded at most. */
const BODY_BYTES = 200_000;
const errName = (e: unknown) => (e instanceof Error ? e.name : 'error');

const KV = {
  off: 'errand_mail_off',
  /** His own address as Gmail's profile gave it, with the fingerprint of the sign-in it belongs to. */
  own: 'errand_mail_own',
  /** The mailbox of its own: its address, the same way. */
  box: 'errand_mail_box',
  state: 'errand_mail_state',
} as const;

export type ErrandMailWay = 'plus' | 'box';

/** The app's own words about its address. Fixed words around values the app checked. */
export const ERRAND_MAIL_TEXT = {
  /** S6-A4: one new mail. */
  line: (sender: string, subject: string) => `Mail at my address from ${sender}: "${subject}".`,
  /** S6-A4: the last line of a day, when more wait. */
  more: (n: number, today: boolean) => ` And ${n} more${today ? ' today' : ''}.`,
  help: '/errandmail  my own mail address for sign-ups, and which way it works. /errandmail off stops it. /connect errands gives me a mailbox of my own',
  notOn: 'My own mail address is switched off in this setup.',
  on: 'My own mail address is on: errands give it to sites, and I tell you when mail arrives there.',
  off: 'My own mail address is off: errands get no address, and I do not look at its mail. /errandmail on starts it again.',
  usage: 'Send /errandmail to see my address, /errandmail off or /errandmail on.',
  /** /connect errands */
  connectLink: (link: string) =>
    [
      'Open this link and sign in with the Gmail account you made for me, not your own. A private window keeps your own account out of the way. It asks for one permission: read its mail. I never send mail from it.',
      link,
      'After you press Allow, the browser shows a page that cannot load. That is expected. Copy the whole address from the address bar and send it to me here, within 10 minutes.',
    ].join('\n\n'),
  connectAgain: 'A mailbox of my own is already connected. To switch to another one, use this new link.',
  connected: (address: string) => `Connected. I now use ${address} for sign-ups and bookings, so that mail stays out of your inbox. I can only read it, never send from it. To go back: /disconnect errands.`,
  connectedNoAddress: 'Connected, but I could not read its address from Google yet. I try again when I need it. /errandmail shows it.',
  sameAccount: 'That is your own Google account, so I did not keep it: its whole inbox would count as mine. Make a separate free Gmail account for me and send /connect errands again.',
  partial: 'Google signed in without permission to read its mail, so nothing is connected. Send /connect errands again and allow the box.',
  disconnected: (fallback: string | undefined) =>
    `The mailbox of my own is disconnected. The sign-in is revoked at Google and deleted from this computer.${fallback ? ` I use ${fallback} again.` : ''}`,
  disconnectedUnsure: (fallback: string | undefined) =>
    `The mailbox of my own is disconnected and its sign-in deleted from this computer. Google did not confirm the revoke, so also remove this app at myaccount.google.com/permissions in that account.${fallback ? ` I use ${fallback} again.` : ''}`,
  notConnected: 'No mailbox of my own is connected. /errandmail shows the address I use.',
  /** A bare code with two sign-ins waiting: which one it belongs to cannot be told. */
  whichSignIn: 'Two Google sign-ins are waiting. Send the whole address from the address bar, not only the code, so I can tell which one it is for.',
} as const;

/** One mail at the errand address, as the runner is given it (S6-A3). */
export interface ErrandLetter {
  id: string;
  from: string;
  subject: string;
  /** Google's own time of the mail (internalDate). */
  at: Date;
  text: string;
}

/** What one errand is given (S6-A2, S6-A3): its address, and a read tied to it. */
export interface ErrandMailAccess {
  /** The address, or undefined when there is none now. */
  address(signal?: AbortSignal): Promise<string | undefined>;
  /** Why there is none, in words for the runner. */
  why(): string;
  /** The newest mail to the address from the last `minutes`, by Google's own times, at most 5. Throws fixed words. */
  read(minutes: number, signal?: AbortSignal): Promise<ErrandLetter[]>;
  /** The errand is over: mail its runner read is told again from now on. */
  end(): void;
}

interface Waiting {
  id: string;
  from: string;
  subject: string;
  at: number;
}

interface State {
  /** The mailbox this state belongs to: its way and its address. Another one starts afresh. */
  key: string;
  /** When the app started looking at this mailbox, by the PC's clock: mail older than this is never told. */
  created: number;
  /** Google's own time of the newest mail looked at, never past the moment of that look. The search asks from an hour before it. */
  from: number;
  seen: string[];
  /** When the last look started, by the PC's clock: only to space the looks 30 minutes apart. */
  lastLook?: number;
  queue: Waiting[];
  /** His day and how many lines went out on it. */
  day?: string;
  sent?: number;
}

const isWaiting = (v: unknown): v is Waiting =>
  typeof v === 'object' && v !== null && typeof (v as Waiting).id === 'string' && typeof (v as Waiting).from === 'string' && typeof (v as Waiting).subject === 'string' && typeof (v as Waiting).at === 'number';

/** "owner@gmail.com" becomes "owner+jigri@gmail.com". Undefined for anything that is not one plain address. */
export function plusAddress(own: string): string | undefined {
  const m = /^([A-Za-z0-9._%-]+)(?:\+[^@]*)?@([A-Za-z0-9.-]+\.[A-Za-z]{2,})$/.exec(own.trim());
  return m ? `${m[1]}+${ERRAND_MAIL_TAG}@${m[2]}`.toLowerCase() : undefined;
}

/** The address of a mail header line: the one in angle brackets, or the bare one, in lower case. */
export function addressOf(value: string): string | undefined {
  const t = value.trim();
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(t) ?? /^([^<>\s"]+@[^<>\s"]+)$/.exec(t);
  return m ? m[1]!.toLowerCase() : undefined;
}

type Header = { name?: unknown; value?: unknown };
interface Part {
  mimeType?: unknown;
  headers?: Header[];
  body?: { data?: unknown };
  parts?: Part[];
}
interface Message {
  id?: unknown;
  internalDate?: unknown;
  snippet?: unknown;
  payload?: Part;
}

const headers = (m: Message, name: string): string[] =>
  (m.payload?.headers ?? []).filter((h) => typeof h.name === 'string' && h.name.toLowerCase() === name && typeof h.value === 'string').map((h) => h.value as string);

/**
 * Way (a): a mail counts only when the first Delivered-To line on it is exactly the address. Gmail puts its own line on
 * top when it delivers; a sender can write more of them below it, and can write any To line, so neither of those is
 * taken as proof. A mail with no Delivered-To line at all (one he sent himself, a draft) never counts.
 */
export function deliveredTo(m: Message, address: string): boolean {
  const first = headers(m, 'delivered-to')[0];
  return first !== undefined && addressOf(first) === address.toLowerCase();
}

function decode(data: unknown): string {
  if (typeof data !== 'string' || !data) return '';
  try {
    return Buffer.from(data.slice(0, Math.ceil((BODY_BYTES * 4) / 3)), 'base64url').toString('utf8');
  } catch {
    return '';
  }
}

/** The first part of a kind, depth first. */
function partOf(p: Part | undefined, kind: string, depth = 0): Part | undefined {
  if (!p || depth > 8) return undefined;
  if (typeof p.mimeType === 'string' && p.mimeType.toLowerCase() === kind && typeof p.body?.data === 'string') return p;
  for (const c of p.parts ?? []) {
    const f = partOf(c, kind, depth + 1);
    if (f) return f;
  }
  return undefined;
}

/** A mail's words as plain text: its text part, else its HTML part with each link kept as text after its words. */
export function mailBody(m: Message): string {
  const textPart = partOf(m.payload, 'text/plain');
  if (textPart) return plain(decode(textPart.body?.data).replace(/\r/g, '').replace(/\n+/g, ' \n '));
  const htmlPart = partOf(m.payload, 'text/html');
  if (htmlPart) {
    const html = decode(htmlPart.body?.data).replace(/<a\b[^>]*?\bhref\s*=\s*["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, words: string) => `${words} (${href.replace(/&amp;/g, '&')})`);
    return plain(pageText(html, BODY_BYTES, ' '));
  }
  return typeof m.snippet === 'string' ? plain(m.snippet) : '';
}

/** Words cut at `n` characters, with "…" when cut. */
const cutAt = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * Words from a mail that go into a line of the app's own (S6-A4): one line, quote marks turned, nothing he could tap
 * (a link is taken out, a domain broken, an @ written out, a command's slash turned), cut to `max`.
 */
export function lineWords(raw: string, max: number): string {
  const one = plain(raw).replace(/["“”„‟«»〝〞＂]/g, "'");
  const tame = withoutLinks(one.replace(/@/g, ' at ')).replace(/(^|[^\p{L}\p{N}_<>])\/(?=\p{L})/gu, '$1∕');
  return cutAt(plain(tame), max);
}

/** The sender as the line names it: the name the sender gave, else the address. Both are the sender's own words. */
export function senderShown(from: string): string {
  const name = from.replace(/<[^>]*>/g, '').replace(/^["'\s]+|["'\s]+$/g, '').trim();
  return lineWords(name || addressOf(from) || from || 'someone', ERRAND_MAIL_LIMITS.senderMax) || 'someone';
}

/** The brain's search for way (a), so it cannot leave the tied search: no brackets, no OR, no other address search. */
export function tamedSearch(q: string): string {
  return plain(q)
    .replace(/[(){}]/g, ' ')
    .replace(/\b(OR|AND)\b/g, ' ')
    .replace(/(^|\s)-?(deliveredto|to|cc|bcc|in|label|is|category|list):\S*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export class ErrandMail {
  /** The look being made now, so two never run at once. */
  private working: Promise<void> | undefined;
  private flights = new Set<AbortController>();
  /** S6-A4: ids the runner of the errand running now has read: not told while it runs. */
  private runnerRead = new Set<string>();
  private errandOn = 0;
  private lastFailureAt = -Infinity;
  private learning: { own?: Promise<string | undefined>; box?: Promise<string | undefined> } = {};
  /** When reading an address from Google last failed, per account: not tried again for a while, so no message waits on it each time. */
  private failedAt: { own?: number; box?: number } = {};

  constructor(
    private store: Store,
    /** His own Google sign-in: way (a). */
    private main: GoogleAuth | undefined,
    /** The mailbox of its own (`/connect errands`): way (b). */
    readonly box: GoogleAuth | undefined,
    private tz: string,
    private now: () => Date = () => new Date(),
  ) {}

  /** `/errandmail off` keeps it off across restarts. */
  switchedOn(): boolean {
    return this.store.getKv(KV.off) !== '1';
  }

  setOn(on: boolean): void {
    if (on) this.store.deleteKv(KV.off);
    else {
      this.store.setKv(KV.off, '1');
      this.stop();
    }
    this.store.audit('mail', `errand mail switched ${on ? 'on' : 'off'}`);
  }

  /** Which way is in use now: the mailbox of its own as soon as it is connected, else "+jigri" on his own. Undefined: Google is off. */
  way(): ErrandMailWay | undefined {
    if (this.box?.connected()) return 'box';
    if (this.main?.connected()) return 'plus';
    return undefined;
  }

  /** The account read in the way in use. */
  private auth(): GoogleAuth | undefined {
    const w = this.way();
    return w === 'box' ? this.box : w === 'plus' ? this.main : undefined;
  }

  /** An address kept for this sign-in, without asking Google. */
  private kept(which: 'own' | 'box'): string | undefined {
    const auth = which === 'own' ? this.main : this.box;
    const grant = auth?.grant();
    if (!grant) return undefined;
    try {
      const v = JSON.parse(this.store.getKv(KV[which]) ?? 'null') as { grant?: unknown; address?: unknown } | null;
      return v && v.grant === grant && typeof v.address === 'string' ? v.address : undefined;
    } catch {
      return undefined;
    }
  }

  /** Reads an account's own address from Gmail's profile, once per sign-in, and keeps it. Never guessed. */
  private learn(which: 'own' | 'box', signal?: AbortSignal): Promise<string | undefined> {
    const have = this.kept(which);
    if (have) return Promise.resolve(have);
    const auth = which === 'own' ? this.main : this.box;
    if (!auth?.connected()) return Promise.resolve(undefined);
    const failed = this.failedAt[which];
    if (failed !== undefined && Date.now() - failed < LEARN_RETRY_MS && Date.now() >= failed) return Promise.resolve(undefined);
    return (this.learning[which] ??= (async () => {
      try {
        const grant = auth.grant();
        const p = (await auth.get(PROFILE_URL, signal).catch((e: unknown) => {
          this.store.audit('error', `errand mail: the address could not be read from Google (${errName(e)})`);
          return {};
        })) as { emailAddress?: unknown };
        const address = typeof p.emailAddress === 'string' ? addressOf(p.emailAddress) : undefined;
        if (!address || !grant || auth.grant() !== grant) {
          if (!signal?.aborted) this.failedAt[which] = Date.now();
          return undefined;
        }
        this.failedAt[which] = undefined;
        this.store.setKv(KV[which], JSON.stringify({ grant, address }));
        this.store.audit('mail', `errand mail: the ${which === 'own' ? 'address of his own account' : 'address of the mailbox of its own'} was read from Google`);
        return address;
      } finally {
        this.learning[which] = undefined;
      }
    })());
  }

  /** Forgets what was learned of the mailbox of its own (at its connect and disconnect). */
  forgetBox(): void {
    this.store.deleteKv(KV.box);
    this.failedAt.box = undefined;
  }

  /** Forgets his own address (at /disconnect google and a new sign-in of his). */
  forgetOwn(): void {
    this.store.deleteKv(KV.own);
    this.failedAt.own = undefined;
  }

  /**
   * The address in use now (S6-A1), or undefined when it is off or Google is not connected. The mailbox of its own
   * counts only when its address is not his own (the same account connected twice would make all his mail errand mail).
   */
  async address(signal?: AbortSignal): Promise<string | undefined> {
    if (!this.switchedOn()) return undefined;
    const r = await this.resolve(signal);
    return r?.address;
  }

  /** The way and the address, read when not known yet. */
  private async resolve(signal?: AbortSignal): Promise<{ way: ErrandMailWay; address: string; auth: GoogleAuth } | undefined> {
    const way = this.way();
    if (way === 'box') {
      const address = await this.learn('box', signal);
      const own = this.main?.connected() ? await this.learn('own', signal).catch(() => undefined) : undefined;
      if (address && address !== own) return { way, address, auth: this.box! };
      if (address && address === own) this.store.audit('mail', 'errand mail: the mailbox of its own is his own account; it is not used');
      // A mailbox whose address cannot be read (or is his own) is not used: way (a), if his own is connected.
      if (!this.main?.connected()) return undefined;
    } else if (way !== 'plus') return undefined;
    const own = await this.learn('own', signal);
    const plus = own ? plusAddress(own) : undefined;
    return plus && this.main ? { way: 'plus', address: plus, auth: this.main } : undefined;
  }

  /** The address now, or undefined, waiting at most `ms` for Google to give it the first time. Never throws. */
  async addressSoon(ms: number): Promise<string | undefined> {
    if (!this.switchedOn() || !this.way()) return undefined;
    return (await this.resolveSoon(ms))?.address;
  }

  /** The way and the address, waiting at most `ms`, whether it is on or off. Never throws. */
  private async resolveSoon(ms: number): Promise<{ way: ErrandMailWay; address: string } | undefined> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      return await Promise.race([this.resolve(ctl.signal), new Promise<undefined>((go) => ctl.signal.addEventListener('abort', () => go(undefined), { once: true }))]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(t);
    }
  }

  /**
   * Right after `/connect errands`: the new mailbox's address, read from its profile, and whether it is his own account
   * (then all his mail would be errand mail, and it must not be kept). `unknown`: its address could not be read yet.
   */
  async checkBox(ms: number): Promise<{ kind: 'ok'; address: string } | { kind: 'same' } | { kind: 'unknown' }> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const box = await this.learn('box', ctl.signal).catch(() => undefined);
      if (!box) return { kind: 'unknown' };
      const own = this.main?.connected() ? await this.learn('own', ctl.signal).catch(() => undefined) : undefined;
      return own === box ? { kind: 'same' } : { kind: 'ok', address: box };
    } finally {
      clearTimeout(t);
    }
  }

  /** The address known now, without asking Google: for lines that must not wait. */
  knownAddress(): string | undefined {
    if (!this.switchedOn()) return undefined;
    const way = this.way();
    if (way === 'box') {
      const b = this.kept('box');
      if (b && b !== this.kept('own')) return b;
    }
    const own = this.main?.connected() ? this.kept('own') : undefined;
    return own ? plusAddress(own) : undefined;
  }

  /** Why there is no address, in words for the runner or the brain. */
  why(): string {
    if (!this.switchedOn()) return 'he has switched the mail address off (/errandmail off)';
    if (!this.way()) return 'Google is not connected, so there is no mail address';
    return 'the mail address could not be read from Google just now';
  }

  /**
   * The ids of the mail to the address that a search finds, newest first, with each mail read (`format`), and only
   * the mail tied to the address kept (way a). The search always holds the address in way (a).
   */
  private async find(
    r: { way: ErrandMailWay; address: string; auth: GoogleAuth },
    words: string,
    max: number,
    format: 'full' | 'metadata',
    signal?: AbortSignal,
  ): Promise<{ msgs: Message[]; read: string[]; listed: string[]; more: boolean }> {
    const q = r.way === 'plus' ? `deliveredto:${r.address} ${words}`.trim() : words.trim();
    const listed = await mailIds(r.auth, q, max, signal);
    return { ...(await this.open(r, listed.ids, format, signal)), listed: listed.ids, more: listed.more };
  }

  /** Opens mails by id. `read`: the ids that could be read; `msgs`: of those, the ones tied to the address. */
  private async open(r: { way: ErrandMailWay; address: string; auth: GoogleAuth }, ids: string[], format: 'full' | 'metadata', signal?: AbortSignal): Promise<{ msgs: Message[]; read: string[] }> {
    const fields = format === 'full' ? 'format=full' : 'format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Delivered-To';
    const got = await Promise.allSettled(ids.map((id) => r.auth.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?${fields}`, signal) as Promise<Message>));
    const read = got.flatMap((x, i) => (x.status === 'fulfilled' ? [{ ...x.value, id: ids[i] }] : []));
    const failed = got.find((x) => x.status === 'rejected');
    if (read.length === 0 && failed) throw failed.reason;
    // Way (a): only mail Gmail delivered to exactly that address, whatever the search found.
    const tied = r.way === 'plus' ? read.filter((m) => deliveredTo(m, r.address)) : read;
    if (tied.length < read.length) this.store.audit('mail', `errand mail: ${read.length - tied.length} mail(s) found by the search were not delivered to the errand address and were not used`);
    return { msgs: tied, read: read.map((m) => String(m.id)) };
  }

  /**
   * S6-A3: the runner's read. The newest mail to the address from the last `minutes` (at most 60) by Google's own time
   * of each mail, at most 5. No search words come from the runner. Throws fixed words.
   */
  async read(minutes: number, signal?: AbortSignal): Promise<ErrandLetter[]> {
    const r = this.switchedOn() ? await this.resolve(signal).catch(() => undefined) : undefined;
    if (!r) throw new Error('no errand address');
    const m = Math.max(1, Math.min(ERRAND_MAIL_LIMITS.minutesMax, Math.round(minutes)));
    const since = this.now().getTime() - m * 60_000;
    // A minute earlier in the search: Google's own time of each mail decides below.
    const { msgs } = await this.find(r, `after:${Math.floor(since / 1000) - 60}`, 10, 'full', signal);
    const letters = msgs
      .map((x) => ({ x, at: Number(x.internalDate) }))
      .filter(({ at }) => Number.isFinite(at) && at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, ERRAND_MAIL_LIMITS.letters)
      .map(({ x, at }) => ({
        id: String(x.id),
        from: oneLine(headers(x, 'from')[0], 200),
        subject: oneLine(headers(x, 'subject')[0], 300),
        at: new Date(at),
        text: cutAt(mailBody(x), ERRAND_MAIL_LIMITS.textMax),
      }));
    this.store.audit('mail', `errand mail: read for an errand, ${letters.length} mail(s)`);
    return letters;
  }

  /** S6-A4: read_mail with box "jigri", for the brain. Senders, subjects, dates and preview lines, as read_mail gives them. */
  async list(q: string, signal?: AbortSignal): Promise<Mail[]> {
    const r = this.switchedOn() ? await this.resolve(signal) : undefined;
    if (!r) throw new Error('no errand address');
    const { msgs } = await this.find(r, r.way === 'plus' ? tamedSearch(q) : plain(q).slice(0, 200), 10, 'metadata', signal);
    this.store.audit('mail', `errand mail read, ${msgs.length} message(s), senders, subjects and preview lines only`);
    return msgs.map((x) => {
      const ms = Number(x.internalDate);
      return {
        from: oneLine(headers(x, 'from')[0], 120),
        subject: oneLine(headers(x, 'subject')[0], 200),
        date: Number.isFinite(ms) && ms > 0 ? new Date(ms) : undefined,
        snippet: oneLine(typeof x.snippet === 'string' ? x.snippet.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? '') : '', 300),
      };
    });
  }

  /** S6-A2, A3: what one errand is given. Mail its runner reads is not told while it runs (S6-A4). */
  forErrand(): ErrandMailAccess {
    this.errandOn++;
    let open = true;
    const mine = new Set<string>();
    return {
      address: (signal) => this.address(signal),
      why: () => this.why(),
      read: async (minutes, signal) => {
        const got = await this.read(minutes, signal);
        for (const l of got) {
          mine.add(l.id);
          this.runnerRead.add(l.id);
        }
        return got;
      },
      end: () => {
        if (!open) return;
        open = false;
        this.errandOn = Math.max(0, this.errandOn - 1);
        if (this.errandOn === 0) this.runnerRead.clear();
      },
    };
  }

  // ---------- S6-A4: the look for new mail, every 30 minutes ----------

  /**
   * Scheduler tick. Starts a look when 30 minutes have passed since the last one (never while it is off or Google is
   * not connected), not waited for, then tells what waits, never from 22:00 to 07:00. Never throws.
   */
  async tick(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    try {
      if (!this.switchedOn() || !this.way()) return;
      const st = this.state();
      if (!this.working && (st?.lastLook === undefined || now.getTime() - st.lastLook >= ERRAND_MAIL_LIMITS.everyMs || now.getTime() < st.lastLook)) this.poke();
      if (!inQuietHours(now, this.tz)) await this.deliver(now, send);
    } catch (e) {
      if (now.getTime() - this.lastFailureAt >= 600_000 || now.getTime() < this.lastFailureAt) {
        this.lastFailureAt = now.getTime();
        this.store.audit('error', `errand mail: a line was not sent (${errName(e)}), trying again each tick`);
      }
    }
  }

  /** Resolves when no look is being made. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.working) await this.working;
  }

  /** Shutdown and /errandmail off: a look being made now is given up. */
  stop(): void {
    for (const c of this.flights) c.abort();
  }

  /** When the last look started (PC clock), for /errandmail. */
  lastLook(): Date | undefined {
    const t = this.state()?.lastLook;
    return t === undefined ? undefined : new Date(t);
  }

  private poke(): void {
    this.working = this.look()
      .catch((e) => this.store.audit('error', `errand mail look: ${errName(e)}`))
      .finally(() => (this.working = undefined));
  }

  /**
   * One look: the ids of the mail to the address since the place (and the hour before it, for mail Google lists late),
   * the ones not looked at yet opened (senders and subjects only), oldest first, at most 30. Which mail is new is told
   * by Google's ids and Google's own times, never by the PC's clock; only mail newer than when the app started looking
   * at this mailbox is ever told.
   */
  private async look(): Promise<void> {
    const ctl = new AbortController();
    this.flights.add(ctl);
    const started = this.now().getTime();
    try {
      const r = await this.resolve(ctl.signal);
      if (!r) return;
      const key = `${r.way}:${r.address}`;
      let st = this.state();
      // A new mailbox (another way, another address) starts from now: its old mail is never told.
      if (!st || st.key !== key) st = { key, created: started, from: started, seen: [], queue: [] };
      this.write({ ...st, lastLook: started });
      const q = `${r.way === 'plus' ? `deliveredto:${r.address} ` : ''}after:${Math.floor((st.from - HOUR_MS) / 1000)}`;
      const listed = await mailIds(r.auth, q, LOOK_LIST, ctl.signal);
      const seen = new Set(st.seen);
      const notSeen = listed.ids.filter((id) => !seen.has(id));
      // Gmail lists newest first: the last ones are the oldest, and they are opened first.
      const unread = notSeen.slice(-LOOK_READ);
      const { msgs, read } = unread.length ? await this.open(r, unread, 'metadata', ctl.signal) : { msgs: [] as Message[], read: [] as string[] };
      if (ctl.signal.aborted) return;
      const cur = this.state();
      if (!cur || cur.key !== key) return;
      const fresh: Waiting[] = [];
      let newest = cur.from;
      for (const m of msgs) {
        const at = Number(m.internalDate);
        if (!Number.isFinite(at) || at <= 0) continue;
        newest = Math.max(newest, Math.min(started, at));
        if (at > cur.created && !cur.queue.some((w) => w.id === m.id)) fresh.push({ id: String(m.id), from: oneLine(headers(m, 'from')[0], 200), subject: oneLine(headers(m, 'subject')[0], 300), at });
      }
      fresh.sort((a, b) => a.at - b.at);
      // Every id opened is known from now on, also one that was not delivered to the address (way a). The place moves
      // on only when nothing listed is left unread.
      const whole = read.length === notSeen.length;
      this.write({ ...cur, from: whole ? newest : cur.from, seen: [...cur.seen, ...read].slice(-SEEN_KEEP), queue: [...cur.queue, ...fresh].slice(-QUEUE_KEEP) });
      this.store.audit('mail', `errand mail: looked for new mail, ${fresh.length} new, senders and subjects only`);
    } catch (e) {
      if (ctl.signal.aborted) return;
      this.store.audit('error', `errand mail: the look for new mail could not run (${errName(e)})`);
    } finally {
      this.flights.delete(ctl);
    }
  }

  /**
   * S6-A4: one line per mail in the app's own words, at most 3 lines on one of his days; the third, when more wait,
   * counts them ("And 4 more today."). Mail the runner of a running errand read waits until that errand is over.
   * Marked as told before it leaves, put back when the send fails.
   */
  private async deliver(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    for (;;) {
      const st = this.state();
      if (!st || st.queue.length === 0) return;
      const today = dayKey(now, this.tz);
      const sent = st.day === today ? (st.sent ?? 0) : 0;
      if (sent >= ERRAND_MAIL_LIMITS.perDay) return;
      const ready = st.queue.filter((w) => !(this.errandOn > 0 && this.runnerRead.has(w.id)));
      if (ready.length === 0) return;
      const last = sent === ERRAND_MAIL_LIMITS.perDay - 1 && ready.length > 1;
      const first = ready[0]!;
      const told = last ? ready : [first];
      const rest = told.slice(1);
      const line =
        ERRAND_MAIL_TEXT.line(senderShown(first.from), lineWords(first.subject, ERRAND_MAIL_LIMITS.subjectMax) || '(no subject)') +
        (rest.length ? ERRAND_MAIL_TEXT.more(rest.length, rest.every((w) => dayKey(new Date(w.at), this.tz) === today)) : '');
      const ids = new Set(told.map((w) => w.id));
      this.write({ ...st, queue: st.queue.filter((w) => !ids.has(w.id)), day: today, sent: sent + 1 });
      try {
        await send(line);
      } catch (e) {
        const back = this.state();
        if (back) this.write({ ...back, queue: [...told, ...back.queue.filter((w) => !ids.has(w.id))], day: today, sent });
        throw e;
      }
      this.store.audit('job', `errand mail: told him of ${told.length} new mail(s)`);
    }
  }

  private state(): State | undefined {
    try {
      const v = JSON.parse(this.store.getKv(KV.state) ?? 'null') as State | null;
      if (!v || typeof v.key !== 'string' || typeof v.created !== 'number' || typeof v.from !== 'number' || !Array.isArray(v.seen)) return undefined;
      return { ...v, seen: v.seen.filter((x) => typeof x === 'string'), queue: Array.isArray(v.queue) ? v.queue.filter(isWaiting) : [] };
    } catch {
      return undefined;
    }
  }

  private write(st: State): void {
    this.store.setKv(KV.state, JSON.stringify(st));
  }

  /** S6-A5: /errandmail. */
  async command(args: string[]): Promise<string> {
    const a = args[0];
    if (a === 'off') {
      this.setOn(false);
      return ERRAND_MAIL_TEXT.off;
    }
    if (a === 'on') {
      this.setOn(true);
      return ERRAND_MAIL_TEXT.on;
    }
    if (a !== undefined) return ERRAND_MAIL_TEXT.usage;
    const on = this.switchedOn();
    const way = this.way();
    // A mailbox of its own whose address cannot be read, or that is his own account, is not used: then it is "+jigri".
    const r = way ? await this.resolveSoon(8000) : undefined;
    const address = r?.address;
    const usedWay = r?.way ?? way;
    const lines: string[] = [];
    if (!way) lines.push('My own mail address: none now. Google is not connected; send /connect google, or /connect errands for a mailbox of my own.');
    else if (!address) lines.push('My own mail address: I could not read it from Google just now. Try again in a minute.');
    else lines.push(`My own mail address: ${address}${on ? '' : ' (off now)'}`);
    if (usedWay === 'plus')
      lines.push('Way: your own Gmail with "+jigri". Its mail lands in your inbox too, and a site sees your real address; some sites refuse a "+". For a mailbox of my own, make a free Gmail account for me and send /connect errands.');
    else if (usedWay === 'box') lines.push('Way: a mailbox of my own, connected with /connect errands. Its mail stays out of your inbox. /disconnect errands goes back to "+jigri" on your own.');
    lines.push(on ? 'It is on. /errandmail off stops it.' : 'It is off: errands get no address and I do not look at its mail. /errandmail on starts it.');
    const last = this.lastLook();
    lines.push(last ? `Last looked for new mail: ${dayKey(last, this.tz) === dayKey(this.now(), this.tz) ? formatTime(last, this.tz) : formatWhen(last, this.tz)}.` : 'Not looked for new mail yet.');
    lines.push('Nothing is ever sent from this address.');
    return lines.join('\n');
  }
}
