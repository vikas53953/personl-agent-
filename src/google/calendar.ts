import type { GoogleAuth } from './oauth.js';
import { oneLine } from './oauth.js';
import { formatTime, formatWhen, parseLocal, wallToUtc, type Wall } from '../time.js';

const BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const MAX_EVENTS = 50;
export const MAX_RANGE_DAYS = 31;

export type Day = Pick<Wall, 'y' | 'mo' | 'd'>;

export interface CalEvent {
  title: string;
  start: Date;
  /** For an all-day event this is the start of the day after its last day. */
  end: Date;
  allDay: boolean;
  location: string;
  /** Google's own id of the event, when it gives one (Sprint 5: a clash is flagged once per pair of events). */
  id?: string;
  /** Google's id of the repeating event this is one day of, when it is one (Sprint 5: a standing overlap is flagged once, not every week). */
  series?: string;
  /** He said no to this invite. Present only when true. */
  declined?: boolean;
}

/** "2026-12-10" to a day, or undefined when it is not a real date. */
export function parseDay(s: unknown): Day | undefined {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const w = parseLocal(`${s}T00:00`);
  return w ? { y: w.y, mo: w.mo, d: w.d } : undefined;
}

/** How many days the range covers, counting both ends. Zero or less means "to" is before "from". */
export function daysIn(from: Day, to: Day): number {
  return Math.round((Date.UTC(to.y, to.mo - 1, to.d) - Date.UTC(from.y, from.mo - 1, from.d)) / 86_400_000) + 1;
}

/** Midnight at the start of the given day in the owner's zone, `plus` days later. */
function dayStart(day: Day, tz: string, plus = 0): Date {
  const d = new Date(Date.UTC(day.y, day.mo - 1, day.d + plus));
  return wallToUtc({ y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: 0, mi: 0 }, tz);
}

/** Events on the owner's main calendar from the start of `from` to the end of `to`, earliest first. */
export async function listEvents(auth: GoogleAuth, from: Day, to: Day, tz: string, signal?: AbortSignal): Promise<CalEvent[]> {
  const q = new URLSearchParams({
    timeMin: dayStart(from, tz).toISOString(),
    timeMax: dayStart(to, tz, 1).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(MAX_EVENTS),
    timeZone: tz,
  });
  const reply = (await auth.get(`${BASE}?${q.toString()}`, signal)) as { items?: Record<string, unknown>[] };
  const events: CalEvent[] = [];
  for (const item of reply.items ?? []) {
    if (item.status === 'cancelled') continue;
    const start = when(item.start, tz);
    const end = when(item.end, tz) ?? start;
    if (!start || !end) continue;
    events.push({
      title: oneLine(item.summary, 120) || '(no title)',
      start: start.at,
      end: end.at,
      allDay: start.allDay,
      location: oneLine(item.location, 120),
      ...(typeof item.id === 'string' && item.id ? { id: item.id.slice(0, 200) } : {}),
      ...(typeof item.recurringEventId === 'string' && item.recurringEventId ? { series: item.recurringEventId.slice(0, 200) } : {}),
      ...(declinedByHim(item.attendees) ? { declined: true } : {}),
    });
  }
  return events.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** The guest entry marked as himself says he declined. */
function declinedByHim(attendees: unknown): boolean {
  if (!Array.isArray(attendees)) return false;
  return attendees.some((a) => typeof a === 'object' && a !== null && (a as { self?: unknown }).self === true && (a as { responseStatus?: unknown }).responseStatus === 'declined');
}

function when(v: unknown, tz: string): { at: Date; allDay: boolean } | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as { dateTime?: unknown; date?: unknown };
  if (typeof o.dateTime === 'string') {
    const at = new Date(o.dateTime);
    return Number.isNaN(at.getTime()) ? undefined : { at, allDay: false };
  }
  const day = parseDay(o.date);
  return day ? { at: dayStart(day, tz), allDay: true } : undefined;
}

/** "Thu 10 Dec" */
function dayName(date: Date, tz: string): string {
  return formatWhen(date, tz).split(',')[0] ?? '';
}

/** The list as the model sees it, with every time in the owner's zone. */
export function eventsText(events: CalEvent[], tz: string): string {
  if (events.length === 0) return 'No events in that time.';
  return events
    .map((e, i) => {
      const lastDay = dayName(new Date(e.end.getTime() - 1), tz);
      const time = e.allDay
        ? `${dayName(e.start, tz)}${lastDay !== dayName(e.start, tz) ? ` to ${lastDay}` : ''}, all day`
        : `${formatWhen(e.start, tz)} to ${formatTime(e.end, tz)}`;
      return `${i + 1}. ${time}: ${e.title}${e.location ? ` (at ${e.location})` : ''}`;
    })
    .join('\n');
}
