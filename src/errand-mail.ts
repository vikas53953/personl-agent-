import type { Store } from './store.js';
import type { GoogleAuth, HeldSignIn } from './google/oauth.js';
import { PROFILE_URL, oneLine } from './google/oauth.js';
import { mailIds } from './google/gmail.js';
import { plain } from './followups.js';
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
/** S6-A3: the runner reads at most this many mails per call, and calls at most this often per errand. */
export const ERRAND_MAIL_LIMITS = {
  letters: 5,
  /** The longest look back of a read outside an errand (read(minutes)). */
  minutesMax: 60,
  textMax: 1500,
  callsPerErrand: 10,
  /** S6-A3: an errand reads mail Google received since it began, less this much. */
  startSlackMs: 60_000,
  /** S6-A3: when nothing has come yet, read_my_mail waits this long for it, looking again every few seconds. */
  waitMs: 20_000,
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
/** A8: bytes of a mail's text decoded at most, and characters of its HTML read at most. */
const BODY_BYTES = 100_000;
const MAIL_HTML_MAX = 100_000;
/** S6-A3: a link's address up to this long stays beside its words; a longer one is listed after the words. */
const LINK_INLINE_MAX = 80;
const LINKS_MAX = 8;
const LINK_MAX = 1000;
/** S6-A3 (B3): every search reads Spam too (a first mail from a new site often lands there), never Trash. */
const WHERE = 'in:anywhere -in:trash';
const errName = (e: unknown) => (e instanceof Error ? e.name : 'error');

const KV = {
  off: 'errand_mail_off',
  /** His own address as Gmail's profile gave it, with the fingerprint of the sign-in it belongs to. */
  own: 'errand_mail_own',
  /** The mailbox of its own: its address, the same way. */
  box: 'errand_mail_box',
  state: 'errand_mail_state',
  /** Ids of mail an errand's runner read: never told (choice 25). */
  read: 'errand_mail_read',
  /** The ended sign-in of the mailbox of its own was told to him. */
  endedTold: 'errand_mail_ended_told',
  /** A line of the app's own waiting to be told (the mailbox turned out to be his own account). */
  notice: 'errand_mail_notice',
  /** The last look for new mail: when (PC clock) and whether it worked. */
  last: 'errand_mail_last',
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
  /** S6-A1: his own Google is not connected, so the new mailbox cannot be compared with it yet. */
  connectedUnchecked: (address: string) =>
    `Connected ${address}, but I cannot check yet that it is not your own account, because your own Google is not connected. I use it as soon as you send /connect google and I have checked it; until then errands get no mail address.`,
  /** S6-A1: an address could not be read from Google, so the new sign-in is not kept. */
  notChecked: (before: string | undefined) =>
    `I could not check with Google that this is not your own account, so I did not keep it.${before ? ` The mailbox I had, ${before}, stays in use.` : ''} Send /connect errands again in a minute.`,
  sameAccount: 'That is your own Google account, so I did not keep it: its whole inbox would count as mine. Make a separate free Gmail account for me and send /connect errands again.',
  /** B7: the mailbox that was working stays. */
  sameKept: (before: string) => ` The mailbox I had, ${before}, stays in use.`,
  /** S6-A1: his own account, connected now, is the same as the mailbox: the mailbox is dropped here (not revoked at Google). */
  sameLater: 'The mailbox connected for me is your own Google account, so I no longer use it and deleted its sign-in from this computer. Make a separate free Gmail account for me and send /connect errands.',
  /** S6-A1: the mailbox that waited for his own account is checked now. */
  checkedNow: (address: string) => ` My own mailbox, ${address}, is checked and in use now.`,
  /** S6-A1: Google ended the mailbox's sign-in (fixed words of the row). */
  ended: "My mailbox's sign-in ended. Send /connect errands to renew it, or /disconnect errands to use your own address with +jigri.",
  partial: 'Google signed in without permission to read its mail, so nothing is connected. Send /connect errands again and allow the box.',
  disconnected: (fallback: string | undefined) =>
    `The mailbox of my own is disconnected. The sign-in is revoked at Google and deleted from this computer.${fallback ? ` I use ${fallback} again.` : ''}`,
  disconnectedUnsure: (fallback: string | undefined) =>
    `The mailbox of my own is disconnected and its sign-in deleted from this computer. Google did not confirm the revoke, so also remove this app at myaccount.google.com/permissions in that account.${fallback ? ` I use ${fallback} again.` : ''}`,
  /** /disconnect errands after Google ended its sign-in: there is nothing left to revoke. */
  disconnectedEnded: (fallback: string | undefined) => `Done: I no longer wait for my mailbox.${fallback ? ` I use ${fallback} again.` : ''}`,
  notConnected: 'No mailbox of my own is connected. /errandmail shows the address I use.',
  /** A bare code with two sign-ins waiting: which one it belongs to cannot be told. */
  whichSignIn: 'Two Google sign-ins are waiting. Send the whole address from the address bar, not only the code, so I can tell which one it is for.',
  /** B6: a pasted sign-in address that belongs to no sign-in waiting now. */
  noSignInWaits: 'That sign-in address is for no sign-in I am waiting for (each one runs out after 10 minutes, and a restart ends it). Send /connect google again for your own Google, or /connect errands for my mailbox, and use the new link.',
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
  /**
   * The newest mail to the address that Google received since this errand began (less one minute), by Google's own
   * times, at most 5. `minutes` can only narrow it. Throws NoErrandAddress when there is no address now, else fixed words.
   */
  read(minutes?: number, signal?: AbortSignal): Promise<ErrandLetter[]>;
  /** The errand is over. */
  end(): void;
}

/** There is no errand address now (switched off, Google off, a mailbox not checked or ended): why() says why. */
export class NoErrandAddress extends Error {
  constructor() {
    super('no errand address');
  }
}

/** Law 7 (S6-A3): hides every saved password of the vault in texts (src/vault.ts, Vault.hide). Throws when it cannot check. */
export type MailHider = (texts: readonly string[]) => Promise<string[]>;

/** One mail at the errand address as the brain's read_mail with box "jigri" gives it (S6-A4): with its text. */
export interface JigriMail {
  from: string;
  subject: string;
  date: Date | undefined;
  text: string;
}

interface Waiting {
  id: string;
  from: string;
  subject: string;
  at: number;
}

interface State {
  /** The mailbox this state belongs to: its way and its address. Another one starts afresh, keeping what waits to be told. */
  key: string;
  /** Google's time from which mail of this mailbox is told: when it was connected (way b) or first looked at. */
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

/** HTML entities a mail uses; the ones that only fill the preview line with nothing (zero-width) give nothing. */
const MAIL_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', middot: '·', bull: '·', copy: '©', reg: '®', trade: '™', zwnj: '', zwj: '', shy: '', lrm: '', rlm: '' };
function entities(t: string): string {
  return t.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, e: string) => {
    const k = e.toLowerCase();
    if (!k.startsWith('#')) return MAIL_ENTITIES[k] ?? all;
    const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}
/** Characters a person does not see (zero-width, direction marks, the preheader's fillers U+034F and U+00AD): left out. */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;

/** Tags whose content is never shown, and tags that hold nothing (no end tag). */
const NEVER_SHOWN = new Set(['head', 'style', 'script', 'title', 'template', 'noscript', 'xml', 'svg', 'object', 'iframe']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'o:p']);
const BLOCK = new Set(['br', 'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'section', 'header', 'footer', 'center', 'dt', 'dd']);
const CELL = new Set(['td', 'th']);

/** The name and attributes of one tag's inside ("a href=x style='y'"), read in one pass. */
function tagOf(inner: string): { name: string; end: boolean; attrs: Map<string, string> } {
  let i = 0;
  const n = inner.length;
  const end = inner[0] === '/';
  if (end) i++;
  let name = '';
  while (i < n && !/[\s/>]/.test(inner[i]!)) name += inner[i++]!.toLowerCase();
  const attrs = new Map<string, string>();
  while (i < n) {
    while (i < n && /[\s/]/.test(inner[i]!)) i++;
    let key = '';
    while (i < n && !/[\s=/>]/.test(inner[i]!)) key += inner[i++]!.toLowerCase();
    while (i < n && /\s/.test(inner[i]!)) i++;
    let value = '';
    if (inner[i] === '=') {
      i++;
      while (i < n && /\s/.test(inner[i]!)) i++;
      const q = inner[i];
      if (q === '"' || q === "'") {
        const close = inner.indexOf(q, i + 1);
        value = close < 0 ? inner.slice(i + 1) : inner.slice(i + 1, close);
        i = close < 0 ? n : close + 1;
      } else {
        const start = i;
        while (i < n && !/\s/.test(inner[i]!)) i++;
        value = inner.slice(start, i);
      }
    }
    if (key && !attrs.has(key)) attrs.set(key, value);
    if (!key && i < n) i++;
  }
  return { name, end, attrs };
}

/** True when an element is hidden from the reader: display none, no size, no opacity, the preheader, `hidden`. */
function hiddenByStyle(attrs: Map<string, string>): boolean {
  if (attrs.has('hidden')) return true;
  const style = (attrs.get('style') ?? '').toLowerCase().replace(/\s+/g, '');
  if (/(^|;)display:none|(^|;)visibility:hidden|(^|;)opacity:0(\.0*)?(;|$|!)|(^|;)(max-)?height:0(px|em|%)?(;|$|!)|(^|;)(max-)?width:0(px|em|%)?(;|$|!)|(^|;)font-size:0(px|em|%|pt)?(;|$|!)|mso-hide:all/.test(style)) return true;
  const cls = (attrs.get('class') ?? '').toLowerCase();
  return /\b(preheader|preview-?text|hidden)\b/.test(cls);
}

/** One link of a mail's text: the words it has and where it goes. */
interface MailLink {
  words: string;
  href: string;
}

/**
 * A mail's HTML as a person reads it (S6-A3), in one pass over the text with no pattern that can go back on itself
 * (A8: time grows with the length, never faster): comments, the head, styles and scripts left out; hidden parts
 * (display:none, no size, the preheader) left out; a line break at each block; only links that have words, each kept
 * with its words. At most MAIL_HTML_MAX characters of the HTML are read.
 */
function htmlRead(htmlIn: string): { text: string; links: MailLink[] } {
  const html = (htmlIn.length > MAIL_HTML_MAX ? htmlIn.slice(0, MAIL_HTML_MAX) : htmlIn).replace(/\uE000/g, '');
  const lower = html.toLowerCase();
  const out: string[] = [];
  const links: MailLink[] = [];
  /** Open elements that hide what is in them, by name, with how deep each is. */
  const hiding: string[] = [];
  let link: { href: string; start: number } | undefined;
  let i = 0;
  const n = html.length;
  const put = (t: string) => {
    if (hiding.length === 0) out.push(t);
  };
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      put(html.slice(i));
      break;
    }
    if (lt > i) put(html.slice(i, lt));
    if (lower.startsWith('<!--', lt)) {
      const close = lower.indexOf('-->', lt + 4);
      i = close < 0 ? n : close + 3;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) break; // a tag that never closes: the rest is not text
    const tag = tagOf(html.slice(lt + 1, gt));
    i = gt + 1;
    if (!tag.name || tag.name.startsWith('!') || tag.name.startsWith('?')) continue;
    if (!tag.end && NEVER_SHOWN.has(tag.name)) {
      const close = lower.indexOf(`</${tag.name}`, i);
      i = close < 0 ? n : (html.indexOf('>', close) < 0 ? n : html.indexOf('>', close) + 1);
      continue;
    }
    if (tag.end) {
      const at = hiding.lastIndexOf(tag.name);
      if (at >= 0) {
        hiding.length = at;
        continue;
      }
      if (tag.name === 'a' && link) {
        const words = out.slice(link.start).join('');
        out.length = link.start;
        const shown = entities(words).replace(UNSEEN, '').replace(/\s+/g, ' ').trim();
        if (shown && hiding.length === 0) {
          links.push({ words: shown, href: link.href });
          out.push(` \uE000${links.length - 1}\uE000 `);
        }
        link = undefined;
        continue;
      }
    } else if (!VOID.has(tag.name) && (hiding.length > 0 || hiddenByStyle(tag.attrs))) {
      hiding.push(tag.name);
      continue;
    } else if (tag.name === 'a') {
      const href = entities(tag.attrs.get('href') ?? '').trim();
      link = /^https?:\/\//i.test(href) && hiding.length === 0 ? { href, start: out.length } : undefined;
      continue;
    }
    if (BLOCK.has(tag.name)) put('\n');
    else if (CELL.has(tag.name)) put(' ');
  }
  const text = entities(out.join(''))
    .replace(UNSEEN, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim();
  return { text, links };
}

/** Long web addresses in a mail's plain text, taken out of the words into the list of links (as an HTML mail's are). */
function plainRead(t: string): { text: string; links: MailLink[] } {
  const links: MailLink[] = [];
  const text = t
    .replace(/[\r\uE000]/g, '')
    .replace(UNSEEN, '')
    .replace(/https?:\/\/[^\s<>"]+/gi, (url) => {
      if (url.length <= LINK_INLINE_MAX) return url;
      links.push({ words: '', href: url });
      return `\uE000${links.length - 1}\uE000`;
    })
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim();
  return { text, links };
}

/** The host of an address, for the short form of a link. */
function hostOf(href: string): string {
  try {
    return new URL(href).hostname;
  } catch {
    return 'a web address';
  }
}

/**
 * A mail's text and its links in the shape the runner and the brain get (S6-A3): the words first, at most `max`
 * characters, each link with words as its words and a short address: the address itself when it is short, else
 * "[link N: host]" with the whole address listed after the words under "Links:" (at most LINKS_MAX, each kept whole up
 * to LINK_MAX characters). A long tracking address so never pushes the code or the confirm words out of the 1,500.
 */
function mailShape(r: { text: string; links: MailLink[] }, max: number): string {
  const long: { n: number; href: string }[] = [];
  const words = r.text.replace(/ ?\uE000(\d+)\uE000 ?/g, (_, k: string) => {
    const l = r.links[Number(k)];
    if (!l) return ' ';
    const lead = l.words ? `${l.words} ` : '';
    if (l.href.length <= LINK_INLINE_MAX) return ` ${lead}(${l.href}) `;
    long.push({ n: long.length + 1, href: l.href });
    return ` ${lead}[link ${long.length}: ${hostOf(l.href)}] `;
  });
  const cut = cutAt(words.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').trim(), max);
  const kept = long.filter((l) => cut.includes(`[link ${l.n}: `)).slice(0, LINKS_MAX);
  if (!kept.length) return cut;
  return `${cut}\nLinks:\n${kept.map((l) => `[link ${l.n}] ${l.href.slice(0, LINK_MAX)}`).join('\n')}`;
}

/**
 * A mail's words as plain text (S6-A3): its text part, else its HTML part as a person reads it, each link kept with its
 * words; the words cut at 1,500 characters, the whole addresses of long links after them.
 */
export function mailBody(m: Message, max: number = ERRAND_MAIL_LIMITS.textMax): string {
  const textPart = partOf(m.payload, 'text/plain');
  if (textPart) return mailShape(plainRead(decode(textPart.body?.data)), max);
  const htmlPart = partOf(m.payload, 'text/html');
  if (htmlPart) return mailShape(htmlRead(decode(htmlPart.body?.data)), max);
  return typeof m.snippet === 'string' ? cutAt(plain(entities(m.snippet)), max) : '';
}

/** Words cut at `n` characters, with "…" when cut. */
const cutAt = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** U+2024, a dot Telegram does not take for one: a domain reads naturally and is not tappable. */
const LOOKALIKE_DOT = '․';

/**
 * Words from a mail that go into a line of the app's own (S6-A4): one line, quote marks turned, nothing he could tap,
 * and still natural to read: a link loses its scheme, a real mail address reads "name at domain", every dot of a
 * domain is a look-alike dot, an @ of a handle is a full-width one, a command's slash is turned. Cut to `max`.
 */
export function lineWords(raw: string, max: number): string {
  let t = plain(raw).replace(/["“”„‟«»〝〞＂]/g, "'");
  t = t.replace(/\b(?:https?|ftp):\/\/|\bmailto:/gi, '');
  // Only real mail addresses are written with "at".
  t = t.replace(/([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g, (_, local: string, domain: string) => `${local} at ${domain}`);
  t = t.replace(/@(?=[\p{L}\p{N}_])/gu, '＠');
  // A dotted name whose last part is letters (x.com, Booking.com, www.evil.example.test): look-alike dots.
  t = t.replace(/[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+/gu, (w) => (/\.\p{L}{2,}$/u.test(w) ? w.replace(/\./g, LOOKALIKE_DOT) : w));
  t = t.replace(/(^|[^\p{L}\p{N}_<>])\/(?=\p{L})/gu, '$1∕');
  return cutAt(plain(t), max);
}

/** The sender as the line names it: the name the sender gave, else the address. Both are the sender's own words. */
export function senderShown(from: string): string {
  const name = from.replace(/<[^>]*>/g, '').replace(/^["'\s]+|["'\s]+$/g, '').trim();
  return lineWords(name || addressOf(from) || from || 'someone', ERRAND_MAIL_LIMITS.senderMax) || 'someone';
}

/** S6-A4: the mail at its own address as the brain is given it: sender, subject, when, and the text. */
export function jigriText(mails: JigriMail[], tz: string): string {
  if (mails.length === 0) return 'No mail matched.';
  return mails
    .map((m, i) =>
      [`${i + 1}. From: ${m.from || '(unknown)'}`, `   Subject: ${m.subject || '(none)'}`, `   Date: ${m.date ? formatWhen(m.date, tz) : '(unknown)'}`, `   Text: ${m.text.replace(/\s*\n\s*/g, ' ') || '(empty)'}`].join('\n'),
    )
    .join('\n');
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
  private lastFailureAt = -Infinity;
  private learning: { own?: Promise<string | undefined>; box?: Promise<string | undefined> } = {};
  /** When reading an address from Google last failed, per account: not tried again for a while, so no message waits on it each time. */
  private failedAt: { own?: number; box?: number } = {};
  /** Law 7: hides every saved password in what is shown of a mail. Set by the app when logins are on. */
  private hider: MailHider | undefined;

  constructor(
    private store: Store,
    /** His own Google sign-in: way (a). */
    private main: GoogleAuth | undefined,
    /** The mailbox of its own (`/connect errands`): way (b). */
    readonly box: GoogleAuth | undefined,
    private tz: string,
    private now: () => Date = () => new Date(),
  ) {}

  /** Law 7 (S6-A3): every saved password of the vault is hidden in what the runner, the brain and he are shown of a mail. */
  useHider(h: MailHider): void {
    this.hider = h;
  }

  /** Texts with every saved password hidden. Throws when they cannot be checked (then nothing of them is shown). */
  private async hide(texts: string[]): Promise<string[]> {
    if (!this.hider) return texts;
    const out = await this.hider(texts);
    if (out.length !== texts.length) throw new Error('mail could not be checked');
    return out;
  }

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

  /**
   * Which way is meant now: the mailbox of its own as soon as it is connected (also while it waits to be checked, and
   * after Google ended its sign-in until he renews or disconnects it), else "+jigri" on his own. Undefined: Google is off.
   */
  way(): ErrandMailWay | undefined {
    if (this.box?.connected() || this.box?.ended()) return 'box';
    if (this.main?.connected()) return 'plus';
    return undefined;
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
   * The address in use now (S6-A1), or undefined when it is off, Google is not connected, or it cannot be checked. The
   * mailbox of its own counts only when both its address and his own are known from Google and differ; never his own
   * inbox by mistake, and never "+jigri" in its place.
   */
  async address(signal?: AbortSignal): Promise<string | undefined> {
    if (!this.switchedOn()) return undefined;
    const r = await this.resolve(signal);
    return r?.address;
  }

  /** The way and the address, read when not known yet. Fails closed. */
  private async resolve(signal?: AbortSignal): Promise<{ way: ErrandMailWay; address: string; auth: GoogleAuth } | undefined> {
    const box = this.box;
    if (box?.connected()) {
      const address = await this.learn('box', signal);
      if (!address || !this.main?.connected()) return undefined;
      const own = await this.learn('own', signal);
      if (!own) return undefined;
      if (address === own) {
        this.dropSame();
        return undefined;
      }
      return box.connected() ? { way: 'box', address, auth: box } : undefined;
    }
    // Google ended the mailbox's sign-in: no address until he renews it or disconnects it (S6-A1), never "+jigri" by itself.
    if (box?.ended()) return undefined;
    if (!this.main?.connected()) return undefined;
    const own = await this.learn('own', signal);
    const plus = own ? plusAddress(own) : undefined;
    return plus ? { way: 'plus', address: plus, auth: this.main } : undefined;
  }

  /** The mailbox turned out to be his own account: its sign-in is deleted here only (a revoke could end his own), and he is told once. */
  private dropSame(): void {
    this.box?.drop();
    this.forgetBox();
    this.store.setKv(KV.notice, ERRAND_MAIL_TEXT.sameLater);
    this.store.audit('mail', 'errand mail: the mailbox of its own is his own account; its sign-in was deleted here, not revoked');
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

  /** The way in use with its address, for the brain's context line (S6-A2), waiting at most `ms`. */
  async inUseSoon(ms: number): Promise<{ way: ErrandMailWay; address: string } | undefined> {
    if (!this.switchedOn() || !this.way()) return undefined;
    return this.resolveSoon(ms);
  }

  /**
   * S6-A1 (b): a new sign-in of the mailbox, checked BEFORE it is kept. `ok`: its address and his own are both read
   * from Google and differ. `unchecked`: his own Google is not connected, so it is kept but not used until it is.
   * `same`: his own account. `unknown`: an address could not be read: not kept.
   */
  async checkNew(held: HeldSignIn, ms: number): Promise<{ kind: 'ok' | 'unchecked'; address: string } | { kind: 'same' } | { kind: 'unknown' }> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const p = (await held.profile(ctl.signal).catch(() => ({}))) as { emailAddress?: unknown };
      const box = typeof p.emailAddress === 'string' ? addressOf(p.emailAddress) : undefined;
      if (!box) return { kind: 'unknown' };
      if (!this.main?.connected()) return { kind: 'unchecked', address: box };
      const own = await this.learn('own', ctl.signal).catch(() => undefined);
      if (!own) return { kind: 'unknown' };
      return own === box ? { kind: 'same' } : { kind: 'ok', address: box };
    } finally {
      clearTimeout(t);
    }
  }

  /** Keeps a checked mailbox: the sign-in in place of the one before, and its address read from Google with it. */
  keepBox(held: HeldSignIn, address: string): void {
    const box = this.box;
    if (!box) return;
    box.keep(held);
    this.failedAt.box = undefined;
    this.store.setKv(KV.box, JSON.stringify({ grant: box.grant(), address }));
    this.store.deleteKv(KV.endedTold);
  }

  /** The mailbox's address as kept, without asking Google (for his lines). */
  boxAddress(): string | undefined {
    return this.box?.connected() ? this.kept('box') : undefined;
  }

  /**
   * After his own Google signed in again: the mailbox that waited for it is checked now. `same`: it is his own account
   * and is dropped here. `ok`: checked and in use. `none`: no mailbox, or it could not be checked yet.
   */
  async checkBoxNow(ms: number): Promise<{ kind: 'same' } | { kind: 'ok'; address: string } | { kind: 'none' }> {
    if (!this.box?.connected()) return { kind: 'none' };
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await this.resolve(ctl.signal).catch(() => undefined);
      if (r?.way === 'box') return { kind: 'ok', address: r.address };
      if (!this.box.connected() && this.store.getKv(KV.notice) === ERRAND_MAIL_TEXT.sameLater) {
        this.store.deleteKv(KV.notice); // told right now, in the answer to his sign-in
        return { kind: 'same' };
      }
      return { kind: 'none' };
    } finally {
      clearTimeout(t);
    }
  }

  /** The address known now, without asking Google: for lines that must not wait. */
  knownAddress(): string | undefined {
    if (!this.switchedOn()) return undefined;
    if (this.box?.connected()) {
      const b = this.kept('box');
      const own = this.main?.connected() ? this.kept('own') : undefined;
      return b && own && b !== own ? b : undefined;
    }
    if (this.box?.ended()) return undefined;
    const own = this.main?.connected() ? this.kept('own') : undefined;
    return own ? plusAddress(own) : undefined;
  }

  /** Why there is no address, in words for the runner or the brain. */
  why(): string {
    if (!this.switchedOn()) return 'he has switched the mail address off (/errandmail off)';
    if (this.box?.ended() && !this.box.connected()) return "the sign-in of its own mailbox ended at Google; he renews it with /connect errands, or /disconnect errands uses his own address with +jigri";
    if (!this.way()) return 'Google is not connected, so there is no mail address';
    if (this.box?.connected() && !this.main?.connected()) return 'its own mailbox cannot be checked against his own account until his own Google is connected, so it is not used';
    if (this.box?.connected()) return 'its own mailbox could not be checked with Google just now (that it is not his own account); try again in a minute';
    return 'the mail address could not be read from Google just now';
  }

  /**
   * Google's own time now (S6-A3, B10): from the Date line of a Google answer of the last hours, else from a fresh
   * read of the profile (its Date line), else the PC's clock as the last resort.
   */
  private async googleNow(auth: GoogleAuth, signal?: AbortSignal, fresh = false): Promise<number> {
    const known = fresh ? undefined : auth.googleNow();
    if (known) return known.getTime();
    await auth.get(PROFILE_URL, signal).catch(() => undefined);
    return (auth.googleNow() ?? this.now()).getTime();
  }

  /** Where every read looks: tied to the address in way (a), Spam in, Trash out (B3). */
  private where(r: { way: ErrandMailWay; address: string }, words: string): string {
    return `${r.way === 'plus' ? `deliveredto:${r.address} ` : ''}${words} ${WHERE}`.replace(/\s+/g, ' ').trim();
  }

  /** The ids found, newest first, with each mail read (`format`), and only the mail tied to the address kept (way a). */
  private async find(
    r: { way: ErrandMailWay; address: string; auth: GoogleAuth },
    words: string,
    max: number,
    format: 'full' | 'metadata',
    signal?: AbortSignal,
  ): Promise<{ msgs: Message[]; read: string[]; listed: string[]; more: boolean }> {
    const listed = await mailIds(r.auth, this.where(r, words), max, signal);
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
   * S6-A3: a read of the newest mail to the address, by Google's own times: from `from` (Google's time, an errand's
   * start less one minute) when given, else from the last `minutes` (at most 60) of Google's clock. At most 5. No search
   * words come from the runner. Every saved password hidden. Throws NoErrandAddress, else fixed words.
   */
  async read(minutes: number, signal?: AbortSignal, from?: number): Promise<ErrandLetter[]> {
    const r = this.switchedOn() ? await this.resolve(signal).catch(() => undefined) : undefined;
    if (!r) throw new NoErrandAddress();
    const m = Math.max(1, Math.min(ERRAND_MAIL_LIMITS.minutesMax, Math.round(Number.isFinite(minutes) ? minutes : ERRAND_MAIL_LIMITS.minutesMax)));
    // Google counts `after:` in whole seconds: the bound is taken to the whole second, and one more (Google's Date line
    // has no smaller unit either), so a mail of the very moment the errand began is never left out.
    const exact = from ?? (await this.googleNow(r.auth, signal)) - m * 60_000;
    const since = (Math.floor(exact / 1000) - 1) * 1000;
    const { msgs } = await this.find(r, `after:${since / 1000 - 1}`, 10, 'full', signal);
    const picked = msgs
      .map((x) => ({ x, at: Number(x.internalDate) }))
      .filter(({ at }) => Number.isFinite(at) && at >= since)
      .sort((a, b) => b.at - a.at)
      .slice(0, ERRAND_MAIL_LIMITS.letters);
    const raw = picked.flatMap(({ x }) => [oneLine(headers(x, 'from')[0], 200), oneLine(headers(x, 'subject')[0], 300), mailBody(x)]);
    const shown = await this.hide(raw);
    const letters = picked.map(({ x, at }, i) => ({ id: String(x.id), from: shown[i * 3]!, subject: shown[i * 3 + 1]!, at: new Date(at), text: shown[i * 3 + 2]! }));
    this.store.audit('mail', `errand mail: read for an errand, ${letters.length} mail(s)`);
    return letters;
  }

  /**
   * S6-A4: read_mail with box "jigri", for the brain: senders, subjects, dates and each mail's text (1,500 characters),
   * every saved password hidden. Spam in, Trash out.
   */
  async list(q: string, signal?: AbortSignal): Promise<{ way: ErrandMailWay; mails: JigriMail[] }> {
    const r = this.switchedOn() ? await this.resolve(signal) : undefined;
    if (!r) throw new NoErrandAddress();
    const { msgs } = await this.find(r, tamedSearch(q), 10, 'full', signal);
    const raw = msgs.flatMap((x) => [oneLine(headers(x, 'from')[0], 120), oneLine(headers(x, 'subject')[0], 200), mailBody(x)]);
    const shown = await this.hide(raw);
    this.store.audit('mail', `errand mail read, ${msgs.length} message(s), with their text`);
    return {
      way: r.way,
      mails: msgs.map((x, i) => {
        const ms = Number(x.internalDate);
        return { from: shown[i * 3]!, subject: shown[i * 3 + 1]!, date: Number.isFinite(ms) && ms > 0 ? new Date(ms) : undefined, text: shown[i * 3 + 2]! };
      }),
    };
  }

  /**
   * S6-A2, A3: what one errand is given. Its start is taken in Google's own time (the Date line of a fresh Google
   * answer), so "since this errand began" never hangs on the PC's clock. Mail its runner reads is never told (choice 25).
   */
  forErrand(): ErrandMailAccess {
    const pcStart = this.now().getTime();
    const start = (async () => {
      const r = this.switchedOn() ? await this.resolveSoon(10_000).catch(() => undefined) : undefined;
      const auth = r ? (r.way === 'box' ? this.box : this.main) : (this.box?.connected() ? this.box : this.main);
      if (!auth?.connected()) return pcStart;
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 10_000);
      try {
        // Google's time now, less the time the read took, is Google's time at the start.
        const g = await this.googleNow(auth, ctl.signal, true);
        return g - Math.max(0, this.now().getTime() - pcStart);
      } catch {
        return pcStart;
      } finally {
        clearTimeout(t);
      }
    })();
    return {
      address: (signal) => this.address(signal),
      why: () => this.why(),
      read: async (minutes, signal) => {
        const from = (await start) - ERRAND_MAIL_LIMITS.startSlackMs;
        const narrowed = minutes !== undefined && Number.isFinite(minutes) ? Math.max(from, (await start) - minutes * 60_000) : from;
        const got = await this.read(ERRAND_MAIL_LIMITS.minutesMax, signal, narrowed);
        this.markRead(got.map((l) => l.id));
        return got;
      },
      end: () => undefined,
    };
  }

  /** Choice 25: mail an errand's runner read is never told afterwards. */
  private markRead(ids: string[]): void {
    if (!ids.length) return;
    const all = [...new Set([...this.readIds(), ...ids])].slice(-SEEN_KEEP);
    this.store.setKv(KV.read, JSON.stringify(all));
    const st = this.state();
    if (st) this.write({ ...st, queue: st.queue.filter((w) => !ids.includes(w.id)) });
  }

  private readIds(): string[] {
    try {
      const v = JSON.parse(this.store.getKv(KV.read) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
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
      if (!this.working && (st?.lastLook === undefined || now.getTime() - st.lastLook >= ERRAND_MAIL_LIMITS.everyMs || now.getTime() < st.lastLook)) this.poke(now);
      if (!inQuietHours(now, this.tz)) {
        await this.notices(send);
        await this.deliver(now, send);
      }
    } catch (e) {
      if (now.getTime() - this.lastFailureAt >= 600_000 || now.getTime() < this.lastFailureAt) {
        this.lastFailureAt = now.getTime();
        this.store.audit('error', `errand mail: a line was not sent (${errName(e)}), trying again each tick`);
      }
    }
  }

  /** The app's own lines about the mailbox, each told once: its sign-in ended (S6-A1), it was his own account. */
  private async notices(send: (text: string) => Promise<void>): Promise<void> {
    if (this.box?.connected()) this.store.deleteKv(KV.endedTold);
    if (this.box?.ended() && this.store.getKv(KV.endedTold) !== '1') {
      this.store.setKv(KV.endedTold, '1');
      try {
        await send(ERRAND_MAIL_TEXT.ended);
      } catch (e) {
        this.store.deleteKv(KV.endedTold);
        throw e;
      }
      this.store.audit('mail', 'errand mail: told him the sign-in of its own mailbox ended');
    }
    const notice = this.store.getKv(KV.notice);
    if (notice) {
      this.store.deleteKv(KV.notice);
      try {
        await send(notice);
      } catch (e) {
        this.store.setKv(KV.notice, notice);
        throw e;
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

  /** The last look (PC clock) and whether it worked, for /errandmail. */
  lastLook(): { at: Date; ok: boolean } | undefined {
    try {
      const v = JSON.parse(this.store.getKv(KV.last) ?? 'null') as { at?: unknown; ok?: unknown } | null;
      if (v && typeof v.at === 'number') return { at: new Date(v.at), ok: v.ok !== false };
    } catch {
      // none
    }
    const t = this.state()?.lastLook;
    return t === undefined ? undefined : { at: new Date(t), ok: true };
  }

  private poke(now: Date): void {
    this.working = this.look(now.getTime())
      .catch((e) => this.store.audit('error', `errand mail look: ${errName(e)}`))
      .finally(() => (this.working = undefined));
  }

  /**
   * One look: the ids of the mail to the address since the place (and the hour before it, for mail Google lists late),
   * the ones not looked at yet opened (senders and subjects only), oldest first, at most 30. Which mail is new is told
   * by Google's ids and Google's own times, never by the PC's clock; only mail Google received after the mailbox was
   * connected (way b) or first looked at is ever told. Mail waiting to be told is kept when the mailbox changes.
   */
  private async look(tickAt: number): Promise<void> {
    const ctl = new AbortController();
    this.flights.add(ctl);
    const started = tickAt;
    const mark = (ok: boolean) => this.store.setKv(KV.last, JSON.stringify({ at: started, ok }));
    try {
      const before = this.state();
      this.write(before ? { ...before, lastLook: started } : { key: '', created: 0, from: 0, seen: [], queue: [], lastLook: started });
      const r = await this.resolve(ctl.signal);
      if (!r) {
        if (!ctl.signal.aborted) mark(false);
        return;
      }
      const key = `${r.way}:${r.address}`;
      const pcNow = this.now().getTime();
      const gNow = await this.googleNow(r.auth, ctl.signal);
      const skew = gNow - pcNow;
      let st = this.state()!;
      if (st.key !== key) {
        // A new mailbox starts from the moment it was connected (way b), else from now, by Google's clock; what
        // waited to be told of the one before is kept.
        const connected = r.way === 'box' ? this.box?.since() : undefined;
        const created = connected !== undefined ? Math.min(gNow, connected + skew) : gNow;
        st = { key, created, from: created, seen: [], queue: st.queue, lastLook: started, ...(st.day !== undefined ? { day: st.day } : {}), ...(st.sent !== undefined ? { sent: st.sent } : {}) };
        this.write(st);
      }
      const q = this.where(r, `after:${Math.floor((st.from - HOUR_MS) / 1000)}`);
      const listed = await mailIds(r.auth, q, LOOK_LIST, ctl.signal);
      const seen = new Set(st.seen);
      const notSeen = listed.ids.filter((id) => !seen.has(id));
      // Gmail lists newest first: the last ones are the oldest, and they are opened first.
      const unread = notSeen.slice(-LOOK_READ);
      const { msgs, read } = unread.length ? await this.open(r, unread, 'metadata', ctl.signal) : { msgs: [] as Message[], read: [] as string[] };
      if (ctl.signal.aborted) return;
      const runnerRead = new Set(this.readIds());
      const fresh: Waiting[] = [];
      let newest = st.from;
      for (const m of msgs) {
        const at = Number(m.internalDate);
        if (!Number.isFinite(at) || at <= 0) continue;
        newest = Math.max(newest, Math.min(gNow, at));
        if (at > st.created && !runnerRead.has(String(m.id)) && !st.queue.some((w) => w.id === m.id)) fresh.push({ id: String(m.id), from: oneLine(headers(m, 'from')[0], 200), subject: oneLine(headers(m, 'subject')[0], 300), at });
      }
      fresh.sort((a, b) => a.at - b.at);
      // Law 7: what is kept to be told never holds a saved password.
      const shown = await this.hide(fresh.flatMap((w) => [w.from, w.subject]));
      const kept = fresh.map((w, i) => ({ ...w, from: shown[i * 2]!, subject: shown[i * 2 + 1]! }));
      const cur = this.state();
      if (!cur || cur.key !== key || ctl.signal.aborted) return;
      // Every id opened is known from now on, also one that was not delivered to the address (way a). The place moves
      // on only when nothing listed is left unread.
      const whole = read.length === notSeen.length;
      this.write({ ...cur, from: whole ? newest : cur.from, seen: [...cur.seen, ...read].slice(-SEEN_KEEP), queue: [...cur.queue.filter((w) => !runnerRead.has(w.id)), ...kept].slice(-QUEUE_KEEP) });
      mark(true);
      this.store.audit('mail', `errand mail: looked for new mail, ${fresh.length} new, senders and subjects only`);
    } catch (e) {
      if (ctl.signal.aborted) return;
      mark(false);
      this.store.audit('error', `errand mail: the look for new mail could not run (${errName(e)})`);
    } finally {
      this.flights.delete(ctl);
    }
  }

  /**
   * S6-A4: one line per mail in the app's own words, at most 3 lines on one of his days; the third, when more wait,
   * counts them ("And 4 more today."). Mail an errand's runner read is never told. Every saved password hidden.
   * Marked as told before it leaves, put back when the send fails.
   */
  private async deliver(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    const runnerRead = new Set(this.readIds());
    for (;;) {
      const st = this.state();
      if (!st || st.queue.length === 0) return;
      const today = dayKey(now, this.tz);
      const sent = st.day === today ? (st.sent ?? 0) : 0;
      if (sent >= ERRAND_MAIL_LIMITS.perDay) return;
      const ready = st.queue.filter((w) => !runnerRead.has(w.id));
      if (ready.length === 0) {
        this.write({ ...st, queue: [] });
        return;
      }
      const last = sent === ERRAND_MAIL_LIMITS.perDay - 1 && ready.length > 1;
      const first = ready[0]!;
      const told = last ? ready : [first];
      const rest = told.slice(1);
      const [from, subject] = await this.hide([first.from, first.subject]);
      const line =
        ERRAND_MAIL_TEXT.line(senderShown(from!), lineWords(subject!, ERRAND_MAIL_LIMITS.subjectMax) || '(no subject)') +
        (rest.length ? ERRAND_MAIL_TEXT.more(rest.length, rest.every((w) => dayKey(new Date(w.at), this.tz) === today)) : '');
      const ids = new Set(told.map((w) => w.id));
      this.write({ ...st, queue: st.queue.filter((w) => !ids.has(w.id) && !runnerRead.has(w.id)), day: today, sent: sent + 1 });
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
    const r = way ? await this.resolveSoon(8000) : undefined;
    const address = r?.address;
    const lines: string[] = [];
    const boxOn = this.box?.connected() === true;
    if (!way) lines.push('My own mail address: none now. Google is not connected; send /connect google, or /connect errands for a mailbox of my own.');
    else if (way === 'box' && !boxOn) lines.push(`My own mail address: none now. ${ERRAND_MAIL_TEXT.ended}`);
    else if (way === 'box' && !this.main?.connected())
      lines.push(`My own mail address: none now. My mailbox${this.kept('box') ? ` ${this.kept('box')}` : ''} is connected, but I cannot check that it is not your own account until your own Google is connected (/connect google).`);
    else if (!address) lines.push(`My own mail address: none now. I could not ${way === 'box' ? 'check my mailbox' : 'read it'} with Google just now. Try again in a minute.`);
    else lines.push(`My own mail address: ${address}${on ? '' : ' (off now)'}`);
    if (way === 'plus')
      lines.push('Way: your own Gmail with "+jigri". Its mail lands in your inbox too, and a site sees your real address; some sites refuse a "+". For a mailbox of my own, make a free Gmail account for me and send /connect errands.');
    else if (way === 'box') lines.push('Way: a mailbox of my own, connected with /connect errands. Its mail stays out of your inbox. /disconnect errands goes back to "+jigri" on your own.');
    lines.push(on ? 'It is on. /errandmail off stops it.' : 'It is off: errands get no address and I do not look at its mail. /errandmail on starts it.');
    const last = this.lastLook();
    const when = (d: Date) => (dayKey(d, this.tz) === dayKey(this.now(), this.tz) ? formatTime(d, this.tz) : formatWhen(d, this.tz));
    lines.push(!last ? 'Not looked for new mail yet.' : last.ok ? `Last looked for new mail: ${when(last.at)}.` : `The last look for new mail failed, at ${when(last.at)}. I try again every 30 minutes.`);
    lines.push('Nothing is ever sent from this address.');
    return lines.join('\n');
  }
}
