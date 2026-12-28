// Shared by the checks that compare what Jigri said with what his app itself returned (apps-has.ts, apps-next.ts).

/** Text for comparing: lower case, letters and digits only. */
export const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Every piece of text inside the tool results of one output line. */
export function resultTexts(line: string): string[] {
  let o: { type?: string; message?: { content?: unknown } };
  try {
    o = JSON.parse(line) as typeof o;
  } catch {
    return [];
  }
  if (o.type !== 'user' || !Array.isArray(o.message?.content)) return [];
  const out: string[] = [];
  const walk = (x: unknown): void => {
    if (typeof x === 'string') out.push(x);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  for (const b of o.message.content as { type?: string; content?: unknown }[]) if (b?.type === 'tool_result') walk(b.content);
  return out;
}

export interface CalendarEvent {
  title: string;
  /** Start in ms. An all-day event has none. */
  start?: number;
}

/** The events in the calendar's own answers: every object with a title and a start, wherever it stands. An event given twice counts once. */
export function eventsIn(texts: readonly string[]): CalendarEvent[] {
  const found = new Map<string, CalendarEvent>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    const title = [o.summary, o.title].find((t): t is string => typeof t === 'string');
    const at = o.start as string | { dateTime?: unknown; date?: unknown } | undefined;
    const time = typeof at === 'string' ? at : typeof at?.dateTime === 'string' ? at.dateTime : typeof o.startTime === 'string' ? o.startTime : undefined;
    const day = at && typeof at === 'object' && typeof at.date === 'string' ? at.date : undefined;
    if (title !== undefined && (time || day)) {
      const ms = time && /T\d/.test(time) ? Date.parse(time) : NaN;
      found.set(`${title} ${time ?? day}`, { title, ...(Number.isFinite(ms) ? { start: ms } : {}) });
    }
    Object.values(o).forEach(walk);
  };
  for (const t of texts) {
    try {
      walk(JSON.parse(t));
    } catch {
      // Not JSON: words around the answer, no event in it.
    }
  }
  return [...found.values()];
}

/**
 * The calendar answered, and there was no event in it: Google leaves an empty list out of its answer altogether. Every text must
 * be a JSON object with no error in it, else it is not known. `keys` are the field names it did hold, for the log.
 */
export function emptyAnswer(texts: readonly string[]): { empty: boolean; keys: string[] } {
  const keys = new Set<string>();
  let empty = texts.length > 0;
  for (const t of texts) {
    try {
      const o = JSON.parse(t) as unknown;
      if (!o || typeof o !== 'object' || Array.isArray(o)) empty = false;
      else for (const k of Object.keys(o)) keys.add(/^[A-Za-z]{1,30}$/.test(k) ? k : 'other');
    } catch {
      empty = false;
    }
  }
  return { empty: empty && eventsIn(texts).length === 0 && ![...keys].some((k) => /error/i.test(k)), keys: [...keys] };
}

/** The reply says that nothing is coming up. */
export const saysNone = (reply: string): boolean => /\b(nothing|no (events?|meetings?|plans?|appointments?)|empty|clear|free|kuch nahi|khaali)\b/i.test(reply);

/**
 * Does the reply name the next event? `next` holds every event with the earliest start after `now` (two can start together).
 * The reply must hold the title of one of them and its time in his time zone, in any usual way of writing it (4:30 pm, 16:30, 4 pm).
 */
export function namesNext(reply: string, events: readonly CalendarEvent[], now: number, timeZone: string): { next: number; title: boolean; time: boolean } {
  const ahead = events.filter((e) => e.start !== undefined && e.start > now);
  const first = Math.min(...ahead.map((e) => e.start!));
  const next = ahead.filter((e) => e.start === first);
  const said = ` ${plain(reply)} `;
  const hit = next.find((e) => plain(e.title) !== '' && said.includes(` ${plain(e.title)} `));
  if (next.length === 0) return { next: 0, title: false, time: false };
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(first);
  const h = Number(parts.find((p) => p.type === 'hour')!.value) % 24;
  const m = parts.find((p) => p.type === 'minute')!.value;
  const h12 = h % 12 || 12;
  const half = h < 12 ? 'am' : 'pm';
  const ways = [`0?${h}[:.]${m}`, `0?${h12}[:.]${m}\\s*${half}`, ...(m === '00' ? [`0?${h12}\\s*${half}`] : [])];
  return { next: next.length, title: hit !== undefined, time: new RegExp(`(?<![\\d:.])(${ways.join('|')})(?!\\d)`, 'i').test(reply) };
}

export interface Deployment {
  name: string;
  /** When it was made, in ms. */
  at: number;
}

/** The deployments in Vercel's own answers: every object with an address, a project name and a time, wherever it stands. */
export function deploymentsIn(texts: readonly string[]): Deployment[] {
  const found = new Map<string, Deployment>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    const when = [o.createdAt, o.created].find((t) => typeof t === 'number' || typeof t === 'string');
    const at = typeof when === 'number' ? when : typeof when === 'string' ? (/^\d+$/.test(when) ? Number(when) : Date.parse(when)) : NaN;
    if (typeof o.name === 'string' && 'url' in o && Number.isFinite(at)) found.set(`${o.name} ${at}`, { name: o.name, at });
    Object.values(o).forEach(walk);
  };
  for (const t of texts) {
    try {
      walk(JSON.parse(t));
    } catch {
      // Not JSON: words around the answer.
    }
  }
  return [...found.values()];
}

/** Does the reply name the project of the newest deployment, and no other project that was returned? */
export function namesLast(reply: string, list: readonly Deployment[]): { newest: boolean; others: number } {
  const last = Math.max(...list.map((d) => d.at));
  const right = new Set(list.filter((d) => d.at === last).map((d) => plain(d.name)));
  // Longest name first, each hit taken out, so "shop" is not found inside "shop admin".
  let said = ` ${plain(reply)} `;
  let newest = false;
  let others = 0;
  for (const n of [...new Set(list.map((d) => plain(d.name)))].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (!said.includes(` ${n} `)) continue;
    if (right.has(n)) newest = true;
    else others++;
    said = said.replaceAll(` ${n} `, ' | ');
  }
  return { newest, others };
}
