import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errandBrowser } from '../../src/errand/errand.js';
import { errandOpen, startFault } from '../../src/errand/session.js';
import { tryRemove } from '../../src/temp-sweep.js';

/**
 * Stops the errand's browser at several moments of its start, and once after it, then watches whether its folder goes
 * away: what a unit test on Linux cannot show is how long Windows holds the files of a browser that was just ended.
 * It opens no site, uses no AI and no Telegram, touches no bot's folder and prints no path.
 *
 *   node dist/tests/golden/stop-probe.js
 */
const home = mkdtempSync(join(tmpdir(), 'stop-probe-'));
process.chdir(home);
mkdirSync('data');
const profileDir = join('data', 'errand-profile'); // as the live bot gives it
const left = (): number => readdirSync(profileDir).length;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let bad = 0;

for (const [name, at] of [['stop 0.2 s into the start', 200], ['stop 1 s into the start', 1000], ['stop 2.5 s into the start', 2500], ['stop once it runs', undefined]] as const) {
  const ctl = new AbortController();
  const began = Date.now();
  const starting = errandBrowser({ profileDir })(() => undefined, ctl.signal);
  let stopped = began;
  if (at !== undefined) setTimeout(() => ((stopped = Date.now()), ctl.abort()), at);
  let how: string;
  try {
    const b = await starting;
    how = `it was running after ${Date.now() - began} ms`;
    if (at !== undefined && !ctl.signal.aborted) await new Promise<void>((r) => ctl.signal.addEventListener('abort', () => r(), { once: true }));
    else if (at === undefined) stopped = Date.now();
    await b.end('stopped');
  } catch (e) {
    how = startFault(e);
  }
  const over = Date.now() - stopped;
  let goneAt: number | undefined;
  while (Date.now() - stopped < 60_000) {
    if (left() === 0) {
      goneAt = Date.now() - stopped;
      break;
    }
    await sleep(100);
  }
  const free = !errandOpen();
  if (goneAt === undefined || !free) bad++;
  console.log(`${name}: over ${over} ms after the stop (${how}); folder ${goneAt === undefined ? 'STILL THERE after 60 s' : `gone after ${goneAt} ms`}; place for the next errand ${free ? 'free' : 'STILL TAKEN'}`);
}
process.chdir(tmpdir());
for (let i = 0; i < 20 && !(await tryRemove(home)); i++) await sleep(1000);
process.exit(bad ? 1 : 0);
