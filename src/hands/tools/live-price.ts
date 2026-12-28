import { escapeTags } from '../../agent/claude-code-brain.js';
import { ToolRefused } from '../../agent/hands-host.js';
import { resolveSymbol } from '../../price-feed.js';
import { showPrice, type Quote, TRAP_LIMITS } from '../../traps.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** What live_price tells the run about one price: the number, its unit, and how old it is, so an old one is never passed off as the price now. */
export function priceLine(sym: { symbol: string; shown: string }, q: Quote, now: Date, tz: string, shut: boolean): string {
  const what = sym.symbol.startsWith('binance:') ? `${sym.shown} (coin, in US dollars)` : sym.symbol.endsWith('.NS') ? `${sym.shown} (the share on NSE, in rupees)` : sym.shown;
  const from = q.from ? ` From ${q.from.name}.` : '';
  const old = now.getTime() - q.at.getTime();
  const at = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(q.at);
  if (old <= TRAP_LIMITS.freshMs && !shut) return `${what}: ${showPrice(q.price)}. Live, read just now.${from}`;
  const mins = Math.max(1, Math.round(old / 60_000));
  const age = mins < 90 ? `${mins} minute${mins === 1 ? '' : 's'}` : mins < 48 * 60 ? `about ${Math.round(mins / 60)} hours` : `about ${Math.round(mins / 1440)} days`;
  return `${what}: ${showPrice(q.price)}, from ${at}, ${age} old.${shut ? ' Its market is shut now, so this is the last price.' : ''} Not the price of this minute: say when it is from in the same line.${from}`;
}

/**
 * The tool live_price. 26 Dec, real Telegram: "btc ka price kya hai abhi" was answered from a web page at a rate more than an
 * hour and a half old, while his alerts read the live price every 20 seconds. The same feed answers him now.
 */
export const livePriceTool: Tool = async ({ jigri, lookupGate, job, stopped, state }, a) => {
  const feed = jigri.feed;
  const names = (Array.isArray(a.names) ? a.names : typeof a.names === 'string' ? [a.names] : []).map((n) => s(n, 40)).filter(Boolean).slice(0, 4);
  if (names.length === 0) throw new ToolRefused('No name given.');
  if (!feed) throw new ToolRefused('No live price in this setup: use web_search, and say how old the price is.');
  lookupGate('lookup', true);
  const pages: string[] = [];
  let read = 0;
  const lines = await Promise.all(names.map(async (n, i) => {
    const sym = resolveSymbol(n);
    const none = `${escapeTags(n)}: no live price here. Use web_search for it, and say how old the price is.`;
    if (!sym) return none;
    try {
      const q = await feed.quote(sym.symbol, job.flight?.signal);
      read++;
      if (q.from) pages[i] = q.from.page;
      return priceLine(sym, q, jigri.now(), jigri.tz, feed.open?.(sym.symbol, jigri.now()) === false);
    } catch {
      return none;
    }
  }));
  if (stopped()) throw new ToolRefused('He stopped this. Do nothing more.');
  jigri.store.audit('job', `hands: live price read for ${read} of ${names.length} name${names.length === 1 ? '' : 's'}`);
  if (a.source !== true) return lines.join('\n');
  // He asked where the price comes from: the app puts the page under the answer itself, as it does under a web answer (27 Dec, real
  // Telegram: "source ke saath" got "no link for this", and a site named without its link).
  const found = pages.filter(Boolean);
  for (const p of found) if (!state.pricePages.includes(p)) state.pricePages.push(p);
  return [...lines, found.length > 0 ? 'The app puts the link to the page of each price under your answer: name who it is from, write no address and send him to no other site.' : 'There is no page to link for this: say so in a few words.'].join('\n');
};
