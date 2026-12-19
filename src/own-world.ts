import type { Store, Trade, TradeFields, YearlyDate } from './store.js';
import type { Brain } from './types.js';
import { dayKey, inQuietHours, wall } from './time.js';

/**
 * His own world (approved page v10, line G18): the trading log he tells the agent, and the days of his
 * family that come round every year.
 *
 * His picks of 19 Dec 2026 (the recommended ones, taken on his word by voice; he can change any):
 * - trades reach the agent by him telling them, in text or voice, and the agent keeps the log itself;
 * - family dates are told once in chat (what Google holds is added when Google is connected);
 * - a date reaches him twice without asking: a week before, and that morning.
 *
 * Everything here stays in the agent's own database on his PC. Nothing in this file talks to the network.
 * Numbers are never worked out by the model: totals are counted here, from the rows.
 */

export class OwnWorldRefused extends Error {}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NUMBERS = ['qty', 'entry', 'stop', 'target', 'exit', 'pnl'] as const;
export const NOTE_MAX = 300;
export const INSTRUMENT_MAX = 60;
/** How many trades one read hands to the model as rows. Totals always cover every trade asked for. */
export const ROWS_MAX = 150;

const realDay = (s: string): boolean => {
  if (!DAY.test(s)) return false;
  const [y = 0, m = 0, d = 0] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

function side(v: unknown): 'long' | 'short' | undefined {
  const s = text(v, 10).toLowerCase();
  if (s === 'long' || s === 'buy' || s === 'bought') return 'long';
  if (s === 'short' || s === 'sell' || s === 'sold') return 'short';
  return undefined;
}

function number(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return undefined;
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/,/g, '')) : NaN;
  if (!Number.isFinite(n) || Math.abs(n) > 1e12) throw new OwnWorldRefused(`"${name}" is not a number. Nothing was logged. Give plain numbers, or leave out what he did not say.`);
  if (name !== 'pnl' && n < 0) throw new OwnWorldRefused(`"${name}" cannot be below zero. Nothing was logged.`);
  if (name === 'qty' && n === 0) throw new OwnWorldRefused('"qty" cannot be zero. Leave it out if he did not say the size. Nothing was logged.');
  return n;
}

/** One trade as the model handed it over, checked. `today` is his local day, the default when he named none. */
export function tradeFromArgs(a: Record<string, unknown>, today: string): TradeFields {
  const instrument = text(a.instrument, INSTRUMENT_MAX);
  if (!instrument) throw new OwnWorldRefused('A trade needs its instrument (what he traded). Nothing was logged. Ask him if he did not say.');
  const s = side(a.side);
  if (!s) throw new OwnWorldRefused('A trade needs its side: long or short. Nothing was logged. Ask him if he did not say.');
  const day = a.day === undefined || a.day === '' ? today : text(a.day, 10);
  if (!realDay(day)) throw new OwnWorldRefused('The day must be a real date as YYYY-MM-DD. Nothing was logged.');
  if (day > today) throw new OwnWorldRefused('That day has not come yet. A plan is not a trade: nothing was logged.');
  const t: TradeFields = { day, instrument, side: s };
  for (const k of NUMBERS) {
    const n = number(a[k], k);
    if (n !== undefined) t[k] = n;
  }
  const note = text(a.note, NOTE_MAX);
  if (note) t.note = note;
  return t;
}

/** The fields of a trade the model wants changed. A field given as null is emptied. */
export function tradeChange(a: Record<string, unknown>, today: string): Partial<Record<keyof TradeFields, string | number | null>> {
  const c: Partial<Record<keyof TradeFields, string | number | null>> = {};
  if (a.instrument !== undefined) {
    const v = text(a.instrument, INSTRUMENT_MAX);
    if (!v) throw new OwnWorldRefused('The instrument cannot be empty. Nothing was changed.');
    c.instrument = v;
  }
  if (a.side !== undefined) {
    const v = side(a.side);
    if (!v) throw new OwnWorldRefused('The side is long or short. Nothing was changed.');
    c.side = v;
  }
  if (a.day !== undefined) {
    const v = text(a.day, 10);
    if (!realDay(v) || v > today) throw new OwnWorldRefused('The day must be a real date as YYYY-MM-DD, not in the future. Nothing was changed.');
    c.day = v;
  }
  for (const k of NUMBERS) {
    if (a[k] === null) c[k] = null;
    else {
      const n = number(a[k], k);
      if (n !== undefined) c[k] = n;
    }
  }
  if (a.note === null) c.note = null;
  else if (a.note !== undefined) c.note = text(a.note, NOTE_MAX) || null;
  return c;
}

export const closed = (t: Trade): boolean => t.exit !== undefined || t.pnl !== undefined;

/** Points made per unit, when both prices are known. */
export function points(t: Trade): number | undefined {
  if (t.entry === undefined || t.exit === undefined) return undefined;
  return round((t.exit - t.entry) * (t.side === 'long' ? 1 : -1));
}

const round = (n: number): number => Math.round(n * 100) / 100;
const signed = (n: number): string => `${n > 0 ? '+' : ''}${round(n)}`;

export function tradeLine(t: Trade): string {
  const p = points(t);
  return [
    `#${t.id} ${t.day} ${t.instrument} ${t.side}`,
    t.qty !== undefined ? `qty ${t.qty}` : '',
    t.entry !== undefined ? `entry ${t.entry}` : '',
    t.stop !== undefined ? `stop ${t.stop}` : '',
    t.target !== undefined ? `target ${t.target}` : '',
    t.exit !== undefined ? `exit ${t.exit}` : '',
    p !== undefined ? `points ${signed(p)}` : '',
    t.pnl !== undefined ? `pnl ${signed(t.pnl)}` : '',
    closed(t) ? '' : 'OPEN',
    t.note ? `note: ${t.note}` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Two identical calls this close together are one trade told once (a run that was started again). */
export const SAME_TRADE_MS = 3 * 60_000;

/** A trade not yet stored, in words for the own-words check. */
export function tradeWords(t: TradeFields): string {
  return [`${t.instrument} ${t.side} on ${t.day}`, ...(['qty', 'entry', 'stop', 'target', 'exit', 'pnl'] as const).flatMap((k) => (t[k] !== undefined ? [`${k} ${t[k]}`] : [])), t.note ? `note: ${t.note}` : ''].filter(Boolean).join(', ');
}

export interface TradeFilter {
  from?: string;
  to?: string;
  instrument?: string;
  openOnly?: boolean;
}

export function filterFromArgs(a: Record<string, unknown>): TradeFilter {
  const f: TradeFilter = {};
  for (const k of ['from', 'to'] as const) {
    if (a[k] === undefined || a[k] === '') continue;
    const v = text(a[k], 10);
    if (!realDay(v)) throw new OwnWorldRefused(`"${k}" must be a real date as YYYY-MM-DD.`);
    f[k] = v;
  }
  const instrument = text(a.instrument, INSTRUMENT_MAX);
  if (instrument) f.instrument = instrument;
  if (a.open_only === true) f.openOnly = true;
  return f;
}

export function pick(trades: Trade[], f: TradeFilter): Trade[] {
  const want = f.instrument?.toLowerCase();
  // The letters must begin a word of the instrument: "nifty fut" finds NIFTY FUT and not BANKNIFTY FUT.
  const named = (t: Trade): boolean => {
    if (!want) return true;
    const name = t.instrument.toLowerCase();
    for (let i = name.indexOf(want); i >= 0; i = name.indexOf(want, i + 1)) if (i === 0 || !/[a-z0-9]/.test(name[i - 1]!)) return true;
    return false;
  };
  return trades.filter((t) => (!f.from || t.day >= f.from) && (!f.to || t.day <= f.to) && named(t) && (!f.openOnly || !closed(t)));
}

/** A trade's result for counting: his own profit figure when he gave one, else the points. Undefined while open or unknown. */
const result = (t: Trade): number | undefined => (t.pnl !== undefined ? t.pnl : points(t));

/**
 * The trades asked for, as rows, with the totals counted here. The model reads this and answers him from it,
 * so it never adds up a column itself.
 */
export function tradesReport(all: Trade[], f: TradeFilter): string {
  const rows = pick(all, f);
  const range = `${f.from ?? 'the first trade'} to ${f.to ?? 'the last'}${f.instrument ? `, instrument holding "${f.instrument}"` : ''}${f.openOnly ? ', open only' : ''}`;
  if (rows.length === 0) return `His trading log has no trade for ${range}. The whole log holds ${all.length}. Tell him plainly; never make one up.`;
  const done = rows.filter(closed);
  const wins = done.filter((t) => (result(t) ?? 0) > 0);
  const losses = done.filter((t) => (result(t) ?? 0) < 0);
  const withPnl = done.filter((t) => t.pnl !== undefined);
  const withPoints = done.filter((t) => points(t) !== undefined);
  // Best and worst are named only when every closed trade can be ranked in one unit: his money figure, or else points.
  const unit = done.length > 1 && withPnl.length === done.length ? (t: Trade) => t.pnl! : done.length > 1 && withPoints.length === done.length ? (t: Trade) => points(t)! : undefined;
  const best = unit ? [...done].sort((x, y) => unit(y) - unit(x)) : [];
  const totals = [
    `Trades: ${rows.length} (${done.length} closed, ${rows.length - done.length} open).`,
    done.length > 0 ? `Winners: ${wins.length}. Losers: ${losses.length}. Flat or no result given: ${done.length - wins.length - losses.length}.` : '',
    withPnl.length > 0 ? `Sum of the profit and loss he gave: ${signed(withPnl.reduce((s, t) => s + t.pnl!, 0))} over ${withPnl.length} trade(s).` : 'He gave no profit or loss figure for these.',
    withPoints.length > 0 ? `Sum of points (exit against entry, per unit): ${signed(withPoints.reduce((s, t) => s + points(t)!, 0))} over ${withPoints.length} trade(s).` : '',
    best.length > 1 ? `Best: #${best[0]!.id}. Worst: #${best[best.length - 1]!.id}.` : done.length > 1 ? 'Best and worst are not named: some results are in money and some only in points. Compare the rows yourself and say which unit you mean.' : '',
  ].filter(Boolean);
  const shown = rows.slice(-ROWS_MAX);
  return [
    `His trading log, ${range}. These are his own trades as he told them; the totals are counted by the app, so use them as they are.`,
    ...totals,
    shown.length < rows.length ? `The latest ${shown.length} rows (ask a shorter range for the earlier ones):` : 'Rows:',
    ...shown.map(tradeLine),
  ].join('\n');
}

/** What the model is told about the log every turn: that it exists, how big it is, and what is open. */
export function tradesNote(all: Trade[]): string {
  if (all.length === 0) return 'His trading log: empty. When he tells you a trade he took, keep it with log_trade.';
  const open = all.filter((t) => !closed(t)).slice(-10);
  const last = all[all.length - 1]!;
  return [
    `His trading log: ${all.length} trade(s), from ${all[0]!.day} to ${last.day}. A trade he tells you goes in with log_trade; an exit, a result or a correction with update_trade. Before you answer anything about his trades or results, read the log with read_trades and answer from it.`,
    open.length > 0 ? `Open now:\n${open.map(tradeLine).join('\n')}` : 'No trade is open.',
  ].join('\n');
}

// ---- Yearly dates ----

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
export const DATES_MAX = 100;
/** His pick 5B: a week before, and that morning. */
export const PING_DAYS = [7, 0] as const;

export function dateFromArgs(a: Record<string, unknown>, thisYear: number): Omit<YearlyDate, 'id' | 'created'> {
  const who = text(a.who, 60);
  const what = text(a.what, 60);
  if (!who || !what) throw new OwnWorldRefused('A date needs whose it is and what it is (birthday, anniversary). Nothing was kept.');
  const month = Number(a.month);
  const day = Number(a.day);
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > DAYS_IN[month - 1]!) throw new OwnWorldRefused('That is not a real day of the year. Nothing was kept. Ask him for the date if he did not give one.');
  const d: Omit<YearlyDate, 'id' | 'created'> = { who, what, month, day };
  if (a.year !== undefined && a.year !== null && a.year !== '') {
    const year = Number(a.year);
    if (!Number.isInteger(year) || year < 1900 || year > thisYear) throw new OwnWorldRefused('The year must be the year it first happened (a birth year, a wedding year), not a coming one. Leave it out if he did not say.');
    d.year = year;
  }
  return d;
}

const utcDay = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d) / 86_400_000;

/** The day it falls on in a given year. 29 Feb is kept on 28 Feb in a year without one. */
function fallsOn(d: Pick<YearlyDate, 'month' | 'day'>, year: number): { month: number; day: number } {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return d.month === 2 && d.day === 29 && !leap ? { month: 2, day: 28 } : { month: d.month, day: d.day };
}

/** When it comes round next, counted from his local day `today` (YYYY-MM-DD). Today counts as 0 days away. */
export function nextOn(d: Pick<YearlyDate, 'month' | 'day'>, today: string): { on: string; inDays: number } {
  const [y = 0, m = 1, dd = 1] = today.split('-').map(Number);
  const now = utcDay(y, m, dd);
  for (const year of [y, y + 1]) {
    const f = fallsOn(d, year);
    const at = utcDay(year, f.month, f.day);
    if (at >= now) return { on: `${year}-${String(f.month).padStart(2, '0')}-${String(f.day).padStart(2, '0')}`, inDays: at - now };
  }
  throw new Error('unreachable');
}

/** Whole days from one local day to another (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  const at = (d: string): number => {
    const [y = 0, m = 1, dd = 1] = d.split('-').map(Number);
    return utcDay(y, m, dd);
  };
  return at(to) - at(from);
}

const weekday = (on: string): string => new Date(`${on}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

export function dateLine(d: YearlyDate, today: string): string {
  const n = nextOn(d, today);
  const when = n.inDays === 0 ? 'TODAY' : n.inDays === 1 ? 'tomorrow' : `in ${n.inDays} days, ${weekday(n.on)} ${n.on}`;
  const turns = d.year !== undefined ? `, year ${d.year} (${Number(n.on.slice(0, 4)) - d.year} years on the next one)` : '';
  return `${d.who}: ${d.what}, ${d.day} ${MONTHS[d.month - 1]}${turns}; next ${when}`;
}

/** What the model is told about his dates every turn. The numbers are what forget_date takes. */
export function datesNote(dates: YearlyDate[], today: string): string {
  if (dates.length === 0) return 'Days of his family and friends that come round every year (birthdays, anniversaries): none kept yet. When he tells you one, keep it with save_date, so he is told a week before and that morning.';
  return `Days that come round every year, kept with save_date (he is told a week before and that morning, by the app):\n${dates.map((d, i) => `${i + 1}. ${dateLine(d, today)}`).join('\n')}`;
}

/** The same person and the same kind of day ("Mom", "birthday"), whatever the date. */
export const sameDay = (x: Pick<YearlyDate, 'who' | 'what'>, y: Pick<YearlyDate, 'who' | 'what'>): boolean => x.who.toLowerCase() === y.who.toLowerCase() && x.what.toLowerCase() === y.what.toLowerCase();

/** Nothing new in `told` against what is `kept`: the same day, and no year that is not already there. */
export const nothingNew = (kept: YearlyDate, told: Omit<YearlyDate, 'id' | 'created'>): boolean => sameDay(kept, told) && kept.month === told.month && kept.day === told.day && (told.year === undefined || told.year === kept.year);

export interface Ping {
  date: YearlyDate;
  /** How many days ahead the day is: 0 for that morning, 7 for the week before (1 to 6 when that one was missed). */
  ahead: number;
  on: string;
  key: string;
}

const dayMonth = (on: string): string => `${weekday(on)} ${Number(on.slice(8))} ${MONTHS[Number(on.slice(5, 7)) - 1]}`;

/** The plain line that goes out when the model cannot write one. Short, with no label in front, and right for any name ("Mom", "Us"). */
export function plainPing(p: Ping): string {
  const what = `${p.date.who}: ${p.date.what}`;
  return p.ahead === 0 ? `${what} today.` : p.ahead === 7 ? `${what} in a week, ${dayMonth(p.on)}.` : `${what} in ${p.ahead} day${p.ahead === 1 ? '' : 's'}, ${dayMonth(p.on)}.`;
}

export const DEFAULT_PING_TIME = '07:30';
const KV_PREFIX = 'dateping:';
const PING_MODEL_MS = 45_000;
const PING_MAX = 220;
const WEEK = 7;

const PING_ASK = (p: Ping, today: string): string =>
  `[From the app, not from him] Write the one short line you send him now, first, on your own: ${p.ahead === 0 ? 'today is' : p.ahead === WEEK ? 'a week from today is' : `${p.ahead} day(s) from today is`} a day he asked to be told about. ${dateLine(p.date, today)}. One line, the way you text him, with the name in it${p.ahead === 0 ? '' : ' and the weekday or date'}. No greeting, no label, no question, nothing else.`;

/**
 * Sends the two pings per date: a week before and that morning, from the time of his morning brief on.
 * The line is written by the model in the agent's own voice; when the model is down or writes something
 * unusable, a plain line goes out instead, so a date is never missed because of the model.
 * - A date is never pinged on the day he told it: he knows it that day.
 * - A week-before ping that was missed (the PC was off that day) goes out on the next morning it can, with the
 *   right number of days. A date he told less than a week ahead gets no such line: only that morning's.
 * - Nothing goes out at night, or while a message of his is being answered.
 */
export class DatePings {
  /** Set by the program: true while a message of the owner's is being answered. */
  busy: (() => boolean) | undefined;
  private running: Promise<void> | undefined;
  /** A line already written for a ping whose send failed, so the retry does not pay for the model again. */
  private written = new Map<string, string>();

  constructor(
    private store: Store,
    private tz: string,
    private brain?: Brain,
    private modelMs = PING_MODEL_MS,
  ) {}

  /** The pings that are due now and have not gone out. */
  due(now: Date): Ping[] {
    if (inQuietHours(now, this.tz)) return [];
    const at = this.store.getKv('brief_time');
    const [h = 7, mi = 30] = (at && /^\d{1,2}:\d{2}$/.test(at) ? at : DEFAULT_PING_TIME).split(':').map(Number);
    const w = wall(now, this.tz);
    if (w.h * 60 + w.mi < h * 60 + mi) return [];
    const today = dayKey(now, this.tz);
    const out: Ping[] = [];
    for (const date of this.store.dates()) {
      const told = dayKey(date.created, this.tz);
      if (told >= today) continue;
      const n = nextOn(date, today);
      if (n.inDays === 0) {
        const key = `${KV_PREFIX}${date.id}:${n.on}:0`;
        if (this.store.getKv(key) === undefined) out.push({ date, ahead: 0, on: n.on, key });
      } else if (n.inDays <= WEEK) {
        // Only for a date he told before the week began: one told inside the week is fresh in his mind.
        const weekStart = daysBetween(told, n.on) > WEEK;
        const key = `${KV_PREFIX}${date.id}:${n.on}:${WEEK}`;
        if (weekStart && this.store.getKv(key) === undefined) out.push({ date, ahead: n.inDays, on: n.on, key });
      }
    }
    return out;
  }

  /**
   * One ping a tick at most, so two dates on one day do not land in the same second. The caller need not wait:
   * while one ping is being written, further ticks do nothing. `done()` resolves when none is in flight.
   */
  tick(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    if (this.running || this.busy?.()) return this.running ?? Promise.resolve();
    const p = this.due(now)[0];
    if (!p) return Promise.resolve();
    this.running = this.one(p, now, send).finally(() => (this.running = undefined));
    return this.running;
  }

  async done(): Promise<void> {
    await this.running;
  }

  /**
   * Marks one ping as told, so it never goes out again. For a caller that told it some other way, such as inside
   * the morning brief. Call it only after the line really went out.
   */
  told(p: Ping, now: Date): void {
    this.store.setKv(p.key, now.toISOString());
    this.written.delete(p.key);
  }

  private async one(p: Ping, now: Date, send: (text: string) => Promise<void>): Promise<void> {
    try {
      const today = dayKey(now, this.tz);
      const line = this.written.get(p.key) ?? (await this.write(p, today));
      this.written.set(p.key, line);
      await send(line);
      this.told(p, now); // only after it really went out
      this.store.audit('job', `date ping sent (${p.ahead === 0 ? 'that morning' : p.ahead === WEEK ? 'a week before' : 'days before, the week-before one was missed'})`);
      this.prune(today);
    } catch (e) {
      this.store.audit('error', `date ping not sent (${e instanceof Error ? e.name : 'error'}), trying again next tick`);
    }
  }

  private async write(p: Ping, today: string): Promise<string> {
    const plain = plainPing(p);
    if (!this.brain) return plain;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.modelMs);
    try {
      const reply = await this.brain.reply([{ role: 'user', text: PING_ASK(p, today) }], { signal: ctl.signal });
      this.store.audit('model', `${reply.model} in=${reply.inputTokens} out=${reply.outputTokens}`);
      const line = reply.text.split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
      // Used only when it is one plain line that names whose day it is. Anything else: the plain line.
      const ok = line.length > 0 && line.length <= PING_MAX && !/[[\]<>{}]/.test(line) && line.toLowerCase().includes(p.date.who.toLowerCase().split(' ')[0]!);
      if (!ok) this.store.audit('job', 'date ping: the model line was not usable, plain line sent');
      return ok ? line : plain;
    } catch {
      this.store.audit('job', 'date ping: the model did not answer, plain line sent');
      return plain;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Marks of pings for days that have passed are removed, so the table does not grow for ever. */
  private prune(today: string): void {
    for (const k of this.store.kvKeys(KV_PREFIX)) {
      const on = k.split(':')[2] ?? '';
      if (on < today) this.store.deleteKv(k);
    }
  }
}
