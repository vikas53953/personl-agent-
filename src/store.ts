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
    // When he had a fact put away ("forget that", 19 Dec 2026). Null: the fact is in use.
    if (!mem.some((c) => c.name === 'away_at')) this.db.exec('ALTER TABLE memory ADD COLUMN away_at TEXT');
    // The fact a chat line belongs to once he had that fact put away: such a line is out of the diary look-up.
    if (!cols.some((c) => c.name === 'away_fact')) this.db.exec('ALTER TABLE messages ADD COLUMN away_fact INTEGER');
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

  /** "Erase it for good": its lines are deleted. */
  eraseLinesOf(factId: number): number {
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
