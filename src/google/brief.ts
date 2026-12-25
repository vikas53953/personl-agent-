import type { GoogleAuth } from './oauth.js';
import { countMail } from './gmail.js';
import { listEvents, type CalEvent } from './calendar.js';
import { formatTime, wall } from '../time.js';

const TITLE_WORDS = 8;
/** All-day events named in the plain brief; the rest are counted. */
const ALL_DAY_MAX = 3;
export const UNREAD_QUERY = 'is:unread in:inbox newer_than:1d';

export interface GoogleBrief {
  /** What the owner reads. */
  text: string;
  /**
   * The same without the event titles. This one is kept in the chat history:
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

const shortTitle = (e: CalEvent): string => e.title.replaceAll('[[', '[ [').split(' ').slice(0, TITLE_WORDS).join(' ');

/** Birthdays and holidays are all-day events: named, never counted as meetings. Undefined when there are none. */
export function allDayLine(events: CalEvent[]): string | undefined {
  const days = events.filter((e) => e.allDay);
  if (days.length === 0) return undefined;
  const more = days.length - ALL_DAY_MAX;
  return `All day: ${days.slice(0, ALL_DAY_MAX).map(shortTitle).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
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
      parts.push({ text: `${head}, ${shortTitle(first)}.`, kept: `${head}.` });
    }
    const allDay = allDayLine(events);
    if (allDay) parts.push({ text: allDay, kept: `All-day events today: ${events.length - meetings.length}.` });
  }
  if (unread && (unread.count > 0 || unread.more)) {
    const mail = `Unread mail since yesterday: ${unread.count}${unread.more ? ' or more' : ''}.`;
    parts.push({ text: mail, kept: mail });
  }
  if (parts.length === 0) return undefined;
  return { text: parts.map((p) => p.text).join(' '), kept: parts.map((p) => p.kept).join(' ') };
}
