import { DatabaseSync } from 'node:sqlite';
import { AsideDb, type AsideOptions } from './aside-db.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { takeBackAside } from './aside.js';
import type { AuditKind, Channel, ChatTurn } from './types.js';

/** The columns of a card, in the order they are copied when the table is rebuilt (see migrate). */
const PROPOSAL_COLUMNS = 'id, kind, payload, hash, tainted, created, expires, status, channel, chat, turn, card, message_id';

/** Sprint 5: a card can also be for a watcher. SQLite cannot change a CHECK, so an older file gets the table rebuilt (see migrate). */
const PROPOSALS_TABLE = `CREATE TABLE IF NOT EXISTS proposals (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('mail','event','reminder','watch','errand')),
  payload    TEXT NOT NULL,
  hash       TEXT NOT NULL,
  tainted    INTEGER NOT NULL DEFAULT 0,
  created    TEXT NOT NULL,
  expires    TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('pending','executing','sent','cancelled','expired','replaced','failed','unknown')),
  channel    TEXT NOT NULL,
  chat       TEXT NOT NULL,
  turn       TEXT NOT NULL,
  card       TEXT NOT NULL,
  message_id TEXT
);`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS owner (
  channel   TEXT PRIMARY KEY,
  sender_id TEXT NOT NULL,
  paired_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  role    TEXT NOT NULL CHECK (role IN ('user','assistant')),
  text    TEXT NOT NULL,
  at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  kind   TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  due_at TEXT NOT NULL,
  repeat TEXT NOT NULL CHECK (repeat IN ('none','daily','weekdays','weekly')),
  text   TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS memory (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  fact       TEXT NOT NULL,
  learned_at TEXT NOT NULL,
  said       TEXT
);
CREATE TABLE IF NOT EXISTS followups (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  due_at  TEXT NOT NULL,
  text    TEXT NOT NULL,
  created TEXT NOT NULL,
  status  TEXT NOT NULL CHECK (status IN ('pending','sent','dropped')),
  sent_at TEXT
);
CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
${PROPOSALS_TABLE}
CREATE TABLE IF NOT EXISTS watchers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL CHECK (kind IN ('mail','web')),
  look         TEXT NOT NULL,
  tell_if      TEXT NOT NULL,
  every_hours  INTEGER NOT NULL,
  until        TEXT NOT NULL,
  created      TEXT NOT NULL,
  last_checked TEXT,
  last_tried   TEXT,
  note         TEXT NOT NULL DEFAULT '',
  fails        INTEGER NOT NULL DEFAULT 0,
  fail_told    INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL CHECK (status IN ('active','alert','over')),
  outside      INTEGER NOT NULL DEFAULT 0,
  alert        TEXT,
  mail         TEXT
);
CREATE TABLE IF NOT EXISTS logins (
  site     TEXT PRIMARY KEY,
  user     TEXT NOT NULL,
  secret   TEXT NOT NULL,
  created  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS work (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel    TEXT NOT NULL,
  message_id TEXT,
  message    TEXT NOT NULL,
  raw        TEXT,
  taken_at   TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('open','done','stopped','merged','gave_up')),
  row_in     INTEGER NOT NULL DEFAULT 0,
  said       INTEGER NOT NULL DEFAULT 0,
  tries      INTEGER NOT NULL DEFAULT 0,
  ended_at   TEXT,
  steps      TEXT,
  out        TEXT
);
CREATE INDEX IF NOT EXISTS work_by_message ON work (channel, message_id);
CREATE INDEX IF NOT EXISTS work_by_status ON work (status);
CREATE TABLE IF NOT EXISTS tasks (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  title   TEXT NOT NULL,
  done    TEXT NOT NULL,
  next    TEXT NOT NULL,
  status  TEXT NOT NULL CHECK (status IN ('open','closed')),
  outside INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  away_fact INTEGER
);
`;

export type ProposalKind = 'mail' | 'event' | 'reminder' | 'watch' | 'errand';
export type ProposalStatus = 'pending' | 'executing' | 'sent' | 'cancelled' | 'expired' | 'replaced' | 'failed' | 'unknown';

export interface Proposal {
  id: string;
  kind: ProposalKind;
  /** Canonical JSON, exactly as hashed at card time. */
  payload: string;
  /** SHA-256 of payload, hex. */
  hash: string;
  tainted: boolean;
  created: Date;
  expires: Date;
  status: ProposalStatus;
  channel: Channel;
  /** The owner's chat the card went to. */
  chat: string;
  /** Proposals made from one reply share this, so they do not replace each other. */
  turn: string;
  /** The card text as shown. */
  card: string;
  messageId?: string;
}

interface ProposalRow {
  id: string;
  kind: ProposalKind;
  payload: string;
  hash: string;
  tainted: number;
  created: string;
  expires: string;
  status: ProposalStatus;
  channel: Channel;
  chat: string;
  turn: string;
  card: string;
  message_id: string | null;
}

const toProposal = (r: ProposalRow): Proposal => ({
  id: r.id,
  kind: r.kind,
  payload: r.payload,
  hash: r.hash,
  tainted: r.tainted === 1,
  created: new Date(r.created),
  expires: new Date(r.expires),
  status: r.status,
  channel: r.channel,
  chat: r.chat,
  turn: r.turn,
  card: r.card,
  ...(r.message_id ? { messageId: r.message_id } : {}),
});

export interface AuditRow {
  at: string;
  kind: AuditKind;
  detail: string;
}

/** One message of his from the moment it arrives until its turn is over (src/work.ts). A row still open at start was cut off. */
export type WorkStatus = 'open' | 'done' | 'stopped' | 'merged' | 'gave_up';

export interface WorkRow {
  id: number;
  channel: Channel;
  messageId?: string;
  /** The message as JSON, without bytes or functions. Emptied when the row is closed: the chat history keeps his words. */
  message: string;
  /** What the chat app's adapter needs to make the message again with its files (src/work.ts). */
  raw?: string;
  takenAt: Date;
  status: WorkStatus;
  /** His message is in the chat the model reads. */
  rowIn: boolean;
  /** Its answer has been written into the chat and had started going out. */
  said: boolean;
  /** How many times it was carried on after a restart. */
  tries: number;
  /** JSON: what its run has done so far that must not be done twice (src/work.ts). */
  steps?: string;
  /** JSON: the answer going out, part by part, and how many parts have gone (src/work.ts). */
  out?: string;
}

interface WorkDbRow {
  id: number;
  channel: Channel;
  message_id: string | null;
  message: string;
  raw: string | null;
  taken_at: string;
  status: WorkStatus;
  row_in: number;
  said: number;
  tries: number;
  steps: string | null;
  out: string | null;
}

const toWork = (r: WorkDbRow): WorkRow => ({
  id: Number(r.id),
  channel: r.channel,
  ...(r.message_id ? { messageId: r.message_id } : {}),
  message: r.message,
  ...(r.raw ? { raw: r.raw } : {}),
  takenAt: new Date(r.taken_at),
  status: r.status,
  rowIn: r.row_in === 1,
  said: r.said === 1,
  tries: Number(r.tries),
  ...(r.steps ? { steps: r.steps } : {}),
  ...(r.out ? { out: r.out } : {}),
});

/** Work that runs over days, as the brain itself noted it (src/work.ts). Never his words. */
export interface Task {
  id: number;
  title: string;
  done: string;
  next: string;
  /** Noted while text he did not write was in view (law 4). */
  outside: boolean;
  created: Date;
  updated: Date;
}

interface TaskRow {
  id: number;
  title: string;
  done: string;
  next: string;
  outside: number;
  created: string;
  updated: string;
}

const toTask = (r: TaskRow): Task => ({ id: Number(r.id), title: r.title, done: r.done, next: r.next, outside: r.outside === 1, created: new Date(r.created), updated: new Date(r.updated) });

export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly';

export interface Job {
  id: number;
  dueAt: Date;
  repeat: Repeat;
  text: string;
  urgent: boolean;
  /** Its words came from a card made while text he did not write was in view (law 4). His tap set it; the words are not his. */
  outside?: boolean;
}

interface JobRow {
  id: number;
  due_at: string;
  repeat: Repeat;
  text: string;
  urgent: number;
  outside?: number;
}

const toJob = (r: JobRow): Job => ({
  id: Number(r.id),
  dueAt: new Date(r.due_at),
  repeat: r.repeat,
  text: r.text,
  urgent: r.urgent === 1,
  ...(r.outside === 1 ? { outside: true } : {}),
});

export interface Fact {
  id: number;
  fact: string;
  learnedAt: Date;
  /** The owner's own message the fact was saved from, when the app kept it. Never text he did not type. */
  said?: string;
}

/** M5: a question the agent planned to ask the owner later, on its own. */
export interface Followup {
  id: number;
  dueAt: Date;
  text: string;
  created: Date;
  status: 'pending' | 'sent' | 'dropped';
  /** When it was sent or dropped. */
  sentAt?: Date;
}

interface FollowupRow {
  id: number;
  due_at: string;
  text: string;
  created: string;
  status: Followup['status'];
  sent_at: string | null;
}

/**
 * Sprint 5 (CR-9): something the app keeps checking for him, read only, and texts him about once.
 * `active`: being checked. `alert`: it happened and the line waits to go out. `over`: its days ran
 * out and the closing line waits to go out. A watcher that has told him is deleted.
 */
export interface Watcher {
  id: number;
  kind: 'mail' | 'web';
  /** The search words: one Gmail search, or one or two web searches. */
  look: string[];
  /** The thing he wants to hear about, one plain sentence. */
  tellIf: string;
  everyHours: number;
  until: Date;
  created: Date;
  /** When the last check that worked was made (a mail watcher: or when it was made). What "last checked" shows him. */
  lastChecked?: Date;
  /** The last check that was started, worked or not. The next one is due `everyHours` after it. */
  lastTried?: Date;
  /** What the last check noted. Written from text he did not write: never shown to the brain with tools. */
  note: string;
  /** Checks that failed in a row. */
  fails: number;
  /** He has been told once that the checks fail; nothing more is said until one works. */
  failTold: boolean;
  status: 'active' | 'alert' | 'over';
  /** Made while text he did not write was in view (on his yes, or from a card): its words are not his (law 4). */
  outside: boolean;
  /** The line waiting to go out, as JSON, while status is `alert`. */
  alert?: string;
  /** A mail watcher's place in his mail, as JSON: which mail it has read so far (see src/watchers.ts). */
  mail?: string;
}

interface WatcherRow {
  id: number;
  kind: Watcher['kind'];
  look: string;
  tell_if: string;
  every_hours: number;
  until: string;
  created: string;
  last_checked: string | null;
  last_tried: string | null;
  note: string;
  fails: number;
  fail_told: number;
  status: Watcher['status'];
  outside: number;
  alert: string | null;
  mail: string | null;
}

function toWatcher(r: WatcherRow): Watcher {
  let look: string[] = [];
  try {
    const v: unknown = JSON.parse(r.look);
    if (Array.isArray(v)) look = v.filter((x): x is string => typeof x === 'string');
  } catch {
    // a row that cannot be read has no search words, so its checks find nothing
  }
  return {
    id: Number(r.id),
    kind: r.kind,
    look,
    tellIf: r.tell_if,
    everyHours: Number(r.every_hours),
    until: new Date(r.until),
    created: new Date(r.created),
    ...(r.last_checked ? { lastChecked: new Date(r.last_checked) } : {}),
    ...(r.last_tried ? { lastTried: new Date(r.last_tried) } : {}),
    note: r.note,
    fails: Number(r.fails),
    failTold: r.fail_told === 1,
    status: r.status,
    outside: r.outside === 1,
    ...(r.alert ? { alert: r.alert } : {}),
    ...(r.mail ? { mail: r.mail } : {}),
  };
}

/** What may be changed on a watcher after it is made. `null` clears the value. */
export interface WatcherChange {
  lastChecked?: Date;
  lastTried?: Date | null;
  note?: string;
  fails?: number;
  failTold?: boolean;
  status?: Watcher['status'];
  alert?: string | null;
  mail?: string;
}

export class Store {
  private db: DatabaseSync;
  private aside: AsideDb | undefined;

  /** With `aside`, the bot works on a copy in memory and a thread of its own keeps the file (src/aside-db.ts). */
  constructor(path: string, aside?: AsideOptions) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // Wait for another writer instead of failing at once with "database is locked".
    this.db.exec('PRAGMA busy_timeout = 5000');
    // Deleted rows (a removed Google sign-in, a forgotten fact) are wiped from the file, not just unlinked.
    this.db.exec('PRAGMA secure_delete = ON');
    this.db.exec(SCHEMA);
    this.migrate();
    if (aside && path !== ':memory:') {
      this.db.close();
      this.aside = new AsideDb(path, aside);
      this.db = this.aside as unknown as DatabaseSync; // the part of it used here
    }
  }

  /** Something noted is not on disk yet. */
  get unsaved(): boolean {
    return (this.aside?.unsaved ?? 0) > 0;
  }

  /** The same for a step that must not wait long: `maxMs` counts from when the file began to be held (src/aside-db.ts). */
  savedSoon(maxMs: number): Promise<boolean> {
    return this.aside ? this.aside.savedSoon(maxMs) : Promise.resolve(true);
  }

  /** Resolves true once all that was noted up to now is on disk; false when it is not within `maxMs`. Always true where each note is written at once. */
  saved(maxMs?: number): Promise<boolean> {
    return this.aside ? this.aside.saved(maxMs) : Promise.resolve(true);
  }

  /** A database file from Sprint 1 gets the new columns. Safe to run on every start. */
  private migrate(): void {
    const cols = this.db.prepare('PRAGMA table_info(messages)').all() as unknown as { name: string }[];
    if (!cols.some((c) => c.name === 'tainted')) {
      this.db.exec('ALTER TABLE messages ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0');
    }
    // The owner's own message a fact was saved from (14 Dec 2026). Older facts have none.
    const mem = this.db.prepare('PRAGMA table_info(memory)').all() as unknown as { name: string }[];
    if (!mem.some((c) => c.name === 'said')) this.db.exec('ALTER TABLE memory ADD COLUMN said TEXT');
    // When he had a fact put away ("forget that", 19 Dec 2026). Null: the fact is in use.
    if (!mem.some((c) => c.name === 'away_at')) this.db.exec('ALTER TABLE memory ADD COLUMN away_at TEXT');
    // The fact a chat line belongs to once he had that fact put away: such a line is out of the diary look-up.
    if (!cols.some((c) => c.name === 'away_fact')) this.db.exec('ALTER TABLE messages ADD COLUMN away_fact INTEGER');
    // Rows set aside while an older build ran on this file (src/aside.ts) come back put away, as they were.
    takeBackAside(this.db);
    // Sprint 4: a reminder whose words came from a card made with outside text in view keeps that mark.
    const jobs = this.db.prepare('PRAGMA table_info(jobs)').all() as unknown as { name: string }[];
    if (!jobs.some((c) => c.name === 'outside')) this.db.exec('ALTER TABLE jobs ADD COLUMN outside INTEGER NOT NULL DEFAULT 0');
    // Persistence: a file made by the first build of the work table gets its two later columns.
    const work = this.db.prepare('PRAGMA table_info(work)').all() as unknown as { name: string }[];
    if (!work.some((c) => c.name === 'steps')) this.db.exec('ALTER TABLE work ADD COLUMN steps TEXT');
    if (!work.some((c) => c.name === 'out')) this.db.exec('ALTER TABLE work ADD COLUMN out TEXT');
    // And the notes on open work the fact they were put away with (30 Dec 2026).
    const tasks = this.db.prepare('PRAGMA table_info(tasks)').all() as unknown as { name: string }[];
    if (!tasks.some((c) => c.name === 'away_fact')) this.db.exec('ALTER TABLE tasks ADD COLUMN away_fact INTEGER');
    // Sprint 5, milestone 2 review (WB5, WB6): a mail watcher keeps which mail it has read. A file from the first build has no such column.
    const watchers = this.db.prepare('PRAGMA table_info(watchers)').all() as unknown as { name: string }[];
    if (!watchers.some((c) => c.name === 'mail')) this.db.exec('ALTER TABLE watchers ADD COLUMN mail TEXT');
    this.allowWatchCards();
  }

  /**
   * Sprint 5: a file from before watchers only takes mail, event and reminder cards (a CHECK on `kind`).
   * The table is made again with the new rule and every card is copied over, in one step that either
   * happens whole or not at all. Safe to run on every start: a table that already takes 'watch' is left alone.
   */
  private allowWatchCards(): void {
    const made = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'proposals'").get() as { sql: string } | undefined;
    // Sprint 6: and errand cards. A table from Sprint 5 takes watchers but not errands: it is made again the same way.
    if (!made || made.sql.includes("'errand'")) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('ALTER TABLE proposals RENAME TO proposals_before_watch');
      this.db.exec(PROPOSALS_TABLE);
      this.db.exec(`INSERT INTO proposals (${PROPOSAL_COLUMNS}) SELECT ${PROPOSAL_COLUMNS} FROM proposals_before_watch`);
      this.db.exec('DROP TABLE proposals_before_watch');
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  getOwner(channel: Channel): string | undefined {
    const row = this.db.prepare('SELECT sender_id FROM owner WHERE channel = ?').get(channel) as
      | { sender_id: string }
      | undefined;
    return row?.sender_id;
  }

  setOwner(channel: Channel, senderId: string, at: Date): void {
    this.db
      .prepare('INSERT INTO owner (channel, sender_id, paired_at) VALUES (?, ?, ?)')
      .run(channel, senderId, at.toISOString());
  }

  /** Changes that belong together: all of them are kept, or none. */
  together(change: () => void): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      change();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Unpairs a channel (/disconnect whatsapp). */
  deleteOwner(channel: Channel): void {
    this.db.prepare('DELETE FROM owner WHERE channel = ?').run(channel);
  }

  addMessage(channel: Channel, turn: ChatTurn, at: Date): void {
    this.db
      .prepare('INSERT INTO messages (channel, role, text, at, tainted) VALUES (?, ?, ?, ?, ?)')
      .run(channel, turn.role, noNul(turn.text), at.toISOString(), turn.tainted ? 1 : 0);
    // An answer to a line of his that is put away is put away with it: the answer to "forget that" is written after
    // the line was put away, and may name the matter ("the pune thing never happened"; rerun of 25 Dec 2026).
    if (turn.role === 'assistant') {
      const last = this.db.prepare("SELECT away_fact FROM messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get() as { away_fact: number | null } | undefined;
      if (last?.away_fact != null) this.db.prepare('UPDATE messages SET away_fact = ? WHERE id = (SELECT MAX(id) FROM messages)').run(Number(last.away_fact));
    }
  }

  /** The most recent turns, oldest first. One thread across all channels. `tainted` is set only when true. */
  recentMessages(limit: number): ChatTurn[] {
    const rows = this.db
      .prepare('SELECT role, text, tainted FROM messages WHERE away_fact IS NULL ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as { role: ChatTurn['role']; text: string; tainted: number }[];
    return rows.reverse().map((r) => (r.tainted === 1 ? { role: r.role, text: r.text, tainted: true } : { role: r.role, text: r.text }));
  }

  /** The id of the newest message, or 0. */
  lastMessageId(): number {
    const row = this.db.prepare('SELECT MAX(id) AS id FROM messages').get() as { id: number | null } | undefined;
    return Number(row?.id ?? 0);
  }

  /**
   * The diary look-up (src/recall.ts): the lines he typed himself that hold at least one of the words, newest first.
   * Never a forwarded message or a line written from outside text, never a command, never a line that came with a
   * photo or file (its name is not his words), never a line of a put-away fact. A short word must begin a word.
   */
  ownLines(terms: readonly string[], before?: number, limit = 3000): { id: number; text: string; at: Date }[] {
    if (terms.length === 0) return [];
    const esc = (t: string) => t.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);
    const like = terms.map((t) => (t.length < 4 ? "(' ' || lower(text) || ' ') LIKE ? ESCAPE '\\'" : "lower(text) LIKE ? ESCAPE '\\'")).join(' OR ');
    // A short word must begin a word of his line ("ac" is not found inside "back").
    const args = terms.map((t) => (t.length < 4 ? `% ${esc(t)}%` : `%${esc(t)}%`));
    const rows = this.db
      .prepare(
        `SELECT id, text, at FROM messages WHERE role = 'user' AND tainted = 0 AND away_fact IS NULL AND text NOT LIKE '/%' AND text NOT LIKE '[%' AND id < ? AND (${like}) ORDER BY id DESC LIMIT ?`,
      )
      .all(before ?? Number.MAX_SAFE_INTEGER, ...args, limit) as unknown as { id: number; text: string; at: string }[];
    return rows.map((r) => ({ id: Number(r.id), text: r.text, at: new Date(r.at) }));
  }

  /** His newest line with exactly this text, or undefined. */
  ownLineId(text: string): number | undefined {
    const row = this.db.prepare("SELECT MAX(id) AS id FROM messages WHERE role = 'user' AND trim(text) = ?").get(noNul(text).trim()) as { id: number | null } | undefined;
    return row?.id ? Number(row.id) : undefined;
  }

  /**
   * He had a fact put away: the line of his it was saved from, and the answers up to his next line, leave the diary
   * and the chat the model is shown. `said` is his message with its white space made single (src/memory.ts, saidFor):
   * the line must be that message, or begin with it when `said` was cut ("..."). Returns how many of his lines matched.
   */
  hideLinesOf(factId: number, said: string | undefined, newestOnly = false): number {
    if (!said) return 0;
    const cut = said.endsWith('...');
    const head = cut ? said.slice(0, -3) : said;
    const norm = (t: string) => t.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
    const rows = this.db.prepare("SELECT id, text FROM messages WHERE role = 'user' AND tainted = 0 AND away_fact IS NULL ORDER BY id").all() as unknown as { id: number; text: string }[];
    const hit = rows.filter((r) => {
      const t = norm(r.text);
      return cut ? t.startsWith(head) : t === head;
    });
    // A short answer of his ("yes") is in the chat many times: only the one the fact was saved from.
    const mine = newestOnly ? hit.slice(-1) : hit;
    for (const r of mine) this.hideLine(factId, Number(r.id));
    return mine.length;
  }

  /** True when lines are already out of the diary under this fact. */
  hasHiddenLines(factId: number): boolean {
    return this.db.prepare('SELECT 1 FROM messages WHERE away_fact = ? LIMIT 1').get(factId) !== undefined;
  }

  /** True when a line of his with this text is already out of the diary, under whatever fact (one message, two facts). */
  saidIsHidden(said: string | undefined): boolean {
    if (!said) return false;
    const cut = said.endsWith('...');
    const head = cut ? said.slice(0, -3) : said;
    const norm = (t: string) => t.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
    const rows = this.db.prepare("SELECT text FROM messages WHERE role = 'user' AND away_fact IS NOT NULL").all() as unknown as { text: string }[];
    return rows.some((r) => (cut ? norm(r.text).startsWith(head) : norm(r.text) === head));
  }

  /** One line of his by its id, and the answers up to his next line, marked as belonging to a put-away fact. */
  hideLine(factId: number, id: number): void {
    const next = this.db.prepare("SELECT MIN(id) AS id FROM messages WHERE role = 'user' AND id > ?").get(id) as { id: number | null } | undefined;
    this.db.prepare('UPDATE messages SET away_fact = ? WHERE id >= ? AND id < ? AND away_fact IS NULL').run(factId, id, Number(next?.id ?? Number.MAX_SAFE_INTEGER));
  }

  /** A fact that starts its life put away: what he said and then withdrew, kept only for "bring that back". Returns its id. */
  addAwayFact(fact: string, at: Date, said?: string): number {
    const r = this.db.prepare('INSERT INTO memory (fact, learned_at, said, away_at) VALUES (?, ?, ?, ?)').run(noNul(fact), at.toISOString(), said ? noNul(said) : null, at.toISOString());
    return Number(r.lastInsertRowid);
  }

  /**
   * "Bring that back": its lines are in the diary again. A line that another put-away fact was saved from as well
   * (one message, two facts) stays out, now under that other fact.
   */
  showLinesOf(factId: number): void {
    const me = this.db.prepare('SELECT said FROM memory WHERE id = ?').get(factId) as { said: string | null } | undefined;
    const other = me?.said
      ? (this.db.prepare('SELECT id FROM memory WHERE away_at IS NOT NULL AND id <> ? AND said = ? ORDER BY id LIMIT 1').get(factId, me.said) as { id: number } | undefined)
      : undefined;
    if (other) this.db.prepare('UPDATE messages SET away_fact = ? WHERE away_fact = ?').run(Number(other.id), factId);
    else this.db.prepare('UPDATE messages SET away_fact = NULL WHERE away_fact = ?').run(factId);
  }

  /** The newest rows still in the chat, both sides, for finding answers that repeat a fact he withdrew. */
  visibleRows(limit = 600): { id: number; role: string; text: string }[] {
    const rows = this.db.prepare('SELECT id, role, text FROM messages WHERE away_fact IS NULL ORDER BY id DESC LIMIT ?').all(limit) as unknown as { id: number; role: string; text: string }[];
    return rows.map((r) => ({ id: Number(r.id), role: r.role, text: r.text }));
  }

  /** One row alone, marked as belonging to a put-away fact (an answer that repeated it). */
  hideRow(factId: number, id: number): void {
    this.db.prepare('UPDATE messages SET away_fact = ? WHERE id = ? AND away_fact IS NULL').run(factId, id);
  }

  /** His own lines that come right after one of his lines (a correction often follows what it corrects). */
  ownLinesAfter(id: number, n: number, before?: number): { id: number; text: string; at: Date }[] {
    const rows = this.db
      .prepare("SELECT id, text, at FROM messages WHERE role = 'user' AND tainted = 0 AND away_fact IS NULL AND text NOT LIKE '/%' AND text NOT LIKE '[%' AND id > ? AND id < ? ORDER BY id LIMIT ?")
      .all(id, before ?? Number.MAX_SAFE_INTEGER, n) as unknown as { id: number; text: string; at: string }[];
    return rows.map((r) => ({ id: Number(r.id), text: r.text, at: new Date(r.at) }));
  }

  /** This chat row, when he typed it himself and it is not put away. Never a forward, a command, or a photo's or file's row. */
  ownLine(id: number): string | undefined {
    const row = this.db
      .prepare("SELECT text FROM messages WHERE id = ? AND role = 'user' AND tainted = 0 AND away_fact IS NULL AND text NOT LIKE '/%' AND text NOT LIKE '[%'")
      .get(id) as { text: string } | undefined;
    return row?.text;
  }

  /** All or nothing: what `work` writes reaches the disk whole or not at all; an error undoes it and is passed on. On disk: see `saved`. */
  atOnce<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = work();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Chat rows of both sides that hold one of these pieces of text, put away or not (src/erase.ts). No pieces: every row. */
  rowsWith(pieces: readonly string[]): { id: number; role: string; text: string }[] {
    const like = pieces.length > 0 ? ` WHERE ${pieces.map(() => 'text LIKE ?').join(' OR ')}` : '';
    const rows = this.db.prepare(`SELECT id, role, text FROM messages${like} ORDER BY id`).all(...pieces.map((x) => `%${x}%`)) as unknown as { id: number; role: string; text: string }[];
    return rows.map((r) => ({ id: Number(r.id), role: r.role, text: r.text }));
  }

  /** One chat row, deleted. */
  deleteRow(id: number): void {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
  }

  /** One chat row with other words in place of its own. */
  rewriteRow(id: number, text: string): void {
    this.db.prepare('UPDATE messages SET text = ? WHERE id = ?').run(text, id);
  }

  /** The note stays, his message beside it does not. */
  clearSaid(id: number): void {
    this.db.prepare('UPDATE memory SET said = NULL WHERE id = ?').run(id);
  }

  /** Follow-ups planned between these two times that are about something he had erased are deleted. */
  eraseFollowupsBetween(after: string, until: string, about: (text: string) => boolean): void {
    const rows = this.db.prepare('SELECT id, text FROM followups WHERE created > ? AND created <= ?').all(after, until) as unknown as { id: number; text: string }[];
    for (const r of rows) if (about(r.text)) this.db.prepare('DELETE FROM followups WHERE id = ?').run(r.id);
  }

  /** Follow-ups (planned, sent or dropped) and log lines about something he had erased are deleted. */
  eraseSideTexts(about: (text: string) => boolean, pieces: readonly string[]): void {
    for (const [table, column] of [['followups', 'text'], ['audit', 'detail']] as const)
      for (const r of this.textsOf(table, column, pieces)) if (about(r.text)) this.db.prepare(`DELETE FROM ${table} WHERE rowid = ?`).run(r.rowid);
    // The tables of the restart work (src/work.ts), where this build has them: open-work notes, and the messages in hand.
    const has = (t: string): boolean => this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== undefined;
    if (has('tasks')) for (const column of ['title', 'done', 'next']) for (const r of this.textsOf('tasks', column, pieces)) if (about(r.text)) this.db.prepare('DELETE FROM tasks WHERE rowid = ?').run(r.rowid);
    if (has('work'))
      for (const column of ['message', 'raw', 'steps', 'out'])
        for (const r of this.textsOf('work', column, pieces)) {
          if (!about(r.text)) continue;
          // An answered message keeps its row (it is how the same message is known when it comes twice), without words. One still being answered keeps the message itself.
          this.db.prepare("UPDATE work SET message = '{}', raw = NULL, steps = NULL, out = NULL WHERE rowid = ? AND status <> 'open'").run(r.rowid);
          this.db.prepare("UPDATE work SET steps = NULL, out = NULL WHERE rowid = ? AND status = 'open'").run(r.rowid);
        }
  }

  /**
   * Every text in every table that holds one of these pieces, whatever tables there are: how an erase is checked.
   * Sign-ins are not read: they hold no words of the chat.
   */
  everyText(pieces: readonly string[]): { table: string; column: string; rowid: number; text: string; key?: string; away?: boolean }[] {
    const out: { table: string; column: string; rowid: number; text: string; key?: string; away?: boolean }[] = [];
    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'logins'").all() as unknown as { name: string }[];
    const awayIds = new Set(this.awayFacts().map((f) => f.id));
    for (const { name } of tables) {
      const columns = this.db.prepare(`PRAGMA table_info("${name}")`).all() as unknown as { name: string; type: string }[];
      for (const c of columns) {
        if (!/TEXT|^$/i.test(c.type)) continue;
        for (const r of this.textsOf(name, c.name, pieces)) {
          const key = name === 'kv' ? (this.db.prepare('SELECT key FROM kv WHERE rowid = ?').get(r.rowid) as { key: string }).key : undefined;
          out.push({ table: name, column: c.name, rowid: r.rowid, text: r.text, ...(key !== undefined ? { key } : {}), ...(name === 'memory' && awayIds.has(r.rowid) ? { away: true } : {}) });
        }
      }
    }
    return out;
  }

  private textsOf(table: string, column: string, pieces: readonly string[]): { rowid: number; text: string }[] {
    const like = pieces.length > 0 ? ` AND (${pieces.map(() => `"${column}" LIKE ?`).join(' OR ')})` : '';
    const rows = this.db.prepare(`SELECT rowid AS rowid_, "${column}" AS text FROM "${table}" WHERE typeof("${column}") = 'text'${like}`).all(...pieces.map((x) => `%${x}%`)) as unknown as { rowid_: number; text: string }[];
    return rows.map((r) => ({ rowid: Number(r.rowid_), text: r.text }));
  }

  /**
   * The last answer of Jigri's, also one that left the chat with a forgotten matter; undefined when he has written two lines since.
   * `upTo`: only the chat as it stood when he wrote (a message carried on after a restart: the app's own lines about that come later).
   */
  answerBefore(upTo?: Date): (ChatTurn & { away?: number }) | undefined {
    const rows = this.db.prepare('SELECT role, text, tainted, away_fact FROM messages WHERE at <= ? ORDER BY id DESC LIMIT 2').all(upTo ? upTo.toISOString() : '9999') as unknown as { role: string; text: string; tainted: number; away_fact: number | null }[];
    const r = rows.find((x) => x.role === 'assistant');
    return r ? { role: 'assistant', text: r.text, ...(r.tainted ? { tainted: true } : {}), ...(r.away_fact === null ? {} : { away: Number(r.away_fact) }) } : undefined;
  }

  /** His own lines out under this fact. */
  linesOf(factId: number): { id: number; text: string; at: string }[] {
    const rows = this.db.prepare("SELECT id, text, at FROM messages WHERE away_fact = ? AND role = 'user' ORDER BY id").all(factId) as unknown as { id: number; text: string; at: string }[];
    return rows.map((r) => ({ id: Number(r.id), text: r.text, at: r.at }));
  }

  /** His own typed lines that are in the chat, put away or not, oldest first. */
  ownRows(): { id: number; text: string; at: Date }[] {
    const rows = this.db.prepare("SELECT id, text, at FROM messages WHERE role = 'user' AND tainted = 0 AND text NOT LIKE '/%' AND text NOT LIKE '[%' ORDER BY id").all() as unknown as { id: number; text: string; at: string }[];
    return rows.map((r) => ({ id: Number(r.id), text: r.text, at: new Date(r.at) }));
  }

  /** The first chat row from this time on. */
  rowFrom(at: Date): number | undefined {
    const r = this.db.prepare('SELECT MIN(id) AS id FROM messages WHERE at >= ?').get(at.toISOString()) as { id: number | null } | undefined;
    return r?.id == null ? undefined : Number(r.id);
  }

  /** The agent's rows that went out with a line of his, for the ones that are not about it: `keep` says which stay in the chat. */
  freeRows(factId: number, keep: (row: { text: string; at: Date }, line: Date | undefined) => boolean): void {
    const rows = this.db.prepare('SELECT id, role, text, at FROM messages WHERE away_fact = ? ORDER BY id').all(factId) as unknown as { id: number; role: string; text: string; at: string }[];
    let line: Date | undefined;
    for (const r of rows) {
      if (r.role === 'user') line = new Date(r.at);
      else if (keep({ text: r.text, at: new Date(r.at) }, line)) this.db.prepare('UPDATE messages SET away_fact = NULL WHERE id = ?').run(r.id);
    }
  }

  /** "Erase it for good": its lines are deleted. */
  eraseLinesOf(factId: number): number {
    this.db.prepare('DELETE FROM tasks WHERE away_fact = ?').run(factId);
    return Number(this.db.prepare('DELETE FROM messages WHERE away_fact = ?').run(factId).changes);
  }

  /** The turns since `since`, oldest first, each with its time. At most `limit`, the newest ones. For the morning brief. */
  messagesSince(since: Date, limit: number): (ChatTurn & { at: Date })[] {
    const rows = this.db
      .prepare('SELECT role, text, tainted, at FROM messages WHERE at >= ? AND away_fact IS NULL ORDER BY id DESC LIMIT ?')
      .all(since.toISOString(), limit) as unknown as { role: ChatTurn['role']; text: string; tainted: number; at: string }[];
    return rows.reverse().map((r) => ({ role: r.role, text: r.text, ...(r.tainted === 1 ? { tainted: true } : {}), at: new Date(r.at) }));
  }

  addProposal(p: Proposal): void {
    this.db
      .prepare(
        'INSERT INTO proposals (id, kind, payload, hash, tainted, created, expires, status, channel, chat, turn, card, message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        p.id,
        p.kind,
        noNul(p.payload),
        p.hash,
        p.tainted ? 1 : 0,
        p.created.toISOString(),
        p.expires.toISOString(),
        p.status,
        p.channel,
        p.chat,
        p.turn,
        noNul(p.card),
        p.messageId ?? null,
      );
  }

  getProposal(id: string): Proposal | undefined {
    const row = this.db.prepare('SELECT * FROM proposals WHERE id = ?').get(id) as ProposalRow | undefined;
    return row ? toProposal(row) : undefined;
  }

  proposalsWith(status: ProposalStatus): Proposal[] {
    const rows = this.db.prepare('SELECT * FROM proposals WHERE status = ? ORDER BY created, rowid').all(status) as unknown as ProposalRow[];
    return rows.map(toProposal);
  }

  /**
   * Moves a proposal from one status to another in one guarded update.
   * True only for the one caller that made the move, so two taps cannot both win.
   */
  moveProposal(id: string, from: ProposalStatus, to: ProposalStatus): boolean {
    const r = this.db.prepare('UPDATE proposals SET status = ? WHERE id = ? AND status = ?').run(to, id, from);
    return Number(r.changes) === 1;
  }

  setProposalMessage(id: string, messageId: string): void {
    this.db.prepare('UPDATE proposals SET message_id = ? WHERE id = ?').run(messageId, id);
  }

  /** Never throws: the log is written from error handlers, and a failed log line must not take the agent down. */
  audit(kind: AuditKind, detail: string, at: Date = new Date()): void {
    try {
      this.db.prepare('INSERT INTO audit (at, kind, detail) VALUES (?, ?, ?)').run(at.toISOString(), kind, detail);
    } catch {
      // the store is busy, full or closed; the action itself goes on
    }
  }

  auditRows(): AuditRow[] {
    const rows = this.db.prepare('SELECT at, kind, detail FROM audit ORDER BY id').all() as unknown as AuditRow[];
    return rows.map((r) => ({ at: r.at, kind: r.kind, detail: r.detail }));
  }

  /** How many log lines of one kind since then end with these words. */
  auditCount(kind: string, end: string, since: Date): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM audit WHERE kind = ? AND at >= ? AND substr(detail, -length(?)) = ?').get(kind, since.toISOString(), end, end) as unknown as { n: number };
    return row.n;
  }

  auditTail(limit: number): AuditRow[] {
    const rows = this.db
      .prepare('SELECT at, kind, detail FROM audit ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as AuditRow[];
    return rows.reverse().map((r) => ({ at: r.at, kind: r.kind, detail: r.detail }));
  }

  /** Returns the new job's id. Ids are never used twice, so a button can name a job safely. */
  addJob(dueAt: Date, repeat: Repeat, text: string, urgent: boolean, outside = false): number {
    const r = this.db
      .prepare('INSERT INTO jobs (due_at, repeat, text, urgent, outside) VALUES (?, ?, ?, ?, ?)')
      .run(dueAt.toISOString(), repeat, text, urgent ? 1 : 0, outside ? 1 : 0);
    return Number(r.lastInsertRowid);
  }

  getJob(id: number): Job | undefined {
    const r = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as unknown as JobRow | undefined;
    return r ? toJob(r) : undefined;
  }

  /** All pending jobs, soonest first. ISO timestamps in UTC sort correctly as text. */
  pendingJobs(): Job[] {
    const rows = this.db.prepare('SELECT * FROM jobs ORDER BY due_at, id').all() as unknown as JobRow[];
    return rows.map(toJob);
  }

  dueJobs(now: Date): Job[] {
    return this.pendingJobs().filter((j) => j.dueAt.getTime() <= now.getTime());
  }

  setJobDue(id: number, dueAt: Date): void {
    this.db.prepare('UPDATE jobs SET due_at = ? WHERE id = ?').run(dueAt.toISOString(), id);
  }

  /** A moved reminder goes on repeating as the old one did. */
  setRepeat(id: number, repeat: Repeat, dueAt: Date): void {
    this.db.prepare('UPDATE jobs SET repeat = ?, due_at = ? WHERE id = ?').run(repeat, dueAt.toISOString(), id);
  }

  deleteJob(id: number): void {
    this.db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  }

  /** `said` is the owner's own message the fact comes from; left out when there is none to keep. */
  addFact(fact: string, at: Date, said?: string): void {
    this.db.prepare('INSERT INTO memory (fact, learned_at, said) VALUES (?, ?, ?)').run(noNul(fact), at.toISOString(), said ? noNul(said) : null);
  }

  /** Everything remembered and in use, oldest first. The position in this list is the number the owner sees. A fact put away is not in it. */
  facts(): Fact[] {
    return this.factRows('away_at IS NULL', 'id');
  }

  /** The facts he had put away, in the order he did. Never used or mentioned; kept only so he can have one back, or erased. */
  awayFacts(): Fact[] {
    return this.factRows('away_at IS NOT NULL', 'away_at, id');
  }

  private factRows(where: string, order: string): Fact[] {
    const rows = this.db.prepare(`SELECT id, fact, learned_at, said FROM memory WHERE ${where} ORDER BY ${order}`).all() as unknown as {
      id: number;
      fact: string;
      learned_at: string;
      said: string | null;
    }[];
    return rows.map((r) => ({ id: Number(r.id), fact: r.fact, learnedAt: new Date(r.learned_at), ...(r.said ? { said: r.said } : {}) }));
  }

  /** "Forget that": out of use from now on, and still there for "bring that back". */
  putAwayFact(id: number, at: Date): void {
    this.db.prepare('UPDATE memory SET away_at = ? WHERE id = ? AND away_at IS NULL').run(at.toISOString(), id);
  }

  /** "Bring that back": in use again. */
  restoreFact(id: number): void {
    this.db.prepare('UPDATE memory SET away_at = NULL WHERE id = ?').run(id);
    this.db.prepare('UPDATE tasks SET away_fact = NULL WHERE away_fact = ?').run(id);
  }

  /** Gone for good, in use or put away. */
  deleteFact(id: number): void {
    this.db.prepare('DELETE FROM memory WHERE id = ?').run(id);
  }

  /** M5. Returns the new row's id. */
  addFollowup(dueAt: Date, text: string, at: Date): number {
    const r = this.db
      .prepare("INSERT INTO followups (due_at, text, created, status) VALUES (?, ?, ?, 'pending')")
      .run(dueAt.toISOString(), noNul(text), at.toISOString());
    return Number(r.lastInsertRowid);
  }

  /** Follow-ups not yet sent or dropped, soonest first. */
  pendingFollowups(): Followup[] {
    const rows = this.db.prepare("SELECT * FROM followups WHERE status = 'pending' ORDER BY due_at, id").all() as unknown as FollowupRow[];
    return rows.map((r) => ({
      id: Number(r.id),
      dueAt: new Date(r.due_at),
      text: r.text,
      created: new Date(r.created),
      status: r.status,
      ...(r.sent_at ? { sentAt: new Date(r.sent_at) } : {}),
    }));
  }

  /** Only a pending row is moved, so one follow-up is never counted as sent twice. */
  setFollowupStatus(id: number, status: 'sent' | 'dropped', at: Date): void {
    this.db.prepare("UPDATE followups SET status = ?, sent_at = ? WHERE id = ? AND status = 'pending'").run(status, at.toISOString(), id);
  }

  deleteFollowup(id: number): void {
    this.db.prepare('DELETE FROM followups WHERE id = ?').run(id);
  }

  /** M5: follow-ups sent or dropped before `before` are deleted, so their text does not stay in the file for ever. */
  pruneFollowups(before: Date): void {
    this.db.prepare("DELETE FROM followups WHERE status <> 'pending' AND sent_at < ?").run(before.toISOString());
  }

  /** M5, /followups off: every follow-up row goes, the sent and dropped ones too. */
  clearFollowups(): void {
    this.db.prepare('DELETE FROM followups').run();
  }

  /**
   * M5: the highest id a reminder ever got, 0 when there was none. Read from SQLite's own
   * counter, so a reminder that was set and has already fired (its row is gone) still counts.
   */
  lastJobId(): number {
    const row = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'jobs'").get() as { seq: number } | undefined;
    return Number(row?.seq ?? 0);
  }

  /** How many follow-ups went out at or after `from`. */
  followupsSentSince(from: Date): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM followups WHERE status = 'sent' AND sent_at >= ?").get(from.toISOString()) as
      | { n: number }
      | undefined;
    return Number(row?.n ?? 0);
  }

  /** When the owner last wrote, on any channel. Commands are not kept in the chat, so they do not count. */
  lastOwnerMessageAt(): Date | undefined {
    const row = this.db.prepare("SELECT at FROM messages WHERE role = 'user' ORDER BY id DESC LIMIT 1").get() as { at: string } | undefined;
    return row ? new Date(row.at) : undefined;
  }

  /** A message of his has arrived. Returns the row's id. */
  openWork(channel: Channel, messageId: string | undefined, message: string, raw: string | undefined, at: Date): number {
    const r = this.db
      .prepare("INSERT INTO work (channel, message_id, message, raw, taken_at, status) VALUES (?, ?, ?, ?, ?, 'open')")
      .run(channel, messageId ?? null, noNul(message), raw ? noNul(raw) : null, at.toISOString());
    return Number(r.lastInsertRowid);
  }

  /** True when a message with this id was taken before, whatever became of it: the chat app delivered it a second time. */
  workSeen(channel: Channel, messageId: string): boolean {
    return this.db.prepare('SELECT 1 FROM work WHERE channel = ? AND message_id = ? LIMIT 1').get(channel, messageId) !== undefined;
  }

  /** The rows still open, in the order his messages arrived. */
  openWorkRows(): WorkRow[] {
    const rows = this.db.prepare("SELECT * FROM work WHERE status = 'open' ORDER BY id").all() as unknown as WorkDbRow[];
    return rows.map(toWork);
  }

  /** The open row of a message, by the chat app's id of it. */
  openWorkOf(channel: Channel, messageId: string): WorkRow | undefined {
    const r = this.db.prepare("SELECT * FROM work WHERE channel = ? AND message_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(channel, messageId) as unknown as WorkDbRow | undefined;
    return r ? toWork(r) : undefined;
  }

  getWork(id: number): WorkRow | undefined {
    const r = this.db.prepare('SELECT * FROM work WHERE id = ?').get(id) as unknown as WorkDbRow | undefined;
    return r ? toWork(r) : undefined;
  }

  /** Its message is no longer in the chat the model reads: a restart puts it there again. */
  workRowOut(id: number): void {
    this.db.prepare("UPDATE work SET row_in = 0 WHERE id = ? AND status = 'open'").run(id);
  }

  /** The message as it now stands (lines read as one, a voice note's transcript), and whether it is in the chat the model reads. */
  setWorkMessage(id: number, message: string, rowIn: boolean, keepRaw: boolean): void {
    this.db.prepare("UPDATE work SET message = ?, row_in = MAX(row_in, ?), raw = CASE WHEN ? = 1 THEN raw ELSE NULL END WHERE id = ? AND status = 'open'").run(noNul(message), rowIn ? 1 : 0, keepRaw ? 1 : 0, id);
  }

  /** Its answer is going out. `out`: the parts and how many have gone, or null when it is not to be sent again in any case. */
  setWorkSaid(id: number, out: string | null): void {
    this.db.prepare("UPDATE work SET said = 1, out = ? WHERE id = ? AND status = 'open'").run(out ? noNul(out) : null, id);
  }

  setWorkSteps(id: number, steps: string): void {
    this.db.prepare("UPDATE work SET steps = ? WHERE id = ? AND status = 'open'").run(noNul(steps), id);
  }

  /** One more carrying-on after a restart. */
  bumpWorkTries(id: number): void {
    this.db.prepare("UPDATE work SET tries = tries + 1 WHERE id = ? AND status = 'open'").run(id);
  }

  /** Only an open row is closed, once. His words are taken out of the row: the chat history is where they are kept. */
  closeWork(id: number, status: Exclude<WorkStatus, 'open'>, at: Date): boolean {
    const r = this.db.prepare("UPDATE work SET status = ?, ended_at = ?, message = '', raw = NULL, steps = NULL, out = NULL WHERE id = ? AND status = 'open'").run(status, at.toISOString(), id);
    return Number(r.changes) === 1;
  }

  /** Closed rows are kept only as long as the chat app could deliver the same message again. */
  pruneWork(before: Date): void {
    this.db.prepare("DELETE FROM work WHERE status <> 'open' AND ended_at < ?").run(before.toISOString());
  }

  addTask(title: string, done: string, next: string, outside: boolean, at: Date): number {
    const r = this.db
      .prepare("INSERT INTO tasks (title, done, next, status, outside, created, updated) VALUES (?, ?, ?, 'open', ?, ?, ?)")
      .run(noNul(title), noNul(done), noNul(next), outside ? 1 : 0, at.toISOString(), at.toISOString());
    return Number(r.lastInsertRowid);
  }

  /** Open work, oldest first. The position in this list is the number the brain is shown. */
  openTasks(): Task[] {
    const rows = this.db.prepare("SELECT * FROM tasks WHERE status = 'open' AND away_fact IS NULL ORDER BY id").all() as unknown as TaskRow[];
    return rows.map(toTask);
  }

  /** A note on work about something he had forgotten is put away with it, and is no longer shown. */
  hideTask(factId: number, id: number): void {
    this.db.prepare('UPDATE tasks SET away_fact = ? WHERE id = ?').run(factId, id);
  }

  /** A mark of outside text, once set, stays. */
  updateTask(id: number, title: string, done: string, next: string, outside: boolean, at: Date): void {
    this.db.prepare("UPDATE tasks SET title = ?, done = ?, next = ?, outside = MAX(outside, ?), updated = ? WHERE id = ? AND status = 'open'").run(noNul(title), noNul(done), noNul(next), outside ? 1 : 0, at.toISOString(), id);
  }

  /** Closed work is deleted: nothing about it stays in the file. */
  closeTask(id: number): void {
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }

  /** Open work nobody touched since `before` is dropped, so the list cannot grow for ever. */
  pruneTasks(before: Date): number {
    return Number(this.db.prepare('DELETE FROM tasks WHERE updated < ?').run(before.toISOString()).changes);
  }

  /** Sprint 5. Returns the new watcher's id. Ids are never used twice. */
  addWatcher(w: Pick<Watcher, 'kind' | 'look' | 'tellIf' | 'everyHours' | 'until' | 'created' | 'outside'> & { lastChecked?: Date }): number {
    const r = this.db
      .prepare("INSERT INTO watchers (kind, look, tell_if, every_hours, until, created, last_checked, status, outside) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)")
      .run(w.kind, noNul(JSON.stringify(w.look)), noNul(w.tellIf), w.everyHours, w.until.toISOString(), w.created.toISOString(), w.lastChecked?.toISOString() ?? null, w.outside ? 1 : 0);
    return Number(r.lastInsertRowid);
  }

  /** Every watcher kept, oldest first. With a status, only those. */
  watchers(status?: Watcher['status']): Watcher[] {
    const rows = (status ? this.db.prepare('SELECT * FROM watchers WHERE status = ? ORDER BY id').all(status) : this.db.prepare('SELECT * FROM watchers ORDER BY id').all()) as unknown as WatcherRow[];
    return rows.map(toWatcher);
  }

  getWatcher(id: number): Watcher | undefined {
    const r = this.db.prepare('SELECT * FROM watchers WHERE id = ?').get(id) as unknown as WatcherRow | undefined;
    return r ? toWatcher(r) : undefined;
  }

  /** Changes the given parts of one watcher. With `from`, only while it still has that status: true when it was changed. */
  changeWatcher(id: number, c: WatcherChange, from?: Watcher['status']): boolean {
    const set: string[] = [];
    const values: (string | number | null)[] = [];
    const put = (column: string, value: string | number | null) => (set.push(`${column} = ?`), values.push(value));
    if (c.lastChecked !== undefined) put('last_checked', c.lastChecked.toISOString());
    if (c.lastTried !== undefined) put('last_tried', c.lastTried === null ? null : c.lastTried.toISOString());
    if (c.note !== undefined) put('note', noNul(c.note));
    if (c.fails !== undefined) put('fails', c.fails);
    if (c.failTold !== undefined) put('fail_told', c.failTold ? 1 : 0);
    if (c.status !== undefined) put('status', c.status);
    if (c.alert !== undefined) put('alert', c.alert === null ? null : noNul(c.alert));
    if (c.mail !== undefined) put('mail', noNul(c.mail));
    if (set.length === 0) return false;
    const r = this.db.prepare(`UPDATE watchers SET ${set.join(', ')} WHERE id = ?${from ? ' AND status = ?' : ''}`).run(...values, id, ...(from ? [from] : []));
    return Number(r.changes) === 1;
  }

  deleteWatcher(id: number): void {
    this.db.prepare('DELETE FROM watchers WHERE id = ?').run(id);
  }

  /**
   * Sprint 6, milestone 3 (S6-V1): the saved logins. The password is kept only as the vault encrypted it
   * (src/vault.ts); nothing here reads it in clear. Saving under a site that has one replaces it.
   */
  putLogin(site: string, user: string, secret: string, created: Date): void {
    this.db
      .prepare('INSERT INTO logins (site, user, secret, created) VALUES (?, ?, ?, ?) ON CONFLICT(site) DO UPDATE SET user = excluded.user, secret = excluded.secret, created = excluded.created')
      .run(site, noNul(user), secret, created.toISOString());
  }

  /** Every saved login, by site name, without its password. */
  logins(): { site: string; user: string; created: Date }[] {
    const rows = this.db.prepare('SELECT site, user, created FROM logins ORDER BY site').all() as unknown as { site: string; user: string; created: string }[];
    return rows.map((r) => ({ site: r.site, user: r.user, created: new Date(r.created) }));
  }

  /** One login with its encrypted password, for the vault only. */
  loginRow(site: string): { site: string; user: string; secret: string } | undefined {
    return this.db.prepare('SELECT site, user, secret FROM logins WHERE site = ?').get(site) as { site: string; user: string; secret: string } | undefined;
  }

  deleteLogin(site: string): boolean {
    return Number(this.db.prepare('DELETE FROM logins WHERE site = ?').run(site).changes) > 0;
  }

  getKv(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setKv(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  deleteKv(key: string): void {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }

  close(): void {
    this.db.close();
  }
}

/** SQLite cuts text at a NUL character, which would silently lose the rest. */
function noNul(text: string): string {
  return text.replaceAll('\u0000', ' ');
}
