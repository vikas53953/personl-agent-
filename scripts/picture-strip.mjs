// How often does the browser on this PC take the picture before the lowest strip of the page is painted (JIG-120)?
// No AI, no bot. node scripts/picture-strip.mjs [drawings each way, 20] [at once, 2]     (after npm run build)
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { join } from 'node:path';
import { ONE_PIECE, browserArgs, findBrowser, rowMarks, wrapHtml } from '../dist/src/picture.js';

const SWITCH = '--max-untiled-layer-';
const N = Number(process.argv[2]) || 20;
const atOnce = Number(process.argv[3]) || 2;
const size = { width: 1080, height: 1350 };
const css = '*{box-sizing:border-box}body{margin:0;background:#0b1020;color:#fff;font:26px/1.5 Arial}.p{padding:60px;height:1350px}.b{height:232px;margin-bottom:24px;background:#357;border:4px solid #fff;border-radius:20px;padding:20px}';
const html = `<style>${css}</style><div class=p>${'<div class=b><h3>Head</h3><p>line</p></div>'.repeat(5)}</div>`;
// Two rows of the lowest box with nothing but its colour in them, one on each side of the edge of the strip (row 2541).
const [ABOVE, BELOW] = [2535, 2560];
const bin = findBrowser();
if (!bin) throw new Error('no browser found');

for (const way of ['without the switch', 'with the switch']) {
  let left = N;
  const ms = [];
  const wrong = [];
  let least = freemem();
  const one = async () => {
    while (left-- > 0) {
      const dir = mkdtempSync(join(tmpdir(), 'picture-strip-'));
      const [page, png] = [join(dir, 'p.html'), join(dir, 'p.png')];
      writeFileSync(page, wrapHtml(html, size));
      const args = browserArgs(page, png, join(dir, 'profile'), size).filter((a) => !a.startsWith(SWITCH));
      if (way.startsWith('with ')) args.splice(args.length - 1, 0, ...ONE_PIECE);
      const began = Date.now();
      const child = spawn(bin, args, { stdio: 'ignore', windowsHide: true });
      let bytes;
      // Some versions end the first process early and write the picture later: the file is what counts.
      while (!bytes && Date.now() - began < 60_000) {
        await new Promise((r) => setTimeout(r, 100));
        try {
          const b = readFileSync(png);
          if (b.includes('IEND')) bytes = b;
        } catch {
          // not there yet
        }
      }
      ms.push(Date.now() - began);
      least = Math.min(least, freemem());
      const m = bytes && rowMarks(bytes);
      if (!m) wrong.push('no picture');
      else if (m.marks[ABOVE] !== m.marks[BELOW]) wrong.push(m.marks[BELOW] === m.marks[m.height - 1] ? 'whole strip missing' : 'part of the strip missing');
      if (child.exitCode === null && process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else child.kill();
      await new Promise((r) => setTimeout(r, 300));
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        console.log(`left behind: ${dir}`);
      }
    }
  };
  await Promise.all(Array.from({ length: atOnce }, one));
  ms.sort((a, b) => a - b);
  console.log(`${way}: ${wrong.length} of ${N} wrong${wrong.length ? ` (${wrong.join(', ')})` : ''}; median ${ms[ms.length >> 1]} ms, slowest ${ms.at(-1)} ms; least free memory ${Math.round(least / 1048576)} MB`);
}
