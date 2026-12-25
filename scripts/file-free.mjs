// Says whether the agent's database file can be written now, before the agent is stopped hard (agent.ps1 stop ends it at once:
// what is not on disk in that moment is lost). Takes the write lock twice, 2 s apart, and gives it back. Changes nothing.
//   node scripts/file-free.mjs <agent.sqlite>      "free" and exit 0, or "held" and exit 1: wait and ask again
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const path = process.argv[2];
if (!path || !existsSync(path)) {
  console.error('Give the database file.');
  process.exit(2);
}
let slowest = 0;
try {
  for (let i = 0; i < 2; i++) {
    if (i) await new Promise((r) => setTimeout(r, 2000));
    const began = performance.now();
    const db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout = 1000');
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
    db.close();
    slowest = Math.max(slowest, performance.now() - began);
  }
} catch {
  slowest = Infinity;
}
console.log(slowest < 1000 ? `free (${Math.round(slowest)} ms)` : 'held');
process.exit(slowest < 1000 ? 0 : 1);
