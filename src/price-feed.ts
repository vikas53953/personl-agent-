import { readFileSync } from 'node:fs';
import type { PriceFeed, Quote } from './traps.js';

/**
 * Free public quotes for traps (the owner's pick of 19 Dec 2026: free now, his broker's feed once it is
 * connected). No account, no key, no login: the pages anyone can open.
 *
 *  - Indian indices: NSE's own page data first, Yahoo when NSE does not answer.
 *  - Indian shares: Yahoo (".NS").
 *  - Crypto: Binance's public price.
 *
 * None of this is an official feed. Any of it can stop answering or change shape without notice; then
 * quote() throws, the trap fires nothing and turns blind, and the app says so. A broker feed later only
 * has to be another PriceFeed.
 *
 * A symbol is kept in the trap as "source:key" ("nse:NIFTY 50", "yahoo:RELIANCE.NS", "binance:BTCUSDT"),
 * worked out once by resolveSymbol() from the name he used.
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_MS = 8000;
/** The seconds before a coin's price are a help, not the price: they are not waited for longer than this. */
const RECENT_MS = 3000;
const NSE_COOKIE_MS = 10 * 60_000;
/** One read of NSE's index page serves every index trap of a round. */
const NSE_SHARE_MS = 5000;
/** After NSE did not answer it is left alone this long, and Yahoo is asked directly. */
const NSE_REST_MS = 5 * 60_000;
const NSE_HOSTS = ['https://www.nseindia.com', 'https://www.nseindia.in'];

export interface Resolved {
  /** What the trap stores and the feed reads. */
  symbol: string;
  /** What he is shown: "Nifty 50", "BTC", "RELIANCE". */
  shown: string;
}

/** name as he may say it (lower case, no spaces) -> NSE's index name and Yahoo's symbol. */
const INDICES: Record<string, { nse: string; yahoo: string; shown: string }> = {
  nifty: { nse: 'NIFTY 50', yahoo: '^NSEI', shown: 'Nifty 50' },
  nifty50: { nse: 'NIFTY 50', yahoo: '^NSEI', shown: 'Nifty 50' },
  banknifty: { nse: 'NIFTY BANK', yahoo: '^NSEBANK', shown: 'Bank Nifty' },
  niftybank: { nse: 'NIFTY BANK', yahoo: '^NSEBANK', shown: 'Bank Nifty' },
  finnifty: { nse: 'NIFTY FIN SERVICE', yahoo: 'NIFTY_FIN_SERVICE.NS', shown: 'Fin Nifty' },
  niftyit: { nse: 'NIFTY IT', yahoo: '^CNXIT', shown: 'Nifty IT' },
  midcapnifty: { nse: 'NIFTY MIDCAP SELECT', yahoo: 'NIFTY_MID_SELECT.NS', shown: 'Midcap Nifty' },
  niftynext50: { nse: 'NIFTY NEXT 50', yahoo: '^NSMIDCP', shown: 'Nifty Next 50' },
  indiavix: { nse: 'INDIA VIX', yahoo: '^INDIAVIX', shown: 'India VIX' },
  vix: { nse: 'INDIA VIX', yahoo: '^INDIAVIX', shown: 'India VIX' },
};
const YAHOO_ONLY: Record<string, { yahoo: string; shown: string }> = {
  sensex: { yahoo: '^BSESN', shown: 'Sensex' },
  usdinr: { yahoo: 'USDINR=X', shown: 'USD/INR' },
  dollar: { yahoo: 'USDINR=X', shown: 'USD/INR' },
  nasdaq: { yahoo: '^IXIC', shown: 'Nasdaq' },
  sp500: { yahoo: '^GSPC', shown: 'S&P 500' },
  dow: { yahoo: '^DJI', shown: 'Dow Jones' },
};
const CRYPTO: Record<string, string> = {
  btc: 'BTC', bitcoin: 'BTC', eth: 'ETH', ethereum: 'ETH', sol: 'SOL', solana: 'SOL', xrp: 'XRP', ripple: 'XRP',
  doge: 'DOGE', dogecoin: 'DOGE', bnb: 'BNB', ada: 'ADA', cardano: 'ADA', matic: 'POL', pol: 'POL', avax: 'AVAX',
  link: 'LINK', ton: 'TON', sui: 'SUI', ltc: 'LTC', dot: 'DOT', shib: 'SHIB', pepe: 'PEPE', trx: 'TRX',
};

/** Undefined when the name cannot be a symbol at all. Whether a share really exists is told by the first quote. */
export function resolveSymbol(name: string): Resolved | undefined {
  const raw = name.normalize('NFKC').trim();
  if (!raw || raw.length > 40) return undefined;
  const k = raw.toLowerCase().replace(/[\s_\-./]+/g, '');
  const index = INDICES[k];
  if (index) return { symbol: `nse:${index.nse}`, shown: index.shown };
  const y = YAHOO_ONLY[k];
  if (y) return { symbol: `yahoo:${y.yahoo}`, shown: y.shown };
  const coin = CRYPTO[k] ?? (/^[a-z0-9]{2,10}(usdt|usd)$/.test(k) ? k.replace(/(usdt|usd)$/, '').toUpperCase() : undefined);
  if (coin) return { symbol: `binance:${coin}USDT`, shown: coin };
  // An Indian share by its exchange symbol: letters, digits, & and -.
  const share = raw.toUpperCase().replace(/\s+/g, '');
  if (/^[A-Z][A-Z0-9&-]{0,14}$/.test(share)) return { symbol: `yahoo:${share}.NS`, shown: share };
  return undefined;
}

/** The name to show for a stored symbol, for lists. */
export function shownSymbol(symbol: string): string {
  const key = symbol.slice(symbol.indexOf(':') + 1);
  if (symbol.startsWith('nse:')) return Object.values(INDICES).find((i) => i.nse === key)?.shown ?? key;
  if (symbol.startsWith('binance:')) return key.replace(/USDT$/, '');
  const y = Object.values(YAHOO_ONLY).find((i) => i.yahoo === key) ?? Object.values(INDICES).find((i) => i.yahoo === key);
  return y?.shown ?? key.replace(/\.NS$/, '');
}

/** The page he can open for a price: the app's own fixed addresses, with only the symbol filled in. */
const PAGE = {
  binance: (pair: string) => ({ name: 'Binance', page: `https://www.binance.com/en/trade/${encodeURIComponent(pair.replace(/USDT$/, '_USDT'))}` }),
  yahoo: (sym: string) => ({ name: 'Yahoo Finance', page: `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}/` }),
  nse: () => ({ name: 'NSE', page: 'https://www.nseindia.com/market-data/live-market-indices' }),
};

type Fetch = typeof fetch;

export class FreeFeed implements PriceFeed {
  name = 'free public quotes';
  private cookie = '';
  private cookieAt = 0;
  private nseRead: { at: number; rows: Promise<{ rows: Map<string, number>; at: Date }> } | undefined;
  private nseDownAt = -Infinity;
  private nseHost = NSE_HOSTS[0]!;

  constructor(
    private get: Fetch = fetch,
    private now: () => Date = () => new Date(),
  ) {}

  /** Indian indices and shares trade Monday to Friday, 9:15 to 15:30 India time: read from 9:00 to 15:45 only. Everything else is always read. */
  open(symbol: string, at: Date): boolean {
    if (!symbol.startsWith('nse:') && !/^yahoo:.*\.(NS|BO)$/.test(symbol) && !/^yahoo:\^(NSE|BSE|CNX|INDIAVIX)/.test(symbol)) return true;
    const ist = new Date(at.getTime() + 330 * 60_000);
    const day = ist.getUTCDay();
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    return day >= 1 && day <= 5 && mins >= 9 * 60 && mins <= 15 * 60 + 45;
  }

  async quote(symbol: string, signal?: AbortSignal, since?: number): Promise<Quote> {
    const at = symbol.indexOf(':');
    const source = symbol.slice(0, at);
    const key = symbol.slice(at + 1);
    if (source === 'binance') return this.binance(key, signal, since);
    if (source === 'yahoo') return this.yahoo(key, signal);
    if (source === 'nse') {
      try {
        return await this.nse(key, signal);
      } catch (e) {
        const y = Object.values(INDICES).find((i) => i.nse === key)?.yahoo;
        if (!y) throw e;
        return this.yahoo(y, signal);
      }
    }
    throw new Error('unknown price source');
  }

  private async json(url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<{ body: unknown; res: Response }> {
    const timeout = AbortSignal.timeout(FETCH_MS);
    const res = await this.get(url, { headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*', 'Accept-Language': 'en-US,en;q=0.9', ...headers }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!res.ok) throw new Error(`price source answered ${res.status}`);
    return { body: (await res.json()) as unknown, res };
  }

  private async binance(pair: string, signal?: AbortSignal, since?: number): Promise<Quote> {
    let last: unknown;
    // The second address is Binance's own public data mirror, for networks where the first is closed.
    for (const host of ['https://api.binance.com', 'https://data-api.binance.vision']) {
      try {
        const [{ body }, recent] = await Promise.all([this.json(`${host}/api/v3/ticker/price?symbol=${encodeURIComponent(pair)}`, {}, signal), this.seconds(host, pair, signal, since)]);
        const price = Number((body as { price?: unknown }).price);
        if (Number.isFinite(price) && price > 0) return { price, at: this.now(), from: PAGE.binance(pair), ...(recent.length ? { recent } : {}) };
        last = new Error('no price in the answer');
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  /** Binance's one-second bars from `since` on (only the newest without it), [opened at, open, high, low, ...]. Empty when they cannot be read: the price alone still works. */
  private async seconds(host: string, pair: string, signal?: AbortSignal, since?: number): Promise<NonNullable<Quote['recent']>> {
    try {
      const timeout = AbortSignal.timeout(RECENT_MS);
      const { body } = await this.json(`${host}/api/v3/klines?symbol=${encodeURIComponent(pair)}&interval=1s&${since === undefined ? 'limit=1' : `startTime=${since}&limit=1000`}`, {}, signal ? AbortSignal.any([signal, timeout]) : timeout);
      if (!Array.isArray(body)) return [];
      return body
        .map((b: unknown) => (Array.isArray(b) ? { at: Number(b[0]), high: Number(b[2]), low: Number(b[3]) } : { at: NaN, high: NaN, low: NaN }))
        .filter((r) => r.at > 0 && r.low > 0 && r.high >= r.low && Number.isFinite(r.high));
    } catch {
      return [];
    }
  }

  private async yahoo(sym: string, signal?: AbortSignal): Promise<Quote> {
    const { body } = await this.json(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1m&range=1d`, {}, signal);
    const meta = (body as { chart?: { result?: { meta?: { regularMarketPrice?: unknown; regularMarketTime?: unknown } }[] } }).chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice);
    const t = Number(meta?.regularMarketTime);
    if (!Number.isFinite(price) || price <= 0) throw new Error('no price in the answer');
    return { price, at: Number.isFinite(t) && t > 0 ? new Date(t * 1000) : this.now(), from: PAGE.yahoo(sym) };
  }

  /**
   * NSE gives its page data only to a visit that first opened the home page, so the cookies of one such visit
   * are kept for ten minutes. One read serves every index asked for within a few seconds, and after a failure
   * NSE is left alone for five minutes so a page that hangs cannot eat the round.
   */
  private async nse(index: string, signal?: AbortSignal): Promise<Quote> {
    const t = this.now().getTime();
    if (t - this.nseDownAt < NSE_REST_MS) throw new Error('NSE is resting after a failed read');
    if (!this.nseRead || t - this.nseRead.at > NSE_SHARE_MS) {
      const rows = this.nseAll(signal);
      rows.catch(() => undefined);
      this.nseRead = { at: t, rows };
    }
    let all: { rows: Map<string, number>; at: Date };
    try {
      all = await this.nseRead.rows;
    } catch (e) {
      this.nseDownAt = this.now().getTime();
      this.nseRead = undefined;
      throw e;
    }
    const price = all.rows.get(index);
    if (price === undefined) throw new Error('index not in the answer');
    return { price, at: all.at, from: PAGE.nse() };
  }

  private async nseAll(signal?: AbortSignal): Promise<{ rows: Map<string, number>; at: Date }> {
    let last: unknown;
    for (const host of [this.nseHost, ...NSE_HOSTS.filter((h) => h !== this.nseHost)]) {
      try {
        if (!this.cookie || this.now().getTime() - this.cookieAt > NSE_COOKIE_MS || host !== this.nseHost) await this.warm(host, signal);
        const { body } = await this.json(`${host}/api/allIndices`, { Cookie: this.cookie, Referer: `${host}/market-data/live-market-indices` }, signal);
        const b = body as { data?: { index?: unknown; indexSymbol?: unknown; last?: unknown }[]; timestamp?: unknown };
        const rows = new Map<string, number>();
        for (const r of b.data ?? []) {
          const price = Number(r.last);
          if (!Number.isFinite(price) || price <= 0) continue;
          if (typeof r.index === 'string') rows.set(r.index, price);
          if (typeof r.indexSymbol === 'string') rows.set(r.indexSymbol, price);
        }
        if (rows.size === 0) throw new Error('no index in the answer');
        this.nseHost = host;
        return { rows, at: nseTime(b.timestamp) ?? this.now() };
      } catch (e) {
        last = e;
        this.cookie = '';
      }
    }
    throw last;
  }

  private async warm(host: string, signal?: AbortSignal): Promise<void> {
    const timeout = AbortSignal.timeout(FETCH_MS);
    const res = await this.get(`${host}/`, { headers: { 'User-Agent': UA, Accept: 'text/html,*/*', 'Accept-Language': 'en-US,en;q=0.9' }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    await res.arrayBuffer().catch(() => undefined);
    const set = res.headers.getSetCookie?.() ?? [];
    this.cookie = set.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    this.cookieAt = this.now().getTime();
  }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "19-Dec-2026 15:30" or "19-Dec-2026 15:30:00", Indian time. */
export function nseTime(v: unknown): Date | undefined {
  const m = typeof v === 'string' ? /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(v.trim()) : null;
  if (!m) return undefined;
  const mo = MONTHS.indexOf(m[2]!.toLowerCase());
  if (mo < 0) return undefined;
  // India has no summer time: always 5 hours 30 minutes ahead.
  return new Date(Date.UTC(Number(m[3]), mo, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)) - 330 * 60_000);
}

/**
 * For the trial bot of the shared verification script only (tests/golden/play.ts): prices come from a small
 * file the script writes, {"nse:NIFTY 50": 23950}, so a chat can make a level break at a known second.
 * Everything else is the real bot. src/main.ts uses it only when the bot runs against the trial recorder.
 */
export class FileFeed implements PriceFeed {
  name = 'trial prices';
  constructor(
    private path: string,
    private now: () => Date = () => new Date(),
  ) {}
  async quote(symbol: string): Promise<Quote> {
    const all = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>;
    const price = Number(all[symbol]);
    if (!Number.isFinite(price) || price <= 0) throw new Error('no trial price');
    return { price, at: this.now() };
  }
}
