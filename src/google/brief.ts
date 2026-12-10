import type { GoogleAuth } from './oauth.js';
import { countMail } from './gmail.js';
import { listEvents } from './calendar.js';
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
  const meetings = events.filter((e) => !e.allDay);
  const first = meetings[0];
  const mail = `Unread mail since yesterday: ${unread.count}${unread.more ? ' or more' : ''}.`;
  if (!first) return { text: `No meetings today. ${mail}`, kept: `No meetings today. ${mail}` };
  const head = `Meetings today: ${meetings.length}, first at ${formatTime(first.start, tz)}`;
  const title = first.title.replaceAll('[[', '[ [').split(' ').slice(0, TITLE_WORDS).join(' ');
  return { text: `${head}, ${title}. ${mail}`, kept: `${head}. ${mail}` };
}
