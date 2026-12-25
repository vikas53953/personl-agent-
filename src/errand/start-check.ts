import { join } from 'node:path';
import { dataPaths, loadEnv } from '../config.js';
import { findBrowser } from '../picture.js';
import { errandBrowser } from './errand.js';
import { startFault } from './session.js';

/**
 * Can an errand's browser start from THIS folder, with THIS setup? Run it from the live bot's own folder before and after a
 * release: `node dist/src/errand/start-check.js`. It reads the same .env and data folder and uses the same start as an
 * errand, opens no site, sends no message, takes no lock, and removes its profile. Exit 0: it started. Exit 1: it did not.
 */
loadEnv();
const began = Date.now();
const bin = findBrowser();
let code = 1;
if (!bin) console.log('errand browser: NONE FOUND on this computer');
else {
  try {
    const b = await errandBrowser({ profileDir: join(dataPaths().dataDir, 'errand-profile'), bin })(() => undefined);
    const ms = Date.now() - began;
    await b.end('the start check is done');
    console.log(`errand browser: started and answered in ${ms} ms`);
    code = 0;
  } catch (e) {
    console.log(`errand browser: DID NOT START after ${Date.now() - began} ms (${startFault(e)})`);
  }
}
process.exit(code);
