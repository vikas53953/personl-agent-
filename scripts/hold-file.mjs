// Holds a trial bot's database file for a while, as the owner's PC held it on 25 Dec 2026 (JIG-117): nobody can read or write it meanwhile.
//   node scripts/hold-file.mjs <agent.sqlite of a trial bot> <seconds>
// Only a trial bot's: its folder has the file "trial-busy", which the live bot never writes.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [path, seconds] = process.argv.slice(2);
const s = Number(seconds);
if (!path || !(s > 0 && s <= 60) || !existsSync(path) || !existsSync(join(dirname(path), 'trial-busy'))) {
  console.error('Give the database file of a running trial bot and 1 to 60 seconds.');
  process.exit(1);
}
const db = new DatabaseSync(path);
db.exec('PRAGMA busy_timeout = 10000');
db.exec('BEGIN EXCLUSIVE');
console.log(`held from ${new Date().toISOString()}`);
setTimeout(() => {
  db.exec('ROLLBACK');
  db.close();
  console.log(`let go at ${new Date().toISOString()}`);
}, s * 1000);
