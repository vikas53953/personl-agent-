// How long does one small database write take on this PC, and does the way SQLite keeps its safety copy matter?
// Why (25 Dec 2026, card JIG-117): one insert of a chat line held a test bot for 1931 ms. Made-up rows in a throwaway folder
// beside the bot's data; the bot's own database is not opened. Prints numbers only.
//
//   node --disable-warning=ExperimentalWarning scripts/db-write-probe.mjs [folder] [writes per way, default 300]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = mkdtempSync(join(process.argv[2] ?? tmpdir(), 'db-probe-'));
const n = Number(process.argv[3] ?? 300);
const ways = ['DELETE', 'TRUNCATE', 'WAL'];
try {
  const dbs = ways.map((w) => {
    const db = new DatabaseSync(join(dir, `${w}.sqlite`));
    db.exec(`PRAGMA journal_mode = ${w}; PRAGMA secure_delete = ON; CREATE TABLE m (id INTEGER PRIMARY KEY, t TEXT)`);
    return { w, db, put: db.prepare('INSERT INTO m (t) VALUES (?)'), ms: [] };
  });
  // In turns, so that a busy moment of the PC falls on all of them alike.
  for (let i = 0; i < n; i++) {
    for (const d of dbs) {
      const at = performance.now();
      d.put.run('made-up line '.repeat(20));
      d.ms.push(performance.now() - at);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  for (const { w, db, ms } of dbs) {
    ms.sort((a, b) => a - b);
    const at = (q) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))].toFixed(1);
    console.log(`${w}${w === 'DELETE' ? ' (the bot today)' : ''}: ${n} writes, middle ${at(0.5)} ms, slowest 1 in 20 from ${at(0.95)} ms, longest ${at(1)} ms, over 200 ms: ${ms.filter((x) => x > 200).length}`);
    db.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
