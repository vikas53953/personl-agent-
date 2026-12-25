// Proves on the real Bitcoin price that a level touched only between two reads is told, and nothing else is. No AI is used and
// nothing is sent: the real alert engine (src/traps.ts) runs on the real price source every 20 s, with many alerts set close to
// the price. When the time is up Binance's own one-second record of the whole stretch is read afresh, and each alert is held
// against it: crossed and told, crossed and not told, told and not crossed. Run: node dist/tests/traps/spike-probe.js [minutes]
import { FreeFeed } from '../../src/price-feed.js';
import { Store } from '../../src/store.js';
import { Traps, type Trap } from '../../src/traps.js';

const minutes = Number(process.argv[2] ?? 12);
const symbol = 'binance:BTCUSDT';
const EVERY_MS = 20_000;
/** How far from the price the alerts are set, in parts of it: near enough that some are touched for a moment only. */
const STEPS = [0.00004, 0.0001, 0.0002, 0.0004];
const feed = new FreeFeed();
const store = new Store(':memory:');
const traps = new Traps(store, feed);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Told {
  text: string;
  at: number;
  /** The level was no longer passed at the read that told it: a read of the price alone would have missed it. */
  over: boolean;
  /** The newest second of the exchange that the engine had looked at when it told, and in the round before. */
  seen: number;
  before: number;
}
const all = new Map<number, Trap>();
const told = new Map<number, Told>();
/** Taken off again to make room (20 is the most), with the last second the engine had looked at for each. */
const done = new Map<number, Trap>();
let reads = 0;
let twice = 0;
const began = Date.now();
let next = began;
while (Date.now() - began < minutes * 60_000) {
  try {
    const q = await feed.quote(symbol);
    const seen = q.recent?.at(-1)?.at;
    // Without the seconds an alert has no start on the exchange's clock, so it could not be judged: none is set in this round.
    if (seen !== undefined) {
      for (const t of traps.armed().slice(0, -8)) {
        traps.drop(t.id);
        done.set(t.id, t);
      }
      for (const step of STEPS) {
        for (const side of ['above', 'below'] as const) {
          const level = Math.round(q.price * (side === 'above' ? 1 + step : 1 - step) * 100) / 100;
          const r = traps.add({ symbol, level, side, said: 'probe', line: `${side} ${level}`, seen });
          if (r.ok) all.set(r.trap.id, r.trap);
        }
      }
    }
  } catch (e) {
    console.log(`no price for new alerts this round (${e instanceof Error ? e.message : 'error'})`);
  }
  next += EVERY_MS;
  await sleep(Math.max(0, next - Date.now()));
  const before = new Map(traps.armed().map((t) => [t.id, t.seen ?? 0]));
  for (const a of await traps.tick()) {
    if (told.has(a.trap.id)) twice++;
    told.set(a.trap.id, { text: a.text.replace('\n', ' | '), at: Date.now(), over: a.text.includes('(now '), seen: a.trap.seen ?? 0, before: before.get(a.trap.id) ?? 0 });
  }
  reads++;
}
for (const t of traps.armed()) done.set(t.id, t);
store.close();

// The exchange's own record, read afresh and not through the app's price source.
interface Second {
  at: number;
  high: number;
  low: number;
}
const from = Math.min(...[...all.values()].map((t) => t.armedFrom!));
const record: Second[] = [];
for (let start = from; ; ) {
  const page = await (async (): Promise<unknown[][]> => {
    for (const host of ['https://api.binance.com', 'https://data-api.binance.vision']) {
      const res = await fetch(`${host}/api/v3/klines?symbol=BTCUSDT&interval=1s&startTime=${start}&limit=1000`).catch(() => undefined);
      if (res?.ok) return (await res.json()) as unknown[][];
    }
    throw new Error("the exchange's record could not be read: nothing is proven by this run");
  })();
  record.push(...page.map((b) => ({ at: Number(b[0]), high: Number(b[2]), low: Number(b[3]) })));
  if (page.length < 1000) break;
  start = record.at(-1)!.at + 1000;
}

let right = 0;
let spikes = 0;
let missed = 0;
let wrong = 0;
let late = 0;
const waits: number[] = [];
for (const t of all.values()) {
  const past = (s: Second) => (t.side === 'above' ? s.high >= t.level : s.low <= t.level);
  const crossed = record.find((s) => s.at >= t.armedFrom! && past(s));
  const hit = told.get(t.id);
  if (hit) {
    // Told on the plain price, the crossing can be up to a few seconds newer than the last second looked at.
    if (!crossed || crossed.at > hit.seen + 5000) {
      wrong++;
      console.log(`TOLD WRONGLY: ${hit.text}`);
      continue;
    }
    // Told in the round that first looked at the crossing, not a round later, and with a price that is really past his level.
    const shown = Number(/ ([\d,]+(?:\.\d+)?)(?: \(now [\d,.]+\))?$/.exec(hit.text)?.[1]?.replace(/,/g, ''));
    if (crossed.at < hit.before - 1000 || !(t.side === 'above' ? shown >= t.level : shown <= t.level)) {
      late++;
      console.log(`TOLD LATE OR WITH A WRONG PRICE: ${hit.text}; first passed ${new Date(crossed.at).toISOString()}, told ${new Date(hit.at).toISOString()}`);
      continue;
    }
    right++;
    waits.push(Math.max(0, hit.seen - crossed.at));
    if (hit.over) {
      spikes++;
      console.log(`spike told: ${hit.text}; first passed ${new Date(crossed.at).toISOString()}, told ${new Date(hit.at).toISOString()}`);
    }
  } else if (crossed && crossed.at < (done.get(t.id)?.seen ?? 0)) {
    missed++;
    console.log(`MISSED: ${t.line}, first passed ${new Date(crossed.at).toISOString()}`);
  }
}
console.log(`${reads} rounds, ${all.size} alerts set, ${record.length} seconds of the exchange's record.`);
console.log(`Crossed and told: ${right}, of them over again when told (a read of the price alone misses these): ${spikes}. Longest wait from the crossing to the round that told it: ${waits.length ? Math.round(Math.max(...waits) / 1000) : 0} s.`);
console.log(`Crossed and not told: ${missed}. Told and not crossed: ${wrong}. Told late or with a wrong price: ${late}. Told twice: ${twice}.`);
const bad = missed + wrong + late + twice > 0;
console.log(bad ? 'FAILED' : spikes > 0 ? 'PASSED' : 'INCONCLUSIVE: no spike happened');
process.exitCode = bad ? 1 : spikes > 0 ? 0 : 2;
