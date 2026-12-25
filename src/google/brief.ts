import type { GoogleAuth } from './oauth.js';
import { countMail } from './gmail.js';
import { listEvents, type CalEvent } from './calendar.js';
import { formatTime, wall } from '../time.js';

const TITLE_WORDS = 8;
export const UNREAD_QUERY = 'is:unread in:inbox newer_than:1d';

export interface GoogleBrief {
  /** What the owner reads. */
  text: string;
  /**
   * The same without the meeting title. This one is kept in the chat history:
   * anyone can send an invite, so a title must not sit there as if the agent wrote it.
   */
  kept: string;
}

/** Today's meetings and unread mail for the morning brief. Plain code, no model. */
export async function googleBrief(auth: GoogleAuth, now: Date, tz: string, signal?: AbortSignal): Promise<GoogleBrief> {
  const today = wall(now, tz);
  const [events, unread] = await Promise.all([
    listEvents(auth, today, today, tz, signal),
    countMail(auth, UNREAD_QUERY, signal),
  ]);
  return googleBriefOf(events, unread, tz) ?? { text: '', kept: '' };
}

/**
 * The plain-code lines from what was read. Either part may be missing when its
 * read failed. A part with nothing in it is left out too (no "No meetings today.", no count of 0: his word of 18 Dec),
 * and with neither there is nothing to say.
 */
export function googleBriefOf(
  events: CalEvent[] | undefined,
  unread: { count: number; more: boolean } | undefined,
  tz: string,
): GoogleBrief | undefined {
  const parts: GoogleBrief[] = [];
  if (events) {
    const meetings = events.filter((e) => !e.allDay);
    const first = meetings[0];
    if (first) {
      const head = `Meetings today: ${meetings.length}, first at ${formatTime(first.start, tz)}`;
      const title = first.title.replaceAll('[[', '[ [').split(' ').slice(0, TITLE_WORDS).join(' ');
      parts.push({ text: `${head}, ${title}.`, kept: `${head}.` });
    }
  }
  if (unread && (unread.count > 0 || unread.more)) {
    const mail = `Unread mail since yesterday: ${unread.count}${unread.more ? ' or more' : ''}.`;
    parts.push({ text: mail, kept: mail });
  }
  if (parts.length === 0) return undefined;
  return { text: parts.map((p) => p.text).join(' '), kept: parts.map((p) => p.kept).join(' ') };
}
