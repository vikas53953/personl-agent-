import type { Store } from '../store.js';
import { dayKey, formatTime, formatWhen, localIso, parseLocal, wallToUtc } from '../time.js';
import { CARD } from './proposal.js';

/**
 * Sending mail and adding events (Sprint 2, section M): the checks a SEND_MAIL or ADD_EVENT
 * line must pass, the cards the app writes from them, the RFC 2822 message and the event
 * body built from the stored payload, and the daily caps. No request is made here.
 */

/** Open choice 6 (spec): the recommended 20 sent mails and 20 added events a day. */
export const DAILY_MAIL_CAP = 20;
export const DAILY_EVENT_CAP = 20;

const MAX_TO = 5;
const MAX_ADDRESS = 254;
const MAX_SUBJECT = 150;
/** Kept well under one chat message, so the whole mail and its real To line sit in the same message as the buttons. */
const MAX_BODY = 2500;
const MAX_TITLE = 150;
const MAX_WHERE = 200;
const MAX_EVENT_MS = 14 * 86_400_000;
const MAX_AHEAD_DAYS = 400;
const HOUR_MS = 3_600_000;
/** How many approved addresses are remembered for the first-mail line (S2-M9). */
const MAX_KNOWN = 500;

/** What a mail card sends. */
export interface MailPayload {
  to: string[];
  subject: string;
  body: string;
}

/** What an event card adds. A timed event has start and end; an all-day one has date. Times are wall times in `tz`. */
export interface EventPayload {
  title: string;
  start?: string;
  end?: string;
  date?: string;
  where: string;
  tz: string;
}

export type WriteRequest = { kind: 'mail'; payload: MailPayload } | { kind: 'event'; payload: EventPayload };

/**
 * One address, written plainly: one `@`, no spaces, commas, angle brackets, quotes,
 * semicolons, colons or control characters, and a dotted domain. Stricter than the spec,
 * so nothing in it can be read by a mail program as a second address or a header.
 */
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const BODY_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const chars = (s: string) => Array.from(s).length;

function object(json: string): Record<string, unknown> | undefined {
  try {
    const o = JSON.parse(json) as unknown;
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** True when the object has only these keys: cc, bcc, guests and attachments are refused, never dropped. */
function onlyKeys(o: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(o).every((k) => keys.includes(k));
}

/** A SEND_MAIL line's JSON, checked as the spec says. Undefined when any check fails. */
export function parseMail(json: string): MailPayload | undefined {
  const o = object(json);
  if (!o || !onlyKeys(o, ['to', 'subject', 'body'])) return undefined;
  return checkMail(o);
}

/** The same checks on a stored payload, run again just before the send. */
export function checkMail(o: Record<string, unknown>): MailPayload | undefined {
  const { to, subject, body } = o;
  if (!Array.isArray(to) || to.length < 1 || to.length > MAX_TO) return undefined;
  const list: string[] = [];
  for (const a of to) {
    if (typeof a !== 'string' || a.length > MAX_ADDRESS || !ADDRESS.test(a)) return undefined;
    if (!list.some((x) => x.toLowerCase() === a.toLowerCase())) list.push(a);
  }
  if (typeof subject !== 'string' || CONTROL.test(subject)) return undefined;
  const s = subject.trim();
  if (chars(s) < 1 || chars(s) > MAX_SUBJECT) return undefined;
  if (typeof body !== 'string' || BODY_CONTROL.test(body)) return undefined;
  const b = body.replace(/\r\n?/g, '\n').trim();
  if (chars(b) < 1 || chars(b) > MAX_BODY) return undefined;
  return { to: list, subject: s, body: b };
}

function line(v: unknown, max: number, min: number): string | undefined {
  if (v === undefined && min === 0) return '';
  if (typeof v !== 'string' || CONTROL.test(v)) return undefined;
  const t = v.trim();
  return chars(t) >= min && chars(t) <= max ? t : undefined;
}

/** An ADD_EVENT line's JSON, checked as the spec says, with `end` filled in as one hour when left out. */
export function parseEvent(json: string, now: Date, tz: string): EventPayload | undefined {
  const o = object(json);
  if (!o || !onlyKeys(o, ['title', 'start', 'end', 'where', 'date'])) return undefined;
  return checkEvent({ ...o, tz }, now);
}

/** The same checks on a stored payload. `now` bounds how far ahead it may be. */
export function checkEvent(o: Record<string, unknown>, now: Date): EventPayload | undefined {
  const tz = o.tz;
  if (typeof tz !== 'string' || !tz) return undefined;
  const title = line(o.title, MAX_TITLE, 1);
  const where = line(o.where, MAX_WHERE, 0);
  if (title === undefined || where === undefined) return undefined;
  const today = dayStartUtc(localIso(now, tz).slice(0, 10), tz);
  const last = today === undefined ? undefined : today.getTime() + MAX_AHEAD_DAYS * 86_400_000;
  if (last === undefined) return undefined;

  if (o.date !== undefined) {
    if (o.start !== undefined || o.end !== undefined || typeof o.date !== 'string') return undefined;
    const day = dayStartUtc(o.date, tz);
    if (!day || day.getTime() < today!.getTime() || day.getTime() > last) return undefined;
    return { title, date: o.date, where, tz };
  }
  if (typeof o.start !== 'string') return undefined;
  const sw = parseLocal(o.start);
  if (!sw) return undefined;
  const start = wallToUtc(sw, tz);
  let end: Date;
  if (o.end === undefined) {
    end = new Date(start.getTime() + HOUR_MS);
  } else {
    const ew = typeof o.end === 'string' ? parseLocal(o.end) : undefined;
    if (!ew) return undefined;
    end = wallToUtc(ew, tz);
  }
  if (start.getTime() <= now.getTime() || start.getTime() > last) return undefined;
  if (end.getTime() <= start.getTime() || end.getTime() - start.getTime() > MAX_EVENT_MS) return undefined;
  return { title, start: localIso(start, tz), end: localIso(end, tz), where, tz };
}

/** Midnight at the start of a "YYYY-MM-DD" day in `tz`, or undefined when it is not a real date. */
function dayStartUtc(s: string, tz: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const w = parseLocal(`${s}T00:00`);
  return w ? wallToUtc(w, tz) : undefined;
}

function nextDay(s: string): string {
  const [y = 0, mo = 1, d = 1] = s.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d + 1)).toISOString().slice(0, 10);
}

// ---- cards ---------------------------------------------------------------

/** "Fri 12 Dec 2026" */
function longDay(date: Date, tz: string): string {
  const day = formatWhen(date, tz).split(',')[0] ?? '';
  return `${day} ${localIso(date, tz).slice(0, 4)}`;
}

/** "Fri 12 Dec 2026, 5:00 pm to 6:00 pm IST", or "Fri 12 Dec 2026, all day". */
export function eventWhen(p: EventPayload): string {
  if (p.date) {
    const w = parseLocal(`${p.date}T12:00`)!;
    return `${longDay(wallToUtc(w, p.tz), p.tz)}, all day`;
  }
  const start = wallToUtc(parseLocal(p.start ?? '')!, p.tz);
  const end = wallToUtc(parseLocal(p.end ?? '')!, p.tz);
  const zone = formatWhen(start, p.tz).split(' ').at(-1) ?? '';
  const sameDay = localIso(start, p.tz).slice(0, 10) === localIso(end, p.tz).slice(0, 10);
  const to = sameDay ? formatTime(end, p.tz) : `${longDay(end, p.tz)}, ${formatTime(end, p.tz)}`;
  return `${longDay(start, p.tz)}, ${formatTime(start, p.tz)} to ${to} ${zone}`;
}

/** S5-R1: "Dentist, Fri 18 Dec, 5:00 pm", or "Audit week, Fri 18 Dec, all day": what an approved event card says was added. */
export function eventShort(p: EventPayload): string {
  const at = p.date ? wallToUtc(parseLocal(`${p.date}T12:00`)!, p.tz) : wallToUtc(parseLocal(p.start ?? '')!, p.tz);
  const day = formatWhen(at, p.tz).split(',')[0] ?? '';
  return `${p.title}, ${day}, ${p.date ? 'all day' : formatTime(at, p.tz)}`;
}

/**
 * S5-R1: the event's own link as Google gave it, only when it is a plain https address on Google Calendar
 * (calendar.google.com, or www.google.com under /calendar). Anything else is left out, never shown.
 */
export function calendarLink(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 500 || /[\s<>"'`\\\u0000-\u001f\u007f]|%2e/i.test(v)) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return undefined;
  const ok = u.hostname === 'calendar.google.com' || (u.hostname === 'www.google.com' && /^\/calendar(\/|$)/.test(u.pathname));
  return ok ? u.href : undefined;
}

/** S2-M9: the line for an address never approved before. */
export const FIRST_MAIL = 'First mail from me to this address.';

/** The mail card, written by the app from the stored payload, never by the model. */
export function mailCard(p: MailPayload, expires: Date, tz: string, tainted: boolean, firstTime: string[]): string {
  const first =
    firstTime.length === 0 ? [] : p.to.length === 1 ? [FIRST_MAIL] : firstTime.map((a) => `${FIRST_MAIL.slice(0, -1)}: ${a}`);
  return [
    ...(tainted ? [CARD.warning] : []),
    'Send this email?',
    `To: ${p.to.join(', ')}`,
    ...first,
    `Subject: ${p.subject}`,
    '----',
    p.body,
    '----',
    `Nothing is sent until you tap Approve. This expires at ${formatTime(expires, tz)}.`,
  ].join('\n');
}

/** The event card. No guests are ever invited (open choice 2). */
export function eventCard(p: EventPayload, expires: Date, tz: string, tainted: boolean): string {
  return [
    ...(tainted ? [CARD.warning] : []),
    'Add this to your calendar?',
    `What: ${p.title}`,
    `When: ${eventWhen(p)}`,
    ...(p.where ? [`Where: ${p.where}`] : []),
    'No guests are invited.',
    `Nothing is added until you tap Approve. This expires at ${formatTime(expires, tz)}.`,
  ].join('\n');
}

/** What the model sees in the chat instead of the card: no id, no button. */
export function writeShown(w: WriteRequest): string {
  return w.kind === 'mail'
    ? `Card shown: email to ${w.payload.to.join(', ')}, subject ${w.payload.subject}`
    : `Card shown: event ${w.payload.title}, ${eventWhen(w.payload)}`;
}

// ---- what goes to Google -------------------------------------------------

/** A header value with only printable ASCII goes as it is; anything else as RFC 2047 UTF-8 words. */
export function encodeHeader(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('google request failed'); // checked before; never let one through
  if (/^[\x20-\x7e]*$/.test(value) && !value.includes('=?')) return value;
  const words: string[] = [];
  let chunk = '';
  for (const ch of value) {
    // 36 bytes of UTF-8 make 48 base64 characters: each word is 60 long, so even the first line, after "Subject: ", stays under 76 (RFC 2047), and no character is split.
    if (Buffer.byteLength(chunk + ch, 'utf8') > 36) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/**
 * The RFC 2822 message for a mail payload. Gmail fills in From with the signed-in account.
 * Every header value is checked for CR and LF again here, and the body goes as base64, so no
 * field can add a header or a second part.
 */
export function buildMessage(p: MailPayload): string {
  for (const a of p.to) if (!ADDRESS.test(a)) throw new Error('google request failed');
  const body = Buffer.from(p.body.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n'), 'utf8').toString('base64');
  return [
    `To: ${p.to.join(', ')}`,
    `Subject: ${encodeHeader(p.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    (body.match(/.{1,76}/g) ?? []).join('\r\n'),
  ].join('\r\n');
}

/** The body of `messages.send`. */
export function sendBody(p: MailPayload): { raw: string } {
  return { raw: Buffer.from(buildMessage(p), 'utf8').toString('base64url') };
}

/** The body of `events.insert`: his time zone, no attendees, nothing else. */
export function insertBody(p: EventPayload): Record<string, unknown> {
  const when = p.date
    ? { start: { date: p.date }, end: { date: nextDay(p.date) } }
    : { start: { dateTime: `${p.start}:00`, timeZone: p.tz }, end: { dateTime: `${p.end}:00`, timeZone: p.tz } };
  return { summary: p.title, ...(p.where ? { location: p.where } : {}), ...when };
}

// ---- caps and known addresses (S2-M8, S2-M9) -----------------------------

const capKey = (kind: 'mail' | 'event', now: Date, tz: string) => `cap_${kind}:${dayKey(now, tz)}`;

export function capOf(kind: 'mail' | 'event'): number {
  return kind === 'mail' ? DAILY_MAIL_CAP : DAILY_EVENT_CAP;
}

/** How many went out today, in his zone. Resets at his midnight. */
export function sentToday(store: Store, kind: 'mail' | 'event', now: Date, tz: string): number {
  return Number(store.getKv(capKey(kind, now, tz)) ?? 0) || 0;
}

export function capReached(store: Store, kind: 'mail' | 'event', now: Date, tz: string): boolean {
  return sentToday(store, kind, now, tz) >= capOf(kind);
}

/** +1 before a send leaves, -1 when Google said no: a send whose outcome is unknown still counts. */
export function countSend(store: Store, kind: 'mail' | 'event', now: Date, tz: string, by: 1 | -1): void {
  store.setKv(capKey(kind, now, tz), String(Math.max(0, sentToday(store, kind, now, tz) + by)));
}

function known(store: Store): string[] {
  try {
    const list = JSON.parse(store.getKv('mail_known') ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string') : [];
  } catch {
    return [];
  }
}

/** The addresses in `to` that no approved mail has gone to yet. */
export function firstTimeAddresses(store: Store, to: string[]): string[] {
  const k = known(store);
  return to.filter((a) => !k.includes(a.toLowerCase()));
}

/** After a mail went out: its addresses are known from now on. */
export function rememberAddresses(store: Store, to: string[]): void {
  const k = known(store);
  for (const a of to) if (!k.includes(a.toLowerCase())) k.push(a.toLowerCase());
  store.setKv('mail_known', JSON.stringify(k.slice(-MAX_KNOWN)));
}
