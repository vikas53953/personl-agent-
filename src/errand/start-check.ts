import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { dataPaths, loadEnv } from '../config.js';
import { findBrowser } from '../picture.js';
import { tryRemove } from '../temp-sweep.js';
import { errandBrowser } from './errand.js';
import { startFault } from './session.js';

/**
 * Can an errand's browser start from THIS folder, with THIS setup? Run it from the live bot's own folder after a release:
 * `node dist/src/errand/start-check.js`. It reads the same .env and data folder and does the whole start an errand does,
 * opens no site, sends no message and takes no lock. Its profile goes in a folder of its own beside the errands' (a running
 * errand, or a second check, is not touched), which is removed before it ends. Exit 0: it started. Exit 1: it did not.
 */
loadEnv();
const began = Date.now();
const bin = findBrowser();
const dir = join(dataPaths().dataDir, `errand-check-${process.pid}`);
let code = 1;
if (!bin) console.log('errand browser: NONE FOUND on this computer');
else {
  try {
    const b = await errandBrowser({ profileDir: dir, bin })(() => undefined);
    const ms = Date.now() - began;
    await b.end('the start check is done');
    console.log(`errand browser: started and answered in ${ms} ms`);
    code = 0;
  } catch (e) {
    console.log(`errand browser: DID NOT START after ${Date.now() - began} ms (${startFault(e)})`);
  }
  // Windows can hold the folder for a while after the browser has ended.
  for (let i = 0; i < 20 && !(await tryRemove(dir)); i++) await new Promise((r) => setTimeout(r, 1000));
  if (existsSync(dir)) console.log('its folder "errand-check-..." in the data folder is still in use; delete it by hand (it holds no page)');
}
process.exit(code);
