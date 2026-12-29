import { browserRenderer, findBrowser, otherBrowser } from '../../src/picture.js';

/**
 * How long one drawing takes on this PC, in each of its browsers, one after the other (28 Dec 2026: some starts of Edge gave no picture in 45 s).
 *   node dist/tests/golden/draw-probe.js [times]
 * The page is made up, nothing is sent and nothing is kept. The first lines draw in one browser alone (no second start beside it),
 * the last ones as the bot does it. Numbers and the app's own words only.
 */
const times = Math.min(20, Math.max(1, Number(process.argv[2] ?? 6)));
const box = (n: number) => `<section style="margin:24px;padding:28px;border-radius:24px;background:#eef4ff;font:32px sans-serif"><h2>Step ${n}</h2><p>A made-up line about a made-up step.</p></section>`;
const page = `<!doctype html><html><head><style>html{background:#fff}body{margin:0;font-family:sans-serif}h1{margin:40px;font-size:64px}</style></head><body><h1>How it works</h1>${[1, 2, 3, 4].map(box).join('')}</body></html>`;
const edge = findBrowser();
const chrome = otherBrowser(edge);
const name = (p: string) => p.split(/[\\/]/).pop();

async function run(label: string, bin: string, race: { other?: string; afterMs?: number }): Promise<void> {
  const took: number[] = [];
  let failed = 0;
  for (let i = 0; i < times; i++) {
    const t0 = Date.now();
    try {
      // The highest sheet is drawn once, with no second look for more of the page: one line is one start of the browser.
      await browserRenderer(bin, undefined, (l) => console.log(`  ${l}`), race)(page, 1080, 4000);
      took.push(Date.now() - t0);
    } catch (e) {
      failed++;
      console.log(`  no picture after ${Date.now() - t0} ms: ${e instanceof Error ? e.message.slice(0, 80) : 'error'}`);
    }
  }
  const s = [...took].sort((a, b) => a - b);
  console.log(`${label}: ${took.length} drawn, ${failed} failed, median ${s[Math.floor(s.length / 2)] ?? '-'} ms, slowest ${s.at(-1) ?? '-'} ms`);
}

if (!edge) console.log('no browser found');
else {
  for (const bin of [edge, chrome]) if (bin) await run(`${name(bin)} alone`, bin, { afterMs: 90_000 });
  await run('as the bot draws', edge, chrome ? { other: chrome } : {});
}
process.exit(0);
