// Reads the real free price pages from this computer and prints what came back: the proof that the
// live price source of the traps works from the owner's PC (it cannot be checked from a cloud machine:
// NSE turns data-centre addresses away). No AI is used. Run: node dist/tests/traps/feed-probe.js [rounds] [seconds apart]
import { FreeFeed, resolveSymbol } from '../../src/price-feed.js';

const rounds = Number(process.argv[2] ?? 3);
const gapS = Number(process.argv[3] ?? 20);
const names = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'RELIANCE', 'BTC', 'ETH', 'USDINR'];
const feed = new FreeFeed();
let bad = 0;
for (let k = 1; k <= rounds; k++) {
  for (const name of names) {
    const sym = resolveSymbol(name)!;
    const began = Date.now();
    try {
      const q = await feed.quote(sym.symbol);
      const ageS = Math.round((Date.now() - q.at.getTime()) / 1000);
      console.log(`round ${k} ${name.padEnd(10)} ${sym.symbol.padEnd(22)} ${String(q.price).padStart(12)}  quote is ${ageS} s old${ageS > 180 ? ' (too old to fire a trap: market closed or page delayed)' : ''}  answered in ${Date.now() - began} ms`);
    } catch (e) {
      bad++;
      console.log(`round ${k} ${name.padEnd(10)} ${sym.symbol.padEnd(22)} NOT READ (${e instanceof Error ? e.message : String(e)}) after ${Date.now() - began} ms`);
    }
  }
  if (k < rounds) await new Promise((r) => setTimeout(r, gapS * 1000));
}
// Which page answered for the index: NSE itself, or the Yahoo fallback.
try {
  const direct = await (feed as unknown as { nse(i: string): Promise<{ price: number }> }).nse('NIFTY 50');
  console.log(`NSE's own page answered for NIFTY 50: ${direct.price}`);
} catch (e) {
  console.log(`NSE's own page did NOT answer for NIFTY 50 (${e instanceof Error ? e.message : String(e)}): the index prices above came from the Yahoo fallback`);
}
console.log(bad === 0 ? 'ALL READ' : `${bad} of ${rounds * names.length} reads failed`);
process.exitCode = bad === 0 ? 0 : 1;
