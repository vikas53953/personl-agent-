import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverage, keep, loadSet, resultOf, summary, type Result } from './old-chats.js';
import { readTranscript } from './transcript.js';

// Plays his old chats with the shared player, judges them, and says which ones broke (docs/golden/OLD-CHATS.md).
// All it writes stays in the private folder beside the set. What it prints holds numbers and categories only.

const file = resolve(process.env.GOLDEN_SET?.trim() || '');
const args = process.argv.slice(2);
const has = (f: string): boolean => args.includes(f);
if (!process.env.GOLDEN_SET?.trim() || !existsSync(file) || !['--small', '--full', '--cover', '--score'].some(has)) {
  console.error('usage: GOLDEN_SET=<private folder>/set.json node dist/tests/golden/old-chats-run.js --small | --full | --cover | --score <run folder> [--keep]');
  process.exit(2);
}
const home = dirname(file);
const set = loadSet(file);
if (has('--cover')) {
  console.log(coverage(set));
  process.exit(0);
}
const keptFile = join(home, 'kept.json');
const before: Result[] = existsSync(keptFile) ? (JSON.parse(readFileSync(keptFile, 'utf8')) as Result[]) : [];
const here = (f: string): string => fileURLToPath(new URL(f, import.meta.url));

let run = has('--score') ? resolve(args[args.indexOf('--score') + 1] ?? '') : '';
let chats = set.chats;
if (run) chats = chats.filter((c) => existsSync(join(run, `jigri-${c.n}.log.txt`)) || existsSync(join(run, `jigri-${c.n}.json`)));
else {
  if (has('--small')) chats = chats.filter((c) => c.small);
  const lock = join(dirname(home), 'pc-run.lock');
  try {
    writeFileSync(lock, `Build test set from real chats, pid ${process.pid}, ${new Date().toISOString()}`, { flag: 'wx' });
  } catch {
    console.error('pc-run.lock is there: another run has the PC. Nothing was started.');
    process.exit(3);
  }
  process.on('exit', () => rmSync(lock, { force: true }));
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, () => process.exit(130));
  const out = join(home, 'runs', new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'));
  run = join(out, 'run1');
  mkdirSync(out, { recursive: true });
  // Started in the private folder, which holds no .env: the live bot's settings and token are never read.
  const env = { ...process.env, GOLDEN_SET: file, AGENT_BRAIN: 'plan', AGENT_MODEL: 'claude-opus-5-5', AGENT_GRADER_MODEL: 'claude-opus-5-5' };
  const step = (what: string, script: string, a: string[]): void => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', here(script), ...a], { cwd: home, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    writeFileSync(join(out, `${what}.log`), `${r.stdout ?? ''}\n${r.stderr ?? ''}`);
    const cleaned = /cleanup done, .*/.exec(r.stdout ?? '')?.[0];
    console.log(`${what}: ended with ${r.status}${cleaned ? `; ${cleaned}` : ''}`);
  };
  step('play', './play.js', [out, '--chats', chats.map((c) => c.n).join(',')]);
  if (chats.some((c) => existsSync(join(run, `jigri-${c.n}.json`)))) step('judge', './run.js', [run]);
}

const read = (f: string): string => (existsSync(join(run, f)) ? readFileSync(join(run, f), 'utf8') : '');
const verdicts = new Map<number, { met: boolean }[]>(read('verdicts.json') ? (JSON.parse(read('verdicts.json')) as { bars: [number, { met: boolean }[]][] }).bars : []);
const now = chats.map((c) => {
  const t = read(`jigri-${c.n}.json`);
  return resultOf(c.n, t ? readTranscript(t, `old chat ${c.n}`) : undefined, read(`jigri-${c.n}.log.txt`), verdicts.get(c.n));
});
const text = summary(set, now, before);
if (run && existsSync(run)) writeFileSync(join(run, 'old-chats.txt'), text);
if (has('--keep')) writeFileSync(keptFile, JSON.stringify(keep(now, before), null, 1));
console.log(text);
process.exitCode = text.includes('[BROKEN]') ? 1 : 0;
