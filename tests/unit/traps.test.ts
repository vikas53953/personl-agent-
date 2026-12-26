import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../src/store.js';
import { Traps, TRAP_LIMITS, showPrice, type PriceFeed, type Quote } from '../../src/traps.js';

// Pre-checks of the engine only, with a scripted feed. Nothing here counts toward done: that needs the real bot.
class FakeFeed implements PriceFeed {
  name = 'fake';
  prices = new Map<string, number>();
  ageMs = 0;
  fail = false;
  calls: string[] = [];
  constructor(private now: () => Date) {}
  async quote(symbol: string): Promise<Quote> {
    this.calls.push(symbol);
    const price = this.prices.get(symbol);
    if (this.fail || price === undefined) throw new Error('no quote');
    return { price, at: new Date(this.now().getTime() - this.ageMs) };
  }
}

function setup() {
  let t = new Date('2026-12-18T05:00:00Z').getTime();
  const now = () => new Date(t);
  const store = new Store(':memory:');
  const feed = new FakeFeed(now);
  const traps = new Traps(store, feed, now);
  return { store, feed, traps, now, pass: (ms: number) => (t += ms) };
}
const NIFTY = { symbol: 'NIFTY 50', level: 24000, said: 'Nifty 24,000 तोड़े तो बताना', line: 'Nifty ne 24,000 tod diya.' };

test('T1 a level above the price fires once, when it is reached, with the price seen', async () => {
  const { feed, traps } = setup();
  assert.equal(traps.add(NIFTY).ok, true);
  feed.prices.set('NIFTY 50', 23950);
  assert.deepEqual(await traps.tick(), []);
  assert.equal(traps.armed()[0]?.side, 'above');
  feed.prices.set('NIFTY 50', 23990);
  assert.deepEqual(await traps.tick(), []);
  feed.prices.set('NIFTY 50', 24003.4);
  const out = await traps.tick();
  assert.equal(out.length, 1);
  assert.equal(out[0]?.text, 'Nifty ne 24,000 tod diya.\nNIFTY 50 24,003.4');
  assert.deepEqual(await traps.tick(), []);
  assert.equal(traps.armed().length, 0);
});

test('T2 "breaks" with the price above the level means a fall through it', async () => {
  const { feed, traps } = setup();
  traps.add(NIFTY);
  feed.prices.set('NIFTY 50', 24100);
  assert.deepEqual(await traps.tick(), []);
  assert.equal(traps.armed()[0]?.side, 'below');
  feed.prices.set('NIFTY 50', 23999);
  assert.equal((await traps.tick()).length, 1);
});

test('T3 a failing feed fires nothing and turns the trap blind only after five minutes of failed reads; an old quote still fires', async () => {
  const { feed, traps, pass } = setup();
  traps.add({ ...NIFTY, side: 'above' });
  feed.prices.set('NIFTY 50', 23900);
  assert.deepEqual(await traps.tick(), []);
  // The PC slept for an hour: no read failed, so nothing is blind.
  pass(3_600_000);
  assert.equal(traps.blind().length, 0);
  feed.fail = true;
  assert.deepEqual(await traps.tick(), []);
  assert.equal(traps.blind().length, 0, 'one failed read is not blind yet');
  pass(TRAP_LIMITS.blindMs + 1000);
  assert.deepEqual(await traps.tick(), []);
  assert.equal(traps.blind().length, 1);
  feed.fail = false;
  feed.prices.set('NIFTY 50', 24500);
  feed.ageMs = 10 * 60_000; // a page that runs ten minutes behind
  assert.equal((await traps.tick()).length, 1);
  assert.equal(traps.blind().length, 0);
});

test('T3b a shut market is not read and is not blind; the same trap twice is refused', async () => {
  const { store, feed, now, pass } = setup();
  let open = false;
  const gated = { name: 'gated', quote: (s: string) => feed.quote(s), open: () => open };
  const traps = new Traps(store, gated, now);
  assert.equal(traps.add({ ...NIFTY, side: 'above' }).ok, true);
  assert.deepEqual(traps.add({ ...NIFTY, side: 'above' }), { ok: false, why: 'same' });
  feed.prices.set('NIFTY 50', 24100);
  pass(TRAP_LIMITS.blindMs * 3);
  assert.deepEqual(await traps.tick(), []);
  assert.deepEqual(feed.calls, []);
  assert.equal(traps.blind().length, 0);
  open = true;
  assert.equal((await traps.tick()).length, 1);
});

test('T4 one read per symbol, a side given by him is kept, cancel is by number', async () => {
  const { feed, traps } = setup();
  traps.add({ ...NIFTY, side: 'below' });
  traps.add({ ...NIFTY, level: 24200, side: 'above' });
  traps.add({ symbol: 'BTCUSDT', level: 100000, side: 'above', said: 'btc 100k', line: 'BTC is over 100k.' });
  feed.prices.set('NIFTY 50', 24100);
  feed.prices.set('BTCUSDT', 99000);
  assert.deepEqual(await traps.tick(), []);
  assert.deepEqual(feed.calls.sort(), ['BTCUSDT', 'NIFTY 50']);
  assert.equal(traps.cancel(2)?.level, 24200);
  assert.equal(traps.cancel(9), undefined);
  feed.prices.set('BTCUSDT', 100250);
  const out = await traps.tick();
  assert.deepEqual(out.map((a) => a.trap.symbol), ['BTCUSDT']);
  assert.equal(traps.armed().length, 1);
});

test('T5 limits and bad input are refused; fired traps are listed for the summary and survive a new object', async () => {
  const { store, feed, traps, now } = setup();
  assert.deepEqual(traps.add({ ...NIFTY, level: 0 }), { ok: false, why: 'bad_level' });
  assert.deepEqual(traps.add({ ...NIFTY, symbol: ' ' }), { ok: false, why: 'bad_symbol' });
  assert.deepEqual(traps.add({ ...NIFTY, line: '' }), { ok: false, why: 'no_words' });
  for (let i = 0; i < TRAP_LIMITS.armed; i++) assert.equal(traps.add({ ...NIFTY, level: 24000 + i, side: 'above' }).ok, true);
  assert.deepEqual(traps.add({ ...NIFTY, level: 30000 }), { ok: false, why: 'full' });
  feed.prices.set('NIFTY 50', 24000);
  assert.equal((await traps.tick()).length, 1);
  const again = new Traps(store, feed, now);
  assert.equal(again.armed().length, TRAP_LIMITS.armed - 1);
  assert.equal(again.firedSince(new Date(now().getTime() - 1000)).length, 1);
  assert.equal(new Traps(store, undefined, now).blind().length, TRAP_LIMITS.armed - 1);
  assert.equal(showPrice(98250.5), '98,250.5');
});

// 25 Dec, real Bitcoin run (chat 58): the price went over 49,574 to 49,583 and back between two reads, and nothing was told.
test('T-spike: a level crossed and left again between two reads fires, once, and says where the price is now', async () => {
  const { feed, traps, now, pass } = setup();
  const quote = (price: number, recent: [number, number, number][]) => {
    feed.quote = async () => ({ price, at: new Date(now().getTime()), recent: recent.map(([ago, high, low]) => ({ at: now().getTime() - ago * 1000, high, low })) });
  };
  const seen = now().getTime();
  traps.add({ symbol: 'binance:BTCUSDT', level: 49574, side: 'above', said: 'btc above 49574', line: 'btc 49574 ke upar nikal gaya', seen });
  traps.add({ symbol: 'binance:BTCUSDT', level: 49400, side: 'below', said: 'btc under 49400', line: 'btc 49400 ke neeche gir gaya', seen });
  // What was traded before he asked never counts.
  quote(49550, [[5, 49600, 49300], [0, 49551, 49550]]);
  assert.deepEqual(await traps.tick(), []);
  pass(20_000);
  // The old seconds are still in the answer and still do not count; the spike of 8 seconds ago does.
  quote(49558.3, [[25, 49600, 49300], [8, 49583.33, 49560], [0, 49559, 49558]]);
  const out = await traps.tick();
  assert.deepEqual(out.map((a) => a.text), ['btc 49574 ke upar nikal gaya\nbinance:BTCUSDT 49,583.33 (now 49,558.3)']);
  pass(20_000);
  quote(49560, [[28, 49583.33, 49560], [0, 49561, 49560]]);
  assert.deepEqual(await traps.tick(), [], 'told once');
  assert.equal(traps.armed().length, 1);
  // Beyond the level now: the price now, as before.
  pass(20_000);
  quote(49390, [[10, 49500, 49380], [0, 49391, 49390]]);
  assert.deepEqual((await traps.tick()).map((a) => a.text), ['btc 49400 ke neeche gir gaya\nbinance:BTCUSDT 49,390']);
});

test('T-spike 2 (review): nothing from before he asked fires, whatever the clocks say, and a read without the seconds loses nothing', async () => {
  const { feed, traps, pass } = setup();
  const coin = { symbol: 'binance:BTCUSDT', level: 100, side: 'above' as const, said: 'x', line: 'l' };
  const asked: (number | undefined)[] = [];
  let answer: Quote | undefined;
  let gate: Promise<void> | undefined;
  feed.quote = async (_s: string, _g?: AbortSignal, since?: number) => {
    asked.push(since);
    const mine = answer!;
    await gate;
    return mine;
  };
  // The exchange's clock is an hour off the app's: only its own seconds are compared. An alert without a mark (set by an older build) starts at the first read.
  const ex = 5_000_000;
  const at = new Date(0);
  traps.add(coin);
  answer = { price: 90, at, recent: [{ at: ex, high: 105, low: 90 }] };
  assert.deepEqual(await traps.tick(), []);
  // The seconds could not be read this time: the mark stays, and the next read goes back to it and finds the spike.
  pass(20_000);
  answer = { price: 91, at };
  assert.deepEqual(await traps.tick(), []);
  pass(20_000);
  answer = { price: 92, at, recent: [{ at: ex + 9000, high: 101, low: 91 }, { at: ex + 40_000, high: 92, low: 92 }] };
  assert.equal((await traps.tick())[0]?.text, 'l\nbinance:BTCUSDT 101 (now 92)');
  assert.deepEqual(asked, [undefined, ex, ex]);
  // Set while a round is reading: that round's price is from before he asked.
  traps.add({ ...coin, level: 200, seen: ex + 40_000 });
  let open = () => {};
  gate = new Promise<void>((r) => (open = r));
  answer = { price: 150, at, recent: [{ at: ex + 41_000, high: 150, low: 90 }] };
  const round = traps.tick();
  traps.add({ ...coin, level: 140, seen: ex + 50_000 });
  open();
  assert.deepEqual(await round, []);
  gate = undefined;
  // The same seconds again: both alerts look only at what came after their own mark.
  answer = { price: 130, at, recent: [{ at: ex + 45_000, high: 150, low: 90 }, { at: ex + 60_000, high: 131, low: 130 }] };
  assert.deepEqual(await traps.tick(), []);
  // After a long sleep what was traded meanwhile is not looked up.
  pass(3 * 3_600_000);
  answer = { price: 130, at, recent: [{ at: ex + 70_000, high: 500, low: 90 }] };
  assert.deepEqual(await traps.tick(), []);
  assert.equal(asked.at(-1), undefined);
});

test('T-spike 3 (second review): the seconds unreadable for long while the plain price works: no old news, and an alert set meanwhile hears nothing from before it', async () => {
  const { feed, traps, pass } = setup();
  const coin = { symbol: 'binance:BTCUSDT', level: 100, side: 'above' as const, said: 'x', line: 'l' };
  const at = new Date(0);
  const asked: (number | undefined)[] = [];
  let answer: Quote = { price: 90, at };
  feed.quote = async (_s: string, _g?: AbortSignal, since?: number) => (asked.push(since), answer);
  traps.add({ ...coin, seen: 1000 });
  for (let i = 0; i < 40; i++) {
    pass(30_000);
    assert.deepEqual(await traps.tick(), []);
  }
  assert.equal(asked[0], 1000);
  assert.equal(asked.at(-1), undefined, 'after 15 minutes the old place is given up');
  traps.add({ ...coin, level: 101 });
  answer = { price: 90, at, recent: [{ at: 1_100_000, high: 500, low: 90 }, { at: 1_230_000, high: 91, low: 90 }] };
  assert.deepEqual(await traps.tick(), []);
  answer = { price: 90, at, recent: [{ at: 1_230_000, high: 91, low: 90 }, { at: 1_240_000, high: 105, low: 90 }] };
  pass(20_000);
  assert.equal((await traps.tick()).length, 2);
  assert.equal(asked.at(-1), 1_230_000);
  // The PC's clock set back an hour: how old the place is cannot be known, so it is not used.
  traps.add({ ...coin, level: 200, seen: 1_240_000 });
  pass(-3_600_000);
  answer = { price: 90, at, recent: [{ at: 1_250_000, high: 300, low: 90 }] };
  assert.deepEqual(await traps.tick(), []);
  assert.equal(asked.at(-1), undefined);
});
