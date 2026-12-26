import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openToOldBuild, setAside } from '../aside.js';
import { takeLock } from '../lock.js';

// Run before going back to a build that does not know put-away facts (see src/aside.ts, docs/RELEASE-MEMORY.md):
//   node dist/src/tools/put-aside.js check <agent.sqlite>   how many put-away things an older build would use again
//   node dist/src/tools/put-aside.js aside <agent.sqlite>   backup, then moves them out of its sight
// The file is always named by hand. Prints numbers and file names only, never a fact or a message.

function fail(why: string): never {
  console.error(`NOT DONE: ${why}`);
  process.exit(1);
}

const [what, file] = process.argv.slice(2);
if ((what !== 'check' && what !== 'aside') || !file) fail('use "check <agent.sqlite>" or "aside <agent.sqlite>"');
const path = resolve(file);
if (!existsSync(path)) fail(`there is no file ${path}`);

if (what === 'check') {
  const db = new DatabaseSync(path, { readOnly: true });
  const open = openToOldBuild(db);
  db.close();
  console.log(`An older build would use again: ${open.facts} put-away fact(s), ${open.lines} chat line(s).`);
  if (open.facts + open.lines > 0) process.exitCode = 2;
} else {
  // The lock beside the file is the bot's own: held here, no bot can run on this file or start meanwhile.
  const lock = takeLock(join(dirname(path), 'agent.lock'));
  if (!lock.ok) fail(`the bot is running on this file (process ${lock.pid}). Stop it first.`);
  process.on('exit', lock.release);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout = 5000');
  const backup = join(dirname(path), `before-aside-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
  try {
    db.prepare('VACUUM INTO ?').run(backup);
    const copy = new DatabaseSync(backup, { readOnly: true });
    const same = JSON.stringify(openToOldBuild(copy)) === JSON.stringify(openToOldBuild(db));
    const sound = (copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check === 'ok';
    copy.close();
    if (!same || !sound) fail('the backup does not match the file; nothing was changed.');
    console.log(`Backup: ${backup}`);
    const moved = setAside(db);
    const left = openToOldBuild(db);
    if (left.facts + left.lines > 0) fail(`${left.facts} fact(s) and ${left.lines} line(s) are still open to an older build.`);
    console.log(`DONE: ${moved.facts} put-away fact(s) and ${moved.lines} chat line(s) are set aside. An older build can be started now.`);
  } catch (e) {
    fail(`${(e as Error).message}. The file is as it was.`);
  } finally {
    db.close();
  }
}
