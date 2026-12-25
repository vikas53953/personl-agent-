import { cpus, tmpdir } from 'node:os';
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { tryRemove } from '../../src/temp-sweep.js';
import { Driver, errandArgs, errandEnv } from '../../src/errand/driver.js';
import { startFault } from '../../src/errand/session.js';

/**
 * Starts the errand's browser and nothing else, to see what makes a start fail (25 Dec: "the browser did not start" on the
 * live bot). It opens no site, uses no AI and no Telegram, touches no bot's folder, and prints no path. Each try gets a new
 * profile in a folder of its own, which is removed at the end.
 *
 *   node dist/tests/golden/start-probe.js [--bin edge|chrome] [--path whole|dotted] [--load] [--times 2]
 *
 * --path dotted: the profile is given as the live bot gave it, relative to this process's folder. --load: every core is kept
 * busy while it starts. One line per try: how long the first answer took, or what failed, how the process stood, and whether
 * the browser wrote into the profile it was given. It asks the first command only: whether the whole start works is what
 * src/errand/start-check.ts answers.
 */
const arg = (name: string, or: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? or : (process.argv[i + 1] ?? or);
};
const which = arg('bin', 'edge');
const dotted = arg('path', 'whole') === 'dotted';
const load = process.argv.includes('--load');
const times = Math.min(5, Math.max(1, Number(arg('times', '1')) || 1));
const WAIT_MS = 40_000;

const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter((p): p is string => !!p);
const inside = which === 'chrome' ? ['Google', 'Chrome', 'Application', 'chrome.exe'] : ['Microsoft', 'Edge', 'Application', 'msedge.exe'];
const bin = process.env.PROBE_BROWSER ?? roots.map((r) => join(r, ...inside)).find(existsSync);
const label = `${which}, ${dotted ? 'dotted path (as live)' : 'whole path (the fix)'}, ${load ? 'under load' : 'no added load'}`;

if (!bin) {
  console.log(`${label}: not installed`);
  process.exit(2);
}
const home = mkdtempSync(join(tmpdir(), 'probe-'));
process.chdir(home); // as the live bot: the working folder is the one that holds "data"
const busy = load ? cpus().map(() => new Worker('for(;;);', { eval: true })) : [];
let failed = 0;
for (let n = 1; n <= times; n++) {
  const whole = resolve('data', 'errand-profile', `errand-${n}`);
  mkdirSync(whole, { recursive: true });
  const profile = dotted ? relative(home, whole) : whole;
  const began = Date.now();
  let d: Driver | undefined;
  let line: string;
  try {
    d = Driver.start(bin, errandArgs(profile), errandEnv(profile));
    await d.send('Browser.getVersion', {}, undefined, WAIT_MS);
    line = `answered in ${Date.now() - began} ms`;
  } catch (e) {
    failed++;
    line = `FAILED after ${Date.now() - began} ms (${startFault(e)}${d ? `, ${d.standing}` : ''})`;
  }
  const wrote = existsSync(join(whole, 'Local State')) || existsSync(join(whole, 'Default'));
  await d?.close().catch(() => undefined);
  console.log(`${label}, try ${n}: ${line}; ${d?.timing ?? 'not started'}; wrote into its profile: ${wrote || existsSync(join(whole, 'Local State')) ? 'yes' : 'no'}`);
}
await Promise.all(busy.map((w) => w.terminate()));
process.chdir(tmpdir());
for (let i = 0; i < 20 && !(await tryRemove(home)); i++) await new Promise((r) => setTimeout(r, 1000));
if (existsSync(home)) console.log('its folder "probe-..." in the temp folder is still in use; delete it by hand');
process.exit(failed ? 1 : 0);
