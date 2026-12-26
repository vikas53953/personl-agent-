import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

/**
 * The bot's records, worked with in memory and kept on disk by a thread of their own.
 *
 * Why (JIG-117, 25 Dec 2026): on the owner's PC a single step on the database file, once a plain read, was held for 43 s and
 * the whole bot stood still with it: no "typing", no answer, no reminder. What holds the file is outside the bot, so no way of
 * writing can rule it out. Here the bot never touches the file while it runs: it reads and writes a copy in memory, and every
 * change is passed on, in order, to a thread that puts it on disk. A file that is held holds only that thread.
 *
 * What stays as it was:
 * - The file. Same name, same tables, same journal; any earlier build opens it, and switching this off needs nothing undone.
 * - All or nothing. Changes made in one go, or inside BEGIN and COMMIT, reach the disk in one transaction, in the order made. So
 *   whatever stops the bot, the file is the state of some moment, never a mix.
 * What is new: for a moment (some 30 ms, or as long as the file is held) a change is in memory only, and is lost if the PC or
 * the bot stops then. So these wait for the disk, each on its own while the rest of the bot goes on:
 * - Telegram is told to forget a message of his: always, however long it takes. A bot that stops gets it again.
 * - An approved action (mail, event, app step, a press on a page): not done unless his tap is on disk within a minute.
 * - "Set", "saved", "forgotten": said once it is on disk; after 20 s it is said with a word that it is not saved yet.
 * - A reminder going out: marked first, for 10 s at most. If the bot stops before the mark is off again, it says he may have it already.
 * - Any other line: 1.5 s at most.
 * Held for two minutes, he is told, and told again when it is over. Nothing is thrown away meanwhile: a change is some hundred
 * bytes in memory, and all that waited goes to the disk in one transaction.
 */
type Op = { /** On the logins, which the login tool may change in the same moment: a difference there is looked at again, not a reason to stop. */ loose?: boolean; sql: string; args: SQLInputValue[]; changes?: number | bigint; id?: number | bigint };
type Down = { t: 'batch'; ops: Op[] } | { t: 'look' } | { t: 'close' };
type LoginRow = Record<string, SQLInputValue>;
type Up = { t: 'saved'; ms: number; step: string } | { t: 'trouble'; why: string } | { t: 'broken'; why: string } | { t: 'logins'; rows: LoginRow[] };

/** A plain insert always makes a row, so its number can be compared. After "ON CONFLICT ... DO UPDATE" the number is that of an older insert, and means nothing. */
const NEW_ROW = /^\s*insert\b(?![\s\S]*\bon\s+conflict\b)/i;
const WRITES = /^\s*(insert|update|delete|replace)\b/i;
/** How long one try waits for another program's lock on the file, and the pause before the next try. */
const BUSY_MS = 5000;
const RETRY_MS = 500;
/** How often the thread looks whether another program (npm run agent:login) changed the file. */
const LOOK_MS = 5000;
/** The file held for this long: a person is told that what is new is in memory only. */
const STUCK_MS = 120_000;
/** A save that took at least this long is said in the log. */
const SLOW_MS = 2000;

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The whole file, as it is now, in memory: tables with their row numbers, counters and indexes. */
export function loadCopy(path: string): DatabaseSync {
  const mem = new DatabaseSync(':memory:');
  mem.prepare('ATTACH DATABASE ? AS f').run(path);
  mem.exec('BEGIN');
  const made = mem.prepare("SELECT type, name, sql FROM f.sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC, rowid").all() as { type: string; name: string; sql: string }[];
  for (const t of made.filter((x) => x.type === 'table')) {
    mem.exec(t.sql);
    const cols = mem.prepare(`PRAGMA f.table_info(${quoted(t.name)})`).all() as { name: string; type: string; pk: number }[];
    const list = cols.map((c) => quoted(c.name)).join(', ');
    // A table whose key is a number has that as its row number already; the others are read in the order of theirs, so it is kept too.
    const keyed = cols.filter((c) => c.pk > 0).length === 1 && cols.some((c) => c.pk === 1 && c.type.toUpperCase() === 'INTEGER');
    const all = keyed ? list : `rowid, ${list}`;
    mem.exec(`INSERT INTO main.${quoted(t.name)} (${all}) SELECT ${all} FROM f.${quoted(t.name)}`);
  }
  // The number the next message, job or note gets: also when the newest one was deleted.
  if (mem.prepare("SELECT 1 FROM f.sqlite_master WHERE name = 'sqlite_sequence'").get()) mem.exec('DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM f.sqlite_sequence');
  for (const x of made.filter((x) => x.type !== 'table')) mem.exec(x.sql);
  mem.exec('COMMIT');
  mem.exec('DETACH DATABASE f');
  return mem;
}

export interface AsideOptions {
  /** One line for the log: a slow save, or a file that cannot be written now. */
  note?: (line: string) => void;
  /** Nothing has reached the disk for STUCK_MS: he is told. `since` is when it began. */
  stuck?: (since: Date) => void;
  /** And that it is all there again. */
  back?: () => void;
  /** For tests: another STUCK_MS. */
  stuckMs?: number;
  /** The file and the copy no longer agree, or the thread is gone: nothing more can be kept. The program must end; a new start reads the file. */
  broken?: (why: string) => void;
}

/** The part of DatabaseSync the store uses. */
export class AsideDb {
  private mem: DatabaseSync;
  private worker: Worker;
  /** Made in memory, not yet given to the thread. */
  private waiting: Op[] = [];
  /** Where BEGIN stood in `waiting`; undefined outside a transaction. */
  private begun: number | undefined;
  private queued = false;
  /** With the thread now. */
  private flying = false;
  /** When the batch now with the thread was given to it. */
  private since = 0;
  private watch: NodeJS.Timeout | undefined;
  private told = false;
  private made = 0;
  private flyingTo = 0;
  private kept = 0;
  private waiters: { upTo: number; done: (ok: boolean) => void }[] = [];
  private again = false;
  private closed = false;
  private dead = false;

  constructor(
    path: string,
    private opts: AsideOptions = {},
  ) {
    this.mem = loadCopy(path);
    this.worker = new Worker(new URL(import.meta.url), { workerData: { asideDb: path } });
    this.worker.on('message', (m: Up) => this.heard(m));
    this.worker.on('error', (e) => this.fail(`the saving thread ended (${e instanceof Error ? e.name : 'error'})`));
    this.worker.on('exit', () => {
      if (!this.closed) this.fail('the saving thread ended');
      this.settle();
    });
    this.worker.unref();
    const stuckMs = this.opts.stuckMs ?? STUCK_MS;
    this.watch = setInterval(() => {
      if (this.told || !this.flying || this.heldMs < stuckMs) return;
      this.told = true;
      this.opts.stuck?.(new Date(Date.now() - this.heldMs));
    }, Math.min(5000, stuckMs / 4)).unref();
  }

  /** How long the file has held up the changes now on their way. */
  private get heldMs(): number {
    return this.flying ? performance.now() - this.since : 0;
  }

  exec(sql: string): void {
    const word = /^\s*(\w+)/.exec(sql)?.[1]?.toUpperCase();
    this.mem.exec(sql);
    if (word === 'BEGIN') this.begun = this.waiting.length;
    else if (word === 'COMMIT') {
      this.begun = undefined;
      if (this.waiting.length > 0) this.pass();
    } else if (word === 'ROLLBACK') {
      this.made -= this.waiting.length - (this.begun ?? this.waiting.length);
      this.waiting.length = this.begun ?? this.waiting.length;
      this.begun = undefined;
    } else if (word !== 'PRAGMA') this.add({ sql, args: [] });
  }

  prepare(sql: string): { run(...a: SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint }; get(...a: SQLInputValue[]): unknown; all(...a: SQLInputValue[]): unknown[] } {
    const st = this.mem.prepare(sql);
    const writes = WRITES.test(sql);
    // A change that hands rows back would not be passed on: said at once, not found out after a restart.
    const read = <T>(f: () => T): T => {
      if (writes) throw new Error('a change must be made with run()');
      return f();
    };
    return {
      run: (...args) => {
        const r = st.run(...args);
        if (!writes) return r;
        if (Number(r.changes) > 0) this.add({ sql, args, ...(/\blogins\b/i.test(sql) ? { loose: true } : {}), changes: r.changes, ...(NEW_ROW.test(sql) ? { id: r.lastInsertRowid } : {}) });
        return r;
      },
      get: (...args) => read(() => st.get(...args)),
      all: (...args) => read(() => st.all(...args)),
    };
  }

  private add(op: Op): void {
    if (this.dead) throw new Error('the records can no longer be kept');
    this.waiting.push(op);
    this.made++;
    if (this.begun === undefined) this.pass();
  }

  /** At the end of this step of the bot's work, so all it changed in one go is one transaction. One batch is out at a time. */
  private pass(): void {
    if (this.queued || this.flying) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.flying || this.begun !== undefined || this.waiting.length === 0 || this.dead) return;
      const ops = this.waiting;
      this.waiting = [];
      this.flying = true;
      this.since = performance.now();
      this.flyingTo = this.made;
      this.worker.ref(); // the program does not end before it is on disk
      this.worker.postMessage({ t: 'batch', ops } satisfies Down);
    });
  }

  private heard(m: Up): void {
    if (m.t === 'trouble') return this.opts.note?.(`database: the file cannot be written now (${m.why}); the bot goes on and the changes are kept in memory until it can`);
    if (m.t === 'broken') return this.fail(m.why);
    if (m.t === 'logins') return this.takeLogins(m.rows);
    this.kept = this.flyingTo;
    this.flying = false;
    this.worker.unref();
    for (const w of this.waiters.filter((x) => x.upTo <= this.kept)) w.done(true);
    this.waiters = this.waiters.filter((x) => x.upTo > this.kept);
    if (this.told) {
      this.told = false;
      this.opts.back?.();
    }
    if (this.waiting.length > 0) this.pass();
    else if (this.again) {
      this.again = false;
      this.worker.postMessage({ t: 'look' } satisfies Down);
    }
    if (m.ms >= SLOW_MS) this.opts.note?.(`database: a save took ${Math.round(m.ms)} ms (${m.step}); the bot went on meanwhile`);
  }

  /** The login tool changed the saved logins in the file while the bot runs. */
  private takeLogins(rows: LoginRow[]): void {
    if (this.closed) return;
    // Read before something of ours was put on disk, so older than it: read again after that.
    this.again = this.made !== this.kept;
    if (this.again) return;
    this.mem.exec('BEGIN');
    this.mem.exec('DELETE FROM logins');
    for (const r of rows) {
      const cols = Object.keys(r);
      this.mem.prepare(`INSERT INTO logins (${cols.map(quoted).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => r[c]!));
    }
    this.mem.exec('COMMIT');
  }

  private fail(why: string): void {
    if (this.dead || this.closed) return;
    this.dead = true;
    this.settle();
    this.opts.broken?.(why);
  }

  private settle(): void {
    for (const w of this.waiters) w.done(w.upTo <= this.kept);
    this.waiters = [];
  }

  /** How many changes are not on disk yet. */
  get unsaved(): number {
    return this.made - this.kept;
  }

  /**
   * The same, for a step that must not wait long: `maxMs` counts from when the file began to be held, not from now. So in one
   * long hold each such step waits less and less and then not at all, instead of `maxMs` every time.
   */
  savedSoon(maxMs: number): Promise<boolean> {
    return this.made === this.kept ? Promise.resolve(true) : this.heldMs >= maxMs ? Promise.resolve(false) : this.saved(maxMs - this.heldMs);
  }

  /** Resolves true once every change made up to now is on disk, false when that has not happened within `maxMs`. */
  saved(maxMs?: number): Promise<boolean> {
    if (this.made === this.kept) return Promise.resolve(true);
    if (this.dead) return Promise.resolve(false);
    return new Promise((resolve) => {
      const w = { upTo: this.made, done: resolve as (ok: boolean) => void };
      if (maxMs !== undefined) {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== w);
          resolve(false);
        }, maxMs);
        w.done = (ok) => {
          clearTimeout(timer);
          resolve(ok);
        };
      }
      this.waiters.push(w);
    });
  }

  /** Nothing more is taken. What the thread was given is still put on disk; wait for saved() before, so that it is all of it. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.watch);
    this.mem.close();
    this.worker.postMessage({ t: 'close' } satisfies Down);
  }
}

/** Two stops this close together are a loop: the keep-running check starts the bot again every five minutes. */
const LOOP_MS = 15 * 60_000;

/** The times the bot stopped itself because the file and the copy differed. In a small file of its own: the database is what cannot be written then. */
export class ApartStops {
  constructor(
    private path: string,
    private now: () => number = Date.now,
  ) {}

  private recent(): number[] {
    try {
      const v: unknown = JSON.parse(readFileSync(this.path, 'utf8'));
      return (Array.isArray(v) ? v : []).filter((t): t is number => typeof t === 'number' && t <= this.now() && this.now() - t < LOOP_MS);
    } catch {
      return [];
    }
  }

  note(): void {
    try {
      writeFileSync(this.path, JSON.stringify([...this.recent(), this.now()].slice(-5)));
    } catch {
      // it stops all the same
    }
  }

  tooOften(): boolean {
    return this.recent().length >= 2;
  }
}

/** The thread: the only one that touches the file. */
function serve(path: string): void {
  const port = parentPort!;
  const say = (m: Up): void => port.postMessage(m);
  const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let db: DatabaseSync | undefined;
  let version: unknown;
  let look = false;
  const file = (): DatabaseSync => {
    if (db) return db;
    const d = new DatabaseSync(path);
    d.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    // As the store itself sets it: what is deleted is wiped from the file.
    d.exec('PRAGMA secure_delete = ON');
    version = undefined; // another program may have changed it while it was not open: the logins are read at the next look
    return (db = d);
  };
  /** Which step of a save took longest, for the log: the cause is looked for with it. */
  const save = (ops: Op[]): string => {
    const at: Record<string, number> = {};
    const step = <T>(name: string, f: () => T): T => {
      const t = performance.now();
      try {
        return f();
      } finally {
        at[name] = (at[name] ?? 0) + performance.now() - t;
      }
    };
    const d = step('opening the file', file);
    step('the first look at the file', () => d.exec('BEGIN IMMEDIATE'));
    try {
      for (const op of ops) {
        if (op.changes === undefined) step('the changes', () => d.exec(op.sql));
        else {
          const r = step('the changes', () => d.prepare(op.sql).run(...op.args));
          if (op.loose) look = true;
          else if (Number(r.changes) !== Number(op.changes) || (op.id !== undefined && Number(r.lastInsertRowid) !== Number(op.id))) throw new Apart();
        }
      }
      step('the write to disk', () => d.exec('COMMIT'));
    } catch (e) {
      try {
        d.exec('ROLLBACK');
      } catch {
        // SQLite has already undone it
      }
      throw e;
    }
    const [name, ms] = Object.entries(at).sort((a, b) => b[1] - a[1])[0]!;
    return `${name} ${Math.round(ms)} ms, ${ops.length} change${ops.length === 1 ? '' : 's'}`;
  };
  port.on('message', (m: Down) => {
    if (m.t === 'close') {
      try {
        db?.close();
      } catch {
        // going anyway
      }
      return process.exit(0); // ends this thread only
    }
    if (m.t === 'look') {
      look = true;
      return compare();
    }
    const began = performance.now();
    for (let told = false; ; pause(RETRY_MS)) {
      try {
        const step = save(m.ops);
        return say({ t: 'saved', ms: performance.now() - began, step });
      } catch (e) {
        // Rows that differ, or a rule of a table broken that was not broken in memory: trying again cannot help.
        const code = (e as { errcode?: number }).errcode;
        const why = code === undefined ? (e instanceof Error ? e.name : 'error') : `SQLite code ${code}`;
        if (e instanceof Apart) return say({ t: 'broken', why: 'the file and the copy in memory differ' });
        if (code === undefined || [1, 11, 19, 20, 26].includes(code & 0xff)) return say({ t: 'broken', why: `a change could not be put in the file (${why})` });
        // Locked, full, not reachable, an error of the disk: it is tried again until it goes.
        if (!told) say({ t: 'trouble', why });
        told = true;
        try {
          db?.close();
        } catch {
          // opened afresh below
        }
        db = undefined;
      }
    }
  });
  const compare = (): void => {
    try {
      const d = file();
      const v = (d.prepare('PRAGMA data_version').get() as { data_version: unknown }).data_version;
      if (v === version && !look) return;
      say({ t: 'logins', rows: d.prepare('SELECT rowid AS rowid, * FROM logins').all() as LoginRow[] });
      version = v;
      look = false;
    } catch {
      // held or locked: looked at again in five seconds
    }
  };
  setInterval(compare, LOOK_MS);
}

class Apart extends Error {}

if (!isMainThread && parentPort && typeof (workerData as { asideDb?: unknown } | null)?.asideDb === 'string') serve((workerData as { asideDb: string }).asideDb);
