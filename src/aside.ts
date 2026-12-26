import type { DatabaseSync } from 'node:sqlite';

// The way back to a build from before "forget that" put things away (25 Dec 2026).
//
// Such a build does not know the marks `away_at` and `away_fact`: on the same file it would use every put-away fact
// again and show its chat lines to the model. So before that build is started, the put-away rows are moved, whole,
// to two tables of their own that it never reads (src/tools/put-aside.ts). The next start of this build moves them
// back under the same numbers (Store), so "bring that back" and "erase it for good" work as if nothing had happened.

const PARTS = [
  { from: 'memory', to: 'aside_memory', away: 'away_at' },
  { from: 'messages', to: 'aside_messages', away: 'away_fact' },
] as const;

export interface AsideCount {
  facts: number;
  lines: number;
}

const hasTable = (db: DatabaseSync, name: string): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;

const columns = (db: DatabaseSync, table: string): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).map((c) => c.name);

function inOneStep(db: DatabaseSync, work: () => void): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** How many put-away facts and chat lines an older build would use again from this file as it is now. */
export function openToOldBuild(db: DatabaseSync): AsideCount {
  const [facts, lines] = PARTS.map((p) =>
    hasTable(db, p.from) && columns(db, p.from).includes(p.away) ? Number((db.prepare(`SELECT count(*) AS n FROM ${p.from} WHERE ${p.away} IS NOT NULL`).get() as { n: number }).n) : 0,
  );
  return { facts: facts!, lines: lines! };
}

/** Moves every put-away fact and line out of what an older build reads. All or nothing; safe to run twice. */
export function setAside(db: DatabaseSync): AsideCount {
  const open = openToOldBuild(db);
  if (open.facts + open.lines === 0) return open;
  db.exec('PRAGMA secure_delete = ON');
  inOneStep(db, () => {
    for (const p of PARTS) {
      if (!columns(db, p.from).includes(p.away)) continue;
      const cols = columns(db, p.from).join(', ');
      db.exec(`CREATE TABLE IF NOT EXISTS ${p.to} AS SELECT * FROM ${p.from} WHERE 0`);
      db.exec(`INSERT INTO ${p.to} (${cols}) SELECT ${cols} FROM ${p.from} WHERE ${p.away} IS NOT NULL`);
      db.exec(`DELETE FROM ${p.from} WHERE ${p.away} IS NOT NULL`);
    }
  });
  return open;
}

/**
 * Moves them back, each under its own number (both tables never give a number twice), and drops the two tables, so that
 * no copy outlives a later "erase it for good". A row whose number is somehow taken stays aside rather than being lost.
 */
export function takeBackAside(db: DatabaseSync): AsideCount {
  const moved = { facts: 0, lines: 0 };
  if (!PARTS.some((p) => hasTable(db, p.to))) return moved;
  inOneStep(db, () => {
    for (const p of PARTS) {
      if (!hasTable(db, p.to)) continue;
      const cols = columns(db, p.to).join(', ');
      const n = Number(db.prepare(`INSERT INTO ${p.from} (${cols}) SELECT ${cols} FROM ${p.to} WHERE id NOT IN (SELECT id FROM ${p.from})`).run().changes);
      db.exec(`DELETE FROM ${p.to} WHERE EXISTS (SELECT 1 FROM ${p.from} m WHERE m.id = ${p.to}.id AND m.${p.away} IS ${p.to}.${p.away})`);
      if (!db.prepare(`SELECT 1 FROM ${p.to} LIMIT 1`).get()) db.exec(`DROP TABLE ${p.to}`);
      moved[p.from === 'memory' ? 'facts' : 'lines'] = n;
    }
  });
  return moved;
}
