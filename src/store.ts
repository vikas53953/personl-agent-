import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AuditKind, Channel, ChatTurn } from './types.js';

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
CREATE TABLE IF NOT EXISTS trades (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT NOT NULL,
  instrument TEXT NOT NULL,
  side       TEXT NOT NULL CHECK (side IN ('long','short')),
  qty        REAL,
  entry      REAL,
  stop       REAL,
  target     REAL,
  exit       REAL,
  pnl        REAL,
  note       TEXT,
  said       TEXT,
  created    TEXT NOT NULL,
  updated    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dates (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  who     TEXT NOT NULL,
  what    TEXT NOT NULL,
  month   INTEGER NOT NULL,
  day     INTEGER NOT NULL,
  year    INTEGER,
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('mail','event','reminder')),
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
);
`;

export type ProposalKind = 'mail' | 'event' | 'reminder';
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

/** His own world: one trade he told the agent about. Numbers are his, never worked out by the app. */
export interface Trade {
  id: number;
  /** The day the trade was taken, local, YYYY-MM-DD. */
  day: string;
  instrument: string;
  side: 'long' | 'short';
  qty?: number;
  entry?: number;
  stop?: number;
  target?: number;
  exit?: number;
  /** Profit or loss as he said it, in his own currency. */
  pnl?: number;
  note?: string;
  /** His own message the trade was told in, when the app kept it. */
  said?: string;
  created: Date;
  updated: Date;
}

export type TradeFields = Omit<Trade, 'id' | 'created' | 'updated'>;

/** His own world: a day that comes round every year (a birthday, an anniversary). */
export interface YearlyDate {
  id: number;
  who: string;
  what: string;
  month: number;
  day: number;
  /** The year it first happened, when he said it (a birth year, a wedding year). */
  year?: number;
  created: Date;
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

export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // Wait for another writer instead of failing at once with "database is locked".
    this.db.exec('PRAGMA busy_timeout = 5000');
    // Deleted rows (a removed Google sign-in, a forgotten fact) are wiped from the file, not just unlinked.
    this.db.exec('PRAGMA secure_delete = ON');
    this.db.exec(SCHEMA);
    this.migrate();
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
    // Sprint 4: a reminder whose words came from a card made with outside text in view keeps that mark.
    const jobs = this.db.prepare('PRAGMA table_info(jobs)').all() as unknown as { name: string }[];
    if (!jobs.some((c) => c.name === 'outside')) this.db.exec('ALTER TABLE jobs ADD COLUMN outside INTEGER NOT NULL DEFAULT 0');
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

  /** Unpairs a channel (/disconnect whatsapp). */
  deleteOwner(channel: Channel): void {
    this.db.prepare('DELETE FROM owner WHERE channel = ?').run(channel);
  }

  addMessage(channel: Channel, turn: ChatTurn, at: Date): void {
    this.db
      .prepare('INSERT INTO messages (channel, role, text, at, tainted) VALUES (?, ?, ?, ?, ?)')
      .run(channel, turn.role, noNul(turn.text), at.toISOString(), turn.tainted ? 1 : 0);
  }

  /** The most recent turns, oldest first. One thread across all channels. `tainted` is set only when true. */
  recentMessages(limit: number): ChatTurn[] {
    const rows = this.db
      .prepare('SELECT role, text, tainted FROM messages ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as { role: ChatTurn['role']; text: string; tainted: number }[];
    return rows.reverse().map((r) => (r.tainted === 1 ? { role: r.role, text: r.text, tainted: true } : { role: r.role, text: r.text }));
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

  deleteJob(id: number): void {
    this.db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  }

  addTrade(t: TradeFields, at: Date): number {
    const r = this.db
      .prepare('INSERT INTO trades (day, instrument, side, qty, entry, stop, target, exit, pnl, note, said, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(t.day, noNul(t.instrument), t.side, t.qty ?? null, t.entry ?? null, t.stop ?? null, t.target ?? null, t.exit ?? null, t.pnl ?? null, t.note ? noNul(t.note) : null, t.said ? noNul(t.said) : null, at.toISOString(), at.toISOString());
    return Number(r.lastInsertRowid);
  }

  /** Every trade, oldest day first. */
  trades(): Trade[] {
    const rows = this.db.prepare('SELECT * FROM trades ORDER BY day, id').all() as unknown as Record<string, unknown>[];
    const num = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));
    return rows.map((r) => {
      const t: Trade = { id: Number(r.id), day: String(r.day), instrument: String(r.instrument), side: r.side === 'short' ? 'short' : 'long', created: new Date(String(r.created)), updated: new Date(String(r.updated)) };
      for (const k of ['qty', 'entry', 'stop', 'target', 'exit', 'pnl'] as const) {
        const v = num(r[k]);
        if (v !== undefined) t[k] = v;
      }
      if (r.note) t.note = String(r.note);
      if (r.said) t.said = String(r.said);
      return t;
    });
  }

  /** Changes the named fields of one trade. `null` empties a field. False when there is no such trade. */
  updateTrade(id: number, change: Partial<Record<keyof TradeFields, string | number | null>>, at: Date): boolean {
    const cols = ['day', 'instrument', 'side', 'qty', 'entry', 'stop', 'target', 'exit', 'pnl', 'note'] as const;
    const set = cols.filter((c) => change[c] !== undefined);
    if (set.length === 0) return this.db.prepare('SELECT 1 FROM trades WHERE id = ?').get(id) !== undefined;
    const values = set.map((c) => (typeof change[c] === 'string' ? noNul(change[c] as string) : (change[c] as number | null)));
    const r = this.db.prepare(`UPDATE trades SET ${set.map((c) => `${c} = ?`).join(', ')}, updated = ? WHERE id = ?`).run(...values, at.toISOString(), id);
    return Number(r.changes) > 0;
  }

  deleteTrade(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM trades WHERE id = ?').run(id).changes) > 0;
  }

  addDate(d: Omit<YearlyDate, 'id' | 'created'>, at: Date): number {
    const r = this.db.prepare('INSERT INTO dates (who, what, month, day, year, created) VALUES (?, ?, ?, ?, ?, ?)').run(noNul(d.who), noNul(d.what), d.month, d.day, d.year ?? null, at.toISOString());
    return Number(r.lastInsertRowid);
  }

  /** Every yearly date, in the order he told them. The position in this list is the number the model is shown. */
  dates(): YearlyDate[] {
    const rows = this.db.prepare('SELECT id, who, what, month, day, year, created FROM dates ORDER BY id').all() as unknown as Record<string, unknown>[];
    return rows.map((r) => ({ id: Number(r.id), who: String(r.who), what: String(r.what), month: Number(r.month), day: Number(r.day), ...(r.year === null ? {} : { year: Number(r.year) }), created: new Date(String(r.created)) }));
  }

  deleteDate(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM dates WHERE id = ?').run(id).changes) > 0;
  }

  /** `said` is the owner's own message the fact comes from; left out when there is none to keep. */
  addFact(fact: string, at: Date, said?: string): void {
    this.db.prepare('INSERT INTO memory (fact, learned_at, said) VALUES (?, ?, ?)').run(noNul(fact), at.toISOString(), said ? noNul(said) : null);
  }

  /** Everything remembered, oldest first. The position in this list is the number the owner sees. */
  facts(): Fact[] {
    const rows = this.db.prepare('SELECT id, fact, learned_at, said FROM memory ORDER BY id').all() as unknown as {
      id: number;
      fact: string;
      learned_at: string;
      said: string | null;
    }[];
    return rows.map((r) => ({ id: Number(r.id), fact: r.fact, learnedAt: new Date(r.learned_at), ...(r.said ? { said: r.said } : {}) }));
  }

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

  getKv(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setKv(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  /** The keys that start with `prefix`. */
  kvKeys(prefix: string): string[] {
    const rows = this.db.prepare('SELECT key FROM kv WHERE substr(key, 1, ?) = ?').all(prefix.length, prefix) as unknown as { key: string }[];
    return rows.map((r) => r.key);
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
