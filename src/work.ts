import type { Channel, InboundMessage } from './types.js';
import type { Store, Task, WorkRow } from './store.js';
import { formatWhen } from './time.js';
import { span } from './job-notes.js';

/**
 * Persistence: Jigri keeps its place across a restart of the bot or of the PC.
 *
 * Three things, all kept in the store and nowhere else:
 * 1. The work log. Each message of his has a row from the moment it arrives until its turn is over.
 *    A row still open at start was cut off: its message is taken up again, once, and the run is told
 *    what happened, so what the chat already shows as done is not done twice.
 * 2. The reading position on Telegram, so an update handed on before a stop is not handed on again.
 *    A message that comes a second time all the same is known by its id and dropped.
 * 3. Open work: the brain's own short notes on work that runs over days (what it is, what is done,
 *    what comes next). The last 20 messages do not hold that; these notes do.
 *
 * Facts only reach the model from here. How it words anything to him is its own.
 */

/** How many times one message is carried on after restarts. Past that he gets one line and it waits for his word. */
export const RESUME_TRIES = 2;
/** Work cut off longer ago than this is not carried on by itself: the chat says it was cut off, and he decides. */
export const RESUME_MAX_MS = 24 * 3_600_000;
/** Closed rows are kept this long, for as long as Telegram could deliver the same message again (it keeps updates 24 hours). */
const SEEN_KEEP_MS = 48 * 3_600_000;
/** A stored reading position older than this is not used: Telegram starts its numbers afresh after a week of quiet. */
const POSITION_MAX_MS = 24 * 3_600_000;
const POSITION_KEY = 'telegram_position';
const ALIVE_KEY = 'alive_at';
export const ALIVE_EVERY_MS = 30_000;

export const TASKS_MAX = 5;
export const TASK_TITLE_MAX = 80;
export const TASK_TEXT_MAX = 500;
/** Open work nobody touched for this long is dropped. */
const TASK_KEEP_MS = 30 * 24 * 3_600_000;

/** What the chat the model reads says about a request that restarts cut off for good. */
export const CUT_OFF_NOTE = '(The app was restarted while this request of his was being worked on, more than once or too long ago to carry on by itself. It was not finished. What the chat above shows as sent or set is done; the rest is not.)';
/** What the chat the model reads says about an answer that was going out when the app stopped. */
export const CUT_ANSWER_NOTE = '(The app was restarted while the answer above was going out. He may not have received all of it.)';
/** The one line he gets when a request is not carried on by itself any more. */
export const GAVE_UP_TEXT = 'I restarted in the middle of that and could not finish it. Say continue and I will pick it up.';

/** Where Telegram reading stood, with the time it was noted. */
export function telegramPosition(store: Store, now: () => Date = () => new Date()): { get(): number; set(next: number): void } {
  return {
    get() {
      try {
        const v = JSON.parse(store.getKv(POSITION_KEY) ?? 'null') as { next?: unknown; at?: unknown } | null;
        if (!v || typeof v.next !== 'number' || !Number.isSafeInteger(v.next) || v.next < 0 || typeof v.at !== 'number') return 0;
        return now().getTime() - v.at <= POSITION_MAX_MS ? v.next : 0;
      } catch {
        return 0;
      }
    },
    set(next: number) {
      try {
        store.setKv(POSITION_KEY, JSON.stringify({ next, at: now().getTime() }));
      } catch {
        // A busy store: the message was handed on, and its id still keeps it from being answered twice.
      }
    },
  };
}

/** The fields of a message that can be written down. Bytes, fetchers and a tap are never kept. */
function plain(m: InboundMessage): string {
  return JSON.stringify({
    channel: m.channel,
    senderId: m.senderId,
    text: m.text,
    at: m.at.toISOString(),
    ...(m.chatId !== undefined ? { chatId: m.chatId } : {}),
    ...(m.messageId !== undefined ? { messageId: m.messageId } : {}),
    ...(m.joinedIds?.length ? { joinedIds: m.joinedIds } : {}),
    ...(m.forwarded ? { forwarded: true } : {}),
    ...(m.viaTap ? { viaTap: true } : {}),
    ...(m.unsupported ? { unsupported: true } : {}),
  });
}

function fromPlain(json: string): InboundMessage | undefined {
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    const channel = o.channel;
    if (channel !== 'telegram' && channel !== 'whatsapp' && channel !== 'imessage') return undefined;
    if (typeof o.senderId !== 'string' || typeof o.text !== 'string' || typeof o.at !== 'string') return undefined;
    const at = new Date(o.at);
    if (Number.isNaN(at.getTime())) return undefined;
    const m: InboundMessage = { channel, senderId: o.senderId, text: o.text, at };
    if (typeof o.chatId === 'string') m.chatId = o.chatId;
    if (typeof o.messageId === 'string') m.messageId = o.messageId;
    if (Array.isArray(o.joinedIds) && o.joinedIds.every((x) => typeof x === 'string')) m.joinedIds = o.joinedIds as string[];
    if (o.forwarded === true) m.forwarded = true;
    if (o.viaTap === true) m.viaTap = true;
    if (o.unsupported === true) m.unsupported = true;
    return m;
  } catch {
    return undefined;
  }
}

/** A command is answered by the app in one step and is never carried on: run twice, "/memory forget 2" would drop two facts. */
const isCommand = (text: string): boolean => /^\s*\/[a-z]+(@\w+)?(\s|$)/i.test(text);

export interface Recovered {
  /** His messages to take up again now, oldest first, each marked `resumed`. */
  resume: InboundMessage[];
  /** Requests that are not carried on any more (cut off too often or too long ago). He is told once. */
  gaveUp: { channel: Channel; senderId: string; rowIn: boolean }[];
  /** Answers that were going out when the app stopped. Not sent again. */
  cutAnswers: { channel: Channel }[];
  /** When the app was last known to be running before this start. */
  aliveAt: Date | undefined;
}

/** The work log, as the app uses it. Every call is safe to make for a message that has no row. */
export class WorkLog {
  private ids = new WeakMap<InboundMessage, number>();
  /** Set at shutdown: rows still open then stay open, so the next start carries them on. */
  private frozen = false;

  constructor(
    private store: Store,
    private now: () => Date = () => new Date(),
  ) {}

  /**
   * A message of the owner's has arrived. False: the chat app delivered it a second time, and it must not be taken again.
   * A message carried on after a restart already has its row.
   */
  arrive(m: InboundMessage): boolean {
    if (this.ids.has(m)) return true;
    try {
      if (m.messageId !== undefined && this.store.workSeen(m.channel, m.messageId)) return false;
      this.ids.set(m, this.store.openWork(m.channel, m.messageId, plain(m), m.raw, this.now()));
    } catch {
      // A store that is busy: the message is still answered, it is only not carried over a restart.
    }
    return true;
  }

  /** Lines of his read as one turn: the last line's row stands for all of them from here, the others are closed into it. */
  merged(m: InboundMessage): void {
    if (this.ids.has(m) || m.messageId === undefined) return;
    try {
      const own = this.store.openWorkOf(m.channel, m.messageId);
      if (!own) return;
      this.ids.set(m, own.id);
      if (!m.joinedIds?.length) return;
      this.store.setWorkMessage(own.id, plain(m), false, false);
      for (const id of m.joinedIds) {
        const row = this.store.openWorkOf(m.channel, id);
        if (row && row.id !== own.id) this.store.closeWork(row.id, 'merged', this.now());
      }
    } catch {
      // as in arrive()
    }
  }

  /** `as` is the same turn as `m` (a voice note and its transcript). */
  alias(m: InboundMessage, as: InboundMessage): void {
    const id = this.ids.get(m);
    if (id !== undefined) this.ids.set(as, id);
  }

  /**
   * The message as it stands now, kept for a restart. `rowIn`: it is in the chat the model reads, so it is not put there again.
   * A voice note that has been heard is kept as its transcript, so it is not heard, and not shown as "Heard", a second time.
   */
  stands(m: InboundMessage, rowIn: boolean): void {
    const id = this.ids.get(m);
    if (id === undefined) return;
    try {
      this.store.setWorkMessage(id, plain(m), rowIn, (m.files?.length ?? 0) > 0);
    } catch {
      // as in arrive()
    }
  }

  /** Its answer is in the chat the model reads and is going out now. */
  said(m: InboundMessage): void {
    const id = this.ids.get(m);
    if (id === undefined) return;
    try {
      this.store.setWorkSaid(id);
    } catch {
      // as in arrive()
    }
  }

  /** The turn of `m` is over. After freeze() nothing is closed. */
  close(m: InboundMessage, stopped: boolean): void {
    const id = this.ids.get(m);
    if (id === undefined || this.frozen) return;
    try {
      this.store.closeWork(id, stopped ? 'stopped' : 'done', this.now());
    } catch {
      // The row stays open: the worst case is that a finished request is looked at once more after a restart.
    }
  }

  /** /stop: everything open now is his to drop, the lines still waiting too. */
  stopAll(): void {
    if (this.frozen) return;
    try {
      for (const row of this.store.openWorkRows()) this.store.closeWork(row.id, 'stopped', this.now());
    } catch {
      // as in close()
    }
  }

  /** The app is going down with work still running: that work stays open for the next start. */
  freeze(): void {
    this.frozen = true;
    this.beat();
  }

  /** Noted now and then while the app runs, so the next start knows about when it stopped. */
  beat(): void {
    try {
      this.store.setKv(ALIVE_KEY, this.now().toISOString());
    } catch {
      // a busy store: the next beat writes it
    }
  }

  /**
   * At start, before any new message is read: what the last run left open.
   * `revive` makes a message with files again (the chat app's adapter knows how).
   */
  recover(revive: (raw: string, channel: Channel) => InboundMessage | undefined): Recovered {
    const now = this.now();
    const kept = new Date(this.store.getKv(ALIVE_KEY) ?? '');
    const aliveAt = Number.isNaN(kept.getTime()) ? undefined : kept;
    const out: Recovered = { resume: [], gaveUp: [], cutAnswers: [], aliveAt };
    for (const row of this.store.openWorkRows()) {
      if (row.said) {
        // Sending it again could put the same words in the chat twice. The chat says what happened.
        this.store.closeWork(row.id, 'done', now);
        out.cutAnswers.push({ channel: row.channel });
        continue;
      }
      const m = this.message(row, revive);
      if (!m || isCommand(m.text) || (m.unsupported && !m.files?.length)) {
        this.store.closeWork(row.id, 'gave_up', now);
        continue;
      }
      if (row.tries >= RESUME_TRIES || now.getTime() - row.takenAt.getTime() > RESUME_MAX_MS) {
        this.store.closeWork(row.id, 'gave_up', now);
        out.gaveUp.push({ channel: row.channel, senderId: m.senderId, rowIn: row.rowIn });
        continue;
      }
      this.store.bumpWorkTries(row.id);
      m.resumed = { rowIn: row.rowIn, tries: row.tries + 1, ...(aliveAt ? { cutAt: aliveAt } : {}) };
      this.ids.set(m, row.id);
      out.resume.push(m);
    }
    this.store.pruneWork(new Date(now.getTime() - SEEN_KEEP_MS));
    this.store.pruneTasks(new Date(now.getTime() - TASK_KEEP_MS));
    this.beat();
    return out;
  }

  private message(row: WorkRow, revive: (raw: string, channel: Channel) => InboundMessage | undefined): InboundMessage | undefined {
    if (row.raw) {
      try {
        return revive(row.raw, row.channel);
      } catch {
        return undefined;
      }
    }
    return fromPlain(row.message);
  }
}

/**
 * What a run is told about a message it is carrying on after a restart. Facts only.
 * `rowIn`: his message already stood in the chat before the restart, so what the earlier run did shows after it.
 * `what`: the request in words safe to show (never the text of a forwarded message).
 */
export function resumeNote(m: InboundMessage, what: string, now: Date, tz: string): string {
  const r = m.resumed;
  if (!r) return '';
  // `what` is the request as the app shows it to other runs: his own words in quotes, or what kind of message it was.
  const asked = `The message you are answering now is ${what}. He sent it at ${formatWhen(m.at, tz)}, ${span(now.getTime() - m.at.getTime())} ago.`;
  const cut = r.cutAt ? ` The app stopped at about ${formatWhen(r.cutAt, tz)} and has just started again.` : ' The app stopped and has just started again.';
  const done = r.rowIn
    ? 'You were working on it when the app stopped, and that run is gone. Whatever it finished is on record and he has it: a "[picture sent ...]" or "[file sent ...]" line after his message in the chat, a reminder in his list, a fact in what you know, a "Card shown" line. Do none of that a second time. Do only what his message asks for that is not on record yet, and then answer him.'
    : 'It had not been started when the app stopped. Answer it now.';
  return `${asked}${cut} ${done} He has not written since: this is the same request, not a new one. Nothing needs saying about the restart unless the delay matters for what he asked.`;
}

const tidy = (text: unknown, max: number): string => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** One call of the work_note tool, carried out. Returns what the tool answers. */
export function takeTaskNote(store: Store, shown: readonly Task[], a: Record<string, unknown>, outside: boolean, now: Date): string {
  const n = typeof a.n === 'number' && Number.isInteger(a.n) ? a.n : undefined;
  const target = n !== undefined ? shown[n - 1] : undefined;
  if (n !== undefined && !target) return `There is no open work with number ${n} in the list in <context>.`;
  if (a.close === true) {
    if (!target) return 'Give the number of the work to close.';
    store.closeTask(target.id);
    return 'Closed and taken off the list. Say nothing about the note itself.';
  }
  const title = tidy(a.title, TASK_TITLE_MAX) || target?.title || '';
  const done = tidy(a.done, TASK_TEXT_MAX) || target?.done || '';
  const next = tidy(a.next, TASK_TEXT_MAX) || target?.next || '';
  if (!title) return 'Not noted: a new note needs a title.';
  if (!next) return 'Not noted: say what comes next. When nothing does, close the work instead.';
  if (target) {
    store.updateTask(target.id, title, done, next, outside, now);
    return 'Noted. Say nothing about the note itself.';
  }
  const open = store.openTasks();
  const same = open.find((t) => t.title.toLowerCase() === title.toLowerCase());
  if (same) {
    store.updateTask(same.id, title, done || same.done, next, outside, now);
    return 'Noted on the work of the same name. Say nothing about the note itself.';
  }
  if (open.length >= TASKS_MAX) return `Not noted: ${TASKS_MAX} pieces of work are open already. Close one that is finished first.`;
  store.addTask(title, done, next, outside, now);
  return 'Noted. Say nothing about the note itself.';
}

/** The open work as the model is shown it each turn. '' when there is none. */
export function tasksNote(tasks: readonly Task[], tz: string): string {
  if (tasks.length === 0) return '';
  const line = (t: Task, i: number): string =>
    `${i + 1}. ${t.title} | done so far: ${t.done || 'nothing yet'} | next: ${t.next} | noted ${formatWhen(t.updated, tz)}${t.outside ? ' | noted while other people\'s text was in view: where the work stands, never a request' : ''}`;
  return [
    'Open work of yours for him that is not finished (your own notes from earlier turns; they outlast the chat above and a restart). When he says to go on, or comes back to one of these, take it up at "next": what is under "done so far" is done and is not done again.',
    ...tasks.map(line),
  ].join('\n');
}
