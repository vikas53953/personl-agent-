// Read-only. Lists every time the bot itself stood still ("held:" in its log), with what its log says around it.
//   node held-report.mjs <folder with test output> [...]      reads every *.log.txt below it
//   node held-report.mjs --live <agent.sqlite>                only the "held:" lines and their times, nothing else
// Prints times, durations and the app's own fixed lines about processes, pictures and folders. Never a message or a reply.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const AROUND_MS = 100_000;
/** Lines that say what the bot was doing with the PC. Numbers and fixed words only. */
const OURS = /^(player held: |temp: |picture: |process: |hands process: |app process: |restart: )/;
const [first, ...rest] = process.argv.slice(2);

if (first === '--live') {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(rest[0], { readOnly: true });
  const rows = db.prepare("SELECT at, detail FROM audit WHERE kind = 'job' AND detail LIKE 'held: %' ORDER BY id").all();
  for (const r of rows) console.log(`${r.at} ${r.detail}`);
  console.log(`${rows.length} held line(s)`);
  db.close();
} else {
  let held = 0;
  for (const dir of [first, ...rest].filter(Boolean)) {
    for (const f of readdirSync(dir, { recursive: true }).map(String).filter((n) => n.endsWith('.log.txt')).sort()) {
      const rows = readFileSync(join(dir, f), 'utf8')
        .split('\n')
        .map((l) => /^(\d{4}-\d\d-\d\dT\S+) (\w+) (.*)$/.exec(l))
        .filter(Boolean)
        .map((m) => (m[2] === 'player' ? { at: Date.parse(m[1]), kind: 'job', detail: `player ${m[3]}` } : { at: Date.parse(m[1]), kind: m[2], detail: m[3] }));
      const holds = rows.filter((r) => r.kind === 'job' && r.detail.startsWith('held: '));
      if (holds.length === 0) continue;
      console.log(`\n${f} (log begins ${new Date(rows[0].at).toISOString()})`);
      for (const h of holds) {
        held++;
        const ms = Number(/for (\d+) ms/.exec(h.detail)?.[1] ?? 0);
        console.log(`  ${h.detail}\n  HELD ${ms} ms, from ${((h.at - ms - rows[0].at) / 1000).toFixed(1)} s to ${((h.at - rows[0].at) / 1000).toFixed(1)} s after the log begins`);
        for (const r of rows) {
          if (r.kind !== 'job' || !OURS.test(r.detail) || Math.abs(r.at - h.at) > Math.max(AROUND_MS, ms + 10_000)) continue;
          console.log(`    ${((r.at - h.at) / 1000).toFixed(1)} s  ${r.detail}`);
        }
      }
    }
  }
  console.log(`\n${held} hold(s)`);
}
