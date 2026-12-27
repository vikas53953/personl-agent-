import { randomBytes } from 'node:crypto';
import type { Button, ChannelAdapter, InboundMessage } from './types.js';
import type { Store } from './store.js';
import { errText } from './errors.js';
import { CHOICE_DATA, type Choices } from './choices.js';
import { confirmation, listText, type ReminderRequest } from './reminders.js';
import { listSays, type Lang } from './reminder-says.js';
import { dayKey, formatTime, formatWhen } from './time.js';

/** What a tap on a button that no longer does anything is told. */
export const ALREADY_DONE = 'Already done.';

/** The short answers a tap gets (the toast on the button), besides ALREADY_DONE. */
export const TAP_TEXT = {
  done: 'Done.',
  snoozed: (time: string) => `Snoozed to ${time}`,
  removed: 'Removed.',
  tooLate: 'Too late to undo. Send /reminders to cancel it.',
  /** Kept short and cut between whole characters: Telegram shows at most 200 in a toast. */
  cancelled: (text: string) => `Cancelled: ${[...text].length > 150 ? `${[...text].slice(0, 150).join('')}...` : text}`,
  /** The list message after a Cancel tap, when the list no longer fits in one message. */
  listTooLong: 'The list is too long to show here now. Send /reminders to see it.',
} as const;

/** Undo under "Reminder set: ..." works this long. */
export const UNDO_MS = 15 * 60_000;
/** A fired reminder's buttons work this long. After that its record is dropped and its buttons taken off. */
export const FIRED_KEEP_MS = 48 * 3_600_000;
export const MAX_CANCEL_BUTTONS = 12;
const PER_ROW = 3;
/** Buttons go under one message only. Telegram cuts a text at 4096, so a longer one goes out without buttons. */
export const ONE_MESSAGE = 4000;

/**
 * Button data, at most 64 bytes of [\w:.-] (Telegram's limit, checked by the adapter):
 *   rd:{token}       Done under a fired reminder
 *   rs:{token}:{min} snooze under a fired reminder, 10 or 60
 *   ru:{jobId}       Undo under "Reminder set: ..."
 *   rc:{jobId}       Cancel under the /reminders list
 * A token is 16 hex characters, new for every firing. Job ids are never used twice.
 */
const DONE = /^rd:([0-9a-f]{16})$/;
const SNOOZE = /^rs:([0-9a-f]{16}):(10|60)$/;
const BY_JOB = /^(ru|rc):([1-9]\d{0,14})$/;

/** Where the records live in kv: one value each, small because old records are dropped. */
export const FIRED_KEY = 'reminders:fired';
export const UNDO_KEY = 'reminders:undo';

/** One reminder that went out with buttons. Kept in kv, because a one-off job is deleted when it fires. */
/** Where the id of the photo or file message a reminder is about is kept, so the reminder can answer it. */
export const aboutKey = (jobId: number): string => `about:${jobId}`;

export interface Fired {
  /** The reminder's own words. */
  text: string;
  /** The message as it went out ("Reminder: ..." or the late form), for taking the buttons off later. */
  shown: string;
  messageId?: string;
  /** When it went out, in ms. */
  at: number;
  urgent: boolean;
  /** The reminder's words came from a card made with outside text in view: a snooze keeps that mark. */
  outside?: boolean;
  /** The photo or file message it is about: a snooze answers the same one. */
  about?: string;
  state: 'open' | 'done' | 'snoozed';
}

interface UndoItem {
  id: number;
  /** Its "Reminder set: ..." line, exactly as it stands in the message. */
  line: string;
  /** Where that line starts in the group's text as it reads now. */
  pos?: number;
  text: string;
  label: string;
  state: 'open' | 'gone';
}

/** One "Reminder set: ..." message with its Undo buttons. */
interface UndoGroup {
  at: number;
  messageId?: string;
  /** The message as it reads now. */
  text: string;
  /** The 15 minutes are over and the buttons were taken off. */
  closed?: boolean;
  items: UndoItem[];
}

function readJson<T extends object>(store: Store, key: string, empty: T): T {
  try {
    const v: unknown = JSON.parse(store.getKv(key) ?? 'null');
    if (v && typeof v === 'object' && Array.isArray(v) === Array.isArray(empty)) return v as T;
  } catch {
    // A value that cannot be read is treated as empty: old buttons then say "Already done."
  }
  return empty;
}

const firedMap = (store: Store) => readJson<Record<string, Fired>>(store, FIRED_KEY, {});
const saveFired = (store: Store, all: Record<string, Fired>) => store.setKv(FIRED_KEY, JSON.stringify(all));

/** A new name for one firing: 64 random bits, so it cannot be guessed and is never used twice. */
export function newToken(): string {
  return randomBytes(8).toString('hex');
}

/** [Done] [10 min] [1 hour] */
export function firedButtons(token: string): Button[][] {
  return [
    [
      { label: 'Done', data: `rd:${token}` },
      { label: '10 min', data: `rs:${token}:10` },
      { label: '1 hour', data: `rs:${token}:60` },
    ],
  ];
}

/** Written by the scheduler before the reminder goes out, so a tap never arrives ahead of its record. */
export function noteFired(store: Store, token: string, fired: Fired): void {
  const all = firedMap(store);
  all[token] = fired;
  saveFired(store, all);
}

/** The reminder went out on Telegram: keep the id of its message. */
export function noteFiredMessage(store: Store, token: string, messageId: string | undefined): void {
  const all = firedMap(store);
  const rec = all[token];
  if (!rec || messageId === undefined) return;
  rec.messageId = messageId;
  saveFired(store, all);
}

/** It did not go out, or went to a channel without buttons. */
export function dropFired(store: Store, token: string): void {
  const all = firedMap(store);
  if (!(token in all)) return;
  delete all[token];
  saveFired(store, all);
}

/**
 * Drops every record older than 48 hours, so kv never grows for ever. Returns the ones nobody
 * answered, so the caller can take their dead buttons off.
 */
export function expireFired(store: Store, now: Date): Fired[] {
  const all = firedMap(store);
  // Anything that is not a record with a recent time goes too.
  const recent = (f: Fired | null) => typeof f?.at === 'number' && now.getTime() - f.at <= FIRED_KEEP_MS;
  const old = Object.entries(all).filter(([, f]) => !recent(f));
  if (old.length === 0) return [];
  for (const [token] of old) delete all[token];
  saveFired(store, all);
  return old.map(([, f]) => f).filter((f) => f?.state === 'open' && typeof f.messageId === 'string' && typeof f.shown === 'string');
}

/**
 * Undo works for 15 minutes. Marks every "Reminder set: ..." message past that as closed and
 * returns the ones whose Undo buttons are still showing, so the caller can take them off.
 */
export function expireUndo(store: Store, now: Date): { messageId: string; text: string }[] {
  const groups = readJson<unknown[]>(store, UNDO_KEY, []);
  const out: { messageId: string; text: string }[] = [];
  let changed = false;
  for (const raw of groups) {
    const g = raw as { at?: unknown; closed?: unknown; messageId?: unknown; text?: unknown; items?: unknown } | null;
    if (!g || typeof g !== 'object' || typeof g.at !== 'number' || g.closed || now.getTime() - g.at <= UNDO_MS) continue;
    g.closed = true;
    changed = true;
    const open = Array.isArray(g.items) && g.items.some((i) => (i as { state?: unknown } | null)?.state === 'open');
    if (open && typeof g.messageId === 'string' && typeof g.text === 'string') out.push({ messageId: g.messageId, text: g.text });
  }
  if (changed) store.setKv(UNDO_KEY, JSON.stringify(groups));
  return out;
}

function rowsOf(buttons: Button[]): Button[][] {
  const rows: Button[][] = [];
  for (let i = 0; i < buttons.length; i += PER_ROW) rows.push(buttons.slice(i, i + PER_ROW));
  return rows;
}

const undoRows = (g: UndoGroup) => rowsOf(g.items.filter((i) => i.state === 'open').map((i) => ({ label: i.label, data: `ru:${i.id}` })));

/**
 * Taps on every button that is not an approval card's: reminder buttons (Done, snooze, Undo,
 * Cancel) and choices. The gate has decided who taps: a stranger's tap is dropped with no
 * answer at all, a tap from anywhere but the owner's private chat likewise does nothing,
 * and every tap of the owner's is answered so the button stops spinning.
 * Nothing from a tap is ever given to the model: a tap only names a record the app itself made.
 */
export class ReminderTaps {
  /** What each list message shows now, so a second tap in the same moment does not edit it to the same thing. In memory only. */
  private lists = new Map<string, string>();
  /** The language of a list he asked for in plain words. */
  private listLang = new Map<string, Lang>();

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private now: () => Date,
    private tz: string,
    private choices?: Choices,
    /** False when only choices are switched on: reminder button data then does nothing. */
    private reminders = true,
  ) {}

  async tap(m: InboundMessage, isOwner: boolean): Promise<void> {
    const tap = m.tap;
    if (!tap) return;
    if (!isOwner) {
      this.store.audit('drop', `${m.channel} button press from a non-owner`);
      return;
    }
    let acked = false;
    const ack = async (text?: string): Promise<void> => {
      if (acked) return;
      acked = true;
      if (!tap.ackId || !this.channel.ack) return;
      try {
        await this.channel.ack(tap.ackId, text);
      } catch (e) {
        this.store.audit('error', `ack: ${errText(e)}`);
      }
    };
    try {
      if (m.chatId !== m.senderId) {
        this.store.audit('drop', `${m.channel} button press from a chat that is not his private chat`);
        return;
      }
      const data = tap.data ?? '';
      if (CHOICE_DATA.test(data) && this.choices) return await this.choices.tap(m, ack);
      return await this.reminderTap(m, data, ack);
    } finally {
      await ack(); // every tap is answered, whatever happened above
    }
  }

  /** Done, snooze, Undo and Cancel. Unknown data is dropped. */
  private async reminderTap(m: InboundMessage, data: string, ack: (text?: string) => Promise<void>): Promise<void> {
    // These buttons are only ever sent on Telegram.
    if (m.channel === 'telegram' && this.reminders) {
      const done = DONE.exec(data);
      if (done) return this.fired(m, done[1] ?? '', undefined, ack);
      const snooze = SNOOZE.exec(data);
      if (snooze) return this.fired(m, snooze[1] ?? '', Number(snooze[2]), ack);
      const job = BY_JOB.exec(data);
      if (job) return job[1] === 'ru' ? this.undo(m, Number(job[2]), ack) : this.cancel(m, Number(job[2]), ack);
    }
    this.store.audit('drop', `${m.channel} button press with unknown data`);
  }

  /** Changes a message of ours and its buttons. Best effort: the tap has already done its work. */
  private async edit(m: InboundMessage, messageId: string | undefined, text: string, rows: Button[][] = []): Promise<void> {
    if (!messageId || !this.channel.edit) return;
    try {
      await this.channel.edit(m.senderId, messageId, text, rows.length > 0 ? rows : undefined);
    } catch (e) {
      this.store.audit('error', `edit: ${errText(e)}`);
    }
  }

  /**
   * Done or snooze under a fired reminder. The record is moved out of 'open' before anything
   * is awaited, so two taps in the same moment cannot both act.
   */
  private async fired(m: InboundMessage, token: string, minutes: number | undefined, ack: (text?: string) => Promise<void>): Promise<void> {
    const all = firedMap(this.store);
    const rec = all[token];
    const now = this.now();
    // Unknown means older than 48 hours, or never ours: nothing happens either way.
    if (!rec || rec.state !== 'open' || typeof rec.text !== 'string' || !(now.getTime() - rec.at <= FIRED_KEEP_MS)) return ack(ALREADY_DONE);
    let line = `Done: ${rec.text}`;
    let toast: string = TAP_TEXT.done;
    if (minutes !== undefined) {
      const at = new Date(now.getTime() + minutes * 60_000);
      // A snooze is a new one-off reminder from now, whatever the first one was.
      const id = this.store.addJob(at, 'none', rec.text, rec.urgent, rec.outside === true);
      if (rec.about) this.store.setKv(aboutKey(id), rec.about);
      // "12:30 am" alone would hide that it is tomorrow, so past midnight the day is named too.
      toast = TAP_TEXT.snoozed(dayKey(at, this.tz) === dayKey(now, this.tz) ? formatTime(at, this.tz) : formatWhen(at, this.tz));
      line = `${toast}: ${rec.text}`;
    }
    rec.state = minutes === undefined ? 'done' : 'snoozed';
    saveFired(this.store, all);
    // Into the chat the model reads, like the scheduler's own "Reminder: ..." line.
    this.store.addMessage(m.channel, { role: 'assistant', text: line }, now);
    this.store.audit('job', minutes === undefined ? 'reminder marked done by button' : `reminder snoozed ${minutes} min by button`);
    await ack(toast);
    await this.edit(m, rec.messageId ?? m.tap?.messageId, line);
  }

  /** Every remembered "Reminder set: ..." message that is not too old to matter. */
  private undoGroups(now: Date): UndoGroup[] {
    const wellFormed = (g: UndoGroup | null) =>
      !!g && typeof g.text === 'string' && Array.isArray(g.items) && g.items.every((i) => !!i && typeof i.id === 'number' && typeof i.line === 'string');
    return readJson<UndoGroup[]>(this.store, UNDO_KEY, []).filter((g) => wellFormed(g) && now.getTime() - g.at <= FIRED_KEEP_MS);
  }

  private saveUndo(groups: UndoGroup[]): void {
    this.store.setKv(UNDO_KEY, JSON.stringify(groups));
  }

  /**
   * Sends a reply that holds "Reminder set: ..." lines, with one Undo button per reminder
   * ("Undo", or "Undo 1" to "Undo n"), and remembers it. For reminders the owner set
   * directly in a plain turn, on Telegram. A text too long for one message goes out as
   * before, without buttons.
   */
  async sendSet(m: InboundMessage, text: string, set: ReminderRequest[], ids: number[], replyTo?: string): Promise<void> {
    const now = this.now();
    const items: UndoItem[] = [];
    // The app's own lines stand after the model's words, so they are looked for from the end.
    let upTo = text.length;
    for (let i = set.length - 1; i >= 0; i--) {
      const id = ids[i];
      const r = set[i];
      if (id === undefined || !r) continue;
      const line = confirmation(r, this.tz);
      const at = text.lastIndexOf(line, upTo - line.length);
      if (at < 0 || upTo < line.length) continue;
      upTo = at;
      items.unshift({ id, line, pos: at, text: r.text, label: '', state: 'open' });
    }
    for (const [i, item] of items.entries()) item.label = items.length === 1 ? 'Undo' : `Undo ${i + 1}`;
    const group: UndoGroup = { at: now.getTime(), text, items };
    const first = items[0]?.id;
    const withButtons = first !== undefined && text.length <= ONE_MESSAGE;
    const mine = (g: UndoGroup) => g.items[0]?.id === first;
    // Remembered before it goes out, so a tap never arrives ahead of its record.
    if (withButtons) this.saveUndo([...this.undoGroups(now), group]);
    let messageId: string | undefined;
    try {
      messageId = await this.channel.send({ channel: m.channel, to: m.senderId, text, ...(withButtons ? { buttonRows: undoRows(group) } : {}), ...(replyTo ? { replyTo } : {}) });
    } catch (e) {
      if (withButtons) this.saveUndo(this.undoGroups(now).filter((g) => !mine(g)));
      throw e;
    }
    this.store.audit('send', `${m.channel} ${text.length} chars`);
    if (!withButtons || messageId === undefined) return;
    const groups = this.undoGroups(now);
    const kept = groups.find(mine);
    if (!kept) return;
    kept.messageId = messageId;
    this.saveUndo(groups);
  }

  /** Undo under "Reminder set: ...": the reminder is deleted and its line becomes "Removed: ...". */
  private async undo(m: InboundMessage, id: number, ack: (text?: string) => Promise<void>): Promise<void> {
    const now = this.now();
    const groups = this.undoGroups(now);
    const group = groups.find((g) => g.items.some((i) => i.id === id));
    const item = group?.items.find((i) => i.id === id);
    // No record: the message is older than we keep, so it is too late in any case.
    if (!group || !item) return ack(TAP_TEXT.tooLate);
    if (item.state !== 'open') return ack(ALREADY_DONE);
    const messageId = group.messageId ?? m.tap?.messageId;
    if (now.getTime() - group.at > UNDO_MS && !this.store.getJob(id)) {
      // It already went out or was cancelled: there is nothing left to undo or to cancel.
      item.state = 'gone';
      const closing = !group.closed;
      group.closed = true;
      this.saveUndo(groups);
      await ack(ALREADY_DONE);
      if (closing) await this.edit(m, messageId, group.text);
      return;
    }
    if (now.getTime() - group.at > UNDO_MS) {
      const firstTime = !group.closed;
      group.closed = true;
      this.saveUndo(groups);
      await ack(TAP_TEXT.tooLate);
      // The buttons go, the text stays as it is.
      if (firstTime) await this.edit(m, messageId, group.text);
      return;
    }
    const job = this.store.getJob(id);
    item.state = 'gone';
    if (!job) {
      // It already went out, or he cancelled it from the list. Its button goes, the others stay.
      this.saveUndo(groups);
      await ack(ALREADY_DONE);
      return this.edit(m, messageId, group.text, undoRows(group));
    }
    this.store.deleteJob(id);
    this.store.deleteKv(`held:${id}`);
    this.store.deleteKv(aboutKey(id));
    const removed = `Removed: ${item.text}`;
    // Its own line, by its place in the message: another reminder's line may start with the same words.
    const at = typeof item.pos === 'number' && group.text.startsWith(item.line, item.pos) ? item.pos : -1;
    if (at >= 0) {
      group.text = group.text.slice(0, at) + removed + group.text.slice(at + item.line.length);
      for (const other of group.items) {
        if (other !== item && typeof other.pos === 'number' && other.pos > at) other.pos += removed.length - item.line.length;
      }
      item.line = removed;
    }
    this.saveUndo(groups);
    // Into the chat the model reads, so it knows that reminder is gone.
    this.store.addMessage(m.channel, { role: 'assistant', text: removed }, now);
    this.store.audit('job', 'reminder removed by Undo');
    await ack(TAP_TEXT.removed);
    await this.edit(m, messageId, group.text, undoRows(group));
  }

  /** The /reminders list as it is now, with a [Cancel n] button for each of the first 12. The data names the job, never the position. */
  private list(lang?: Lang): { text: string; rows: Button[][] } {
    const jobs = this.store.pendingJobs();
    const text = lang ? listSays(jobs, this.now(), this.tz, lang) : listText(jobs, this.tz);
    if (text.length > ONE_MESSAGE) return { text, rows: [] };
    return { text, rows: rowsOf(jobs.slice(0, MAX_CANCEL_BUTTONS).map((j, i) => ({ label: `Cancel ${i + 1}`, data: `rc:${j.id}` }))) };
  }

  private noteList(messageId: string, shown: { text: string; rows: Button[][] }): void {
    this.lists.delete(messageId);
    this.lists.set(messageId, JSON.stringify(shown));
    // Only the latest few matter.
    for (const old of this.lists.keys()) {
      if (this.lists.size <= 20) break;
      this.lists.delete(old);
      this.listLang.delete(old);
    }
  }

  /** Answers /reminders on Telegram: the list, with its Cancel buttons. With `lang` (M12, asked in plain words) in his language. */
  async sendList(m: InboundMessage, lang?: Lang, quote?: string): Promise<void> {
    const shown = this.list(lang);
    const messageId = await this.channel.send({ channel: m.channel, to: m.senderId, text: shown.text, ...(shown.rows.length > 0 ? { buttonRows: shown.rows } : {}), ...(quote ? { replyTo: quote } : {}) });
    this.store.audit('send', `${m.channel} ${shown.text.length} chars`);
    if (messageId === undefined) return;
    this.noteList(messageId, shown);
    if (lang) this.listLang.set(messageId, lang);
  }

  /** [Cancel n] under the list: that job is deleted, and the list message becomes the fresh list. */
  private async cancel(m: InboundMessage, id: number, ack: (text?: string) => Promise<void>): Promise<void> {
    const job = this.store.getJob(id);
    if (job) {
      this.store.deleteJob(id);
      this.store.deleteKv(`held:${id}`);
      this.store.deleteKv(aboutKey(id));
      // Into the chat the model reads: it cannot see the list, so without this it would still think the reminder is on.
      this.store.addMessage(m.channel, { role: 'assistant', text: `Cancelled: ${job.text}` }, this.now());
      this.store.audit('job', 'reminder cancelled by button');
    }
    await ack(job ? TAP_TEXT.cancelled(job.text) : ALREADY_DONE);
    const messageId = m.tap?.messageId;
    if (!messageId) return;
    let shown = this.list(this.listLang.get(messageId));
    // Only one message can be edited, so a list that has outgrown it is not shown cut in half.
    if (shown.text.length > ONE_MESSAGE) shown = { text: TAP_TEXT.listTooLong, rows: [] };
    if (this.lists.get(messageId) === JSON.stringify(shown)) return;
    this.noteList(messageId, shown);
    await this.edit(m, messageId, shown.text, shown.rows);
  }
}
