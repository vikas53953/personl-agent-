import type { GoogleAuth } from './oauth.js';
import { oneLine } from './oauth.js';
import { formatWhen } from '../time.js';

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const MAX_LIST = 10;
const COUNT_UP_TO = 50;

export interface Mail {
  from: string;
  subject: string;
  date: Date | undefined;
  /** Gmail's own one-line preview. The body is never fetched. */
  snippet: string;
  /** Sprint 5 (S5-R2): the Gmail thread it sits in, when Gmail gave one. */
  threadId?: string;
}

/** Gmail's ids are short runs of letters and digits; anything else is not taken. */
const gmailId = (v: unknown): string | undefined => (typeof v === 'string' && /^[\w-]{1,100}$/.test(v) ? v : undefined);

interface ListReply {
  messages?: { id?: unknown }[];
  nextPageToken?: unknown;
}

async function ids(auth: GoogleAuth, query: string, max: number, signal?: AbortSignal): Promise<{ ids: string[]; more: boolean }> {
  const q = new URLSearchParams({ q: query, maxResults: String(max) });
  const list = (await auth.get(`${BASE}?${q.toString()}`, signal)) as ListReply;
  const found = (list.messages ?? []).flatMap((m) => (typeof m.id === 'string' && /^[\w-]+$/.test(m.id) ? [m.id] : []));
  return { ids: found.slice(0, max), more: Boolean(list.nextPageToken) };
}

/**
 * Mail that matches a Gmail search, newest first: sender, subject, date and
 * preview line only. No bodies, no attachments, and no link in a mail is ever opened.
 */
export async function listMail(auth: GoogleAuth, query: string, max = MAX_LIST, signal?: AbortSignal): Promise<Mail[]> {
  const found = await ids(auth, query, Math.min(max, MAX_LIST), signal);
  const fields = 'format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date';
  const read = await Promise.allSettled(
    found.ids.map(async (id) => {
      const m = (await auth.get(`${BASE}/${id}?${fields}`, signal)) as {
        snippet?: unknown;
        internalDate?: unknown;
        threadId?: unknown;
        payload?: { headers?: { name?: unknown; value?: unknown }[] };
      };
      const header = (name: string) =>
        m.payload?.headers?.find((h) => typeof h.name === 'string' && h.name.toLowerCase() === name)?.value;
      const ms = Number(m.internalDate) || Date.parse(oneLine(header('date'), 80));
      const thread = gmailId(m.threadId);
      return {
        from: oneLine(header('from'), 120),
        subject: oneLine(header('subject'), 200),
        date: Number.isFinite(ms) ? new Date(ms) : undefined,
        snippet: oneLine(unescaped(m.snippet), 300),
        ...(thread ? { threadId: thread } : {}),
      };
    }),
  );
  // A mail deleted between the list and the read is skipped. If none could be read, that is a failure.
  const mails = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const failed = read.find((r) => r.status === 'rejected');
  if (mails.length === 0 && failed) throw failed.reason;
  return mails;
}

/** How many mails match, counted up to 50. One request; no mail is opened. */
export async function countMail(auth: GoogleAuth, query: string, signal?: AbortSignal): Promise<{ count: number; more: boolean }> {
  const found = await ids(auth, query, COUNT_UP_TO, signal);
  return { count: found.ids.length, more: found.more };
}

/** Sprint 5 (watchers): the ids of the mail that matches, newest first, in one request. No mail is opened. */
export function mailIds(auth: GoogleAuth, query: string, max: number, signal?: AbortSignal): Promise<{ ids: string[]; more: boolean }> {
  return ids(auth, query, max, signal);
}

/**
 * Sprint 5 (watchers): one mail by its id, as listMail gives it, with its id. Its date here is only ever the
 * time Google itself took the mail in, never the Date line its sender wrote.
 */
export async function mailById(auth: GoogleAuth, id: string, signal?: AbortSignal): Promise<Mail & { id: string }> {
  const m = (await auth.get(`${BASE}/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`, signal)) as {
    snippet?: unknown;
    internalDate?: unknown;
    payload?: { headers?: { name?: unknown; value?: unknown }[] };
  };
  const header = (name: string) => m.payload?.headers?.find((h) => typeof h.name === 'string' && h.name.toLowerCase() === name)?.value;
  const ms = Number(m.internalDate);
  return { id, from: oneLine(header('from'), 120), subject: oneLine(header('subject'), 200), date: Number.isFinite(ms) && ms > 0 ? new Date(ms) : undefined, snippet: oneLine(unescaped(m.snippet), 300) };
}

/**
 * Sprint 5 (S5-R2): a mail the app sent, read back once: its thread and the time Google itself took it. Read only,
 * in Gmail's smallest form (ids and labels, no headers, no words).
 */
export async function sentMail(auth: GoogleAuth, id: string, signal?: AbortSignal): Promise<{ threadId?: string; at?: number }> {
  const m = (await auth.get(`${BASE}/${id}?format=minimal`, signal)) as { threadId?: unknown; internalDate?: unknown };
  const thread = gmailId(m.threadId);
  const ms = Number(m.internalDate);
  return { ...(thread ? { threadId: thread } : {}), ...(Number.isFinite(ms) && ms > 0 ? { at: ms } : {}) };
}

/** Gmail sends the preview line HTML-escaped. */
function unescaped(s: unknown): string {
  if (typeof s !== 'string') return '';
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return s.replace(/&(?:#(\d{1,6})|(amp|lt|gt|quot|apos));/g, (_, num: string | undefined, name: string) =>
    num ? String.fromCodePoint(Math.min(Number(num), 0x10ffff)) : (named[name] ?? ''),
  );
}

/** The list as the model sees it. */
export function mailText(mails: Mail[], tz: string): string {
  if (mails.length === 0) return 'No mail matched.';
  return mails
    .map((m, i) =>
      [
        `${i + 1}. From: ${m.from || '(unknown)'}`,
        `   Subject: ${m.subject || '(none)'}`,
        `   Date: ${m.date ? formatWhen(m.date, tz) : '(unknown)'}`,
        `   Preview: ${m.snippet || '(empty)'}`,
      ].join('\n'),
    )
    .join('\n');
}
