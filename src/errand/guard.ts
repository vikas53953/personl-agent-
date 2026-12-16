import { baseSite } from './site.js';
import { lookup } from 'node:dns/promises';

/**
 * The errand's guard (S6-B2): which addresses the errand browser may reach. Pure functions first, then the
 * small stateful `Guard` the session asks for every request the browser makes (through the browser's own
 * request interception, see session.ts).
 *
 * The rule in one line: only http and https, only the public internet, never this PC or his network.
 */

/** Why a request was refused. The words are for the runner and the audit log; none of them holds typed text. */
export type Refusal = 'scheme' | 'network' | 'userinfo' | 'sending' | 'tied' | 'lookup' | 'bad' | 'secret';

export const REFUSED: Record<Refusal, string> = {
  scheme: 'refused: only http and https addresses are opened',
  network: 'refused: that address is on his own network',
  userinfo: 'refused: an address with a name and password in it is not opened',
  sending: 'refused: a request that sends data needs his approval',
  tied: 'refused: this errand is tied to one site',
  lookup: 'refused: that name could not be looked up',
  bad: 'refused: that is not an address',
  secret: 'refused: that address carries a saved password or code to another site',
};

export type Verdict = { ok: true } | { ok: false; why: Refusal };

const OK: Verdict = { ok: true };
const no = (why: Refusal): Verdict => ({ ok: false, why });

/** Names that are his PC or his own network, whatever they resolve to. */
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.intranet', '.localdomain', '.home.arpa', '.arpa'];

/**
 * The IPv4 ranges that are never reached: this network, private, carrier-grade NAT, loopback, link-local
 * (the cloud metadata address 169.254.169.254 among them), IETF and documentation blocks, benchmarking,
 * multicast, reserved and broadcast. And one cloud metadata address that sits in public space (Azure's wire server).
 */
const V4_BLOCKS: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['168.63.129.16', 32],
];

function v4Number(ip: string): number | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) return undefined;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;
    const v = Number(p);
    if (v > 255) return undefined;
    n = n * 256 + v;
  }
  return n;
}

const V4_RANGES = V4_BLOCKS.map(([base, bits]) => {
  const b = v4Number(base)!;
  const size = 2 ** (32 - bits);
  return { from: b, to: b + size - 1 };
});

/** True when a dotted IPv4 address is in a range the errand never reaches. A string that is not one counts as refused. */
export function v4Refused(ip: string): boolean {
  const n = v4Number(ip);
  if (n === undefined) return true;
  return V4_RANGES.some((r) => n >= r.from && n <= r.to);
}

/** The eight 16-bit groups of an IPv6 address (an IPv4 tail is turned into two groups). Undefined when it is not one. */
export function v6Groups(ip: string): number[] | undefined {
  let s = ip.toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const tail: number[] = [];
  const lastColon = s.lastIndexOf(':');
  if (lastColon < 0) return undefined;
  if (s.includes('.', lastColon)) {
    const v4 = v4Number(s.slice(lastColon + 1));
    if (v4 === undefined) return undefined;
    tail.push(Math.floor(v4 / 65536), v4 % 65536);
    s = s.slice(0, lastColon + 1);
    if (!s.endsWith('::')) s = s.slice(0, -1);
  }
  const halves = s.split('::');
  if (halves.length > 2) return undefined;
  const read = (h: string): number[] | undefined => {
    if (h === '') return [];
    const out: number[] = [];
    for (const g of h.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return undefined;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = read(halves[0]!);
  const back = halves.length === 2 ? read(halves[1]!) : [];
  if (!head || !back) return undefined;
  const want = 8 - tail.length;
  if (halves.length === 2) {
    const fill = want - head.length - back.length;
    if (fill < 1) return undefined;
    return [...head, ...Array<number>(fill).fill(0), ...back, ...tail];
  }
  return head.length === want ? [...head, ...tail] : undefined;
}

/**
 * True when an IPv6 address is one the errand never reaches: unspecified, loopback, IPv4-mapped or -compatible
 * (judged by the IPv4 address inside), NAT64 and 6to4 (judged the same way), Teredo, discard, documentation,
 * unique-local (cloud metadata fd00:ec2::254 among them), site-local, link-local and multicast.
 * A string that is not an IPv6 address counts as refused.
 */
export function v6Refused(ip: string): boolean {
  const g = v6Groups(ip);
  if (!g) return true;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  // ::/96 (unspecified, loopback, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped): the IPv4 inside decides, and :: and ::1 are refused.
  if (zeros(5) && (g[5] === 0 || g[5] === 0xffff)) {
    if (g[5] === 0 && g[6] === 0) return true; // ::, ::1 and the rest of ::/112
    return v4Refused(v4(g[6]!, g[7]!));
  }
  // ::ffff:0:0:0/96 (IPv4-translated) as well.
  if (zeros(4) && g[4] === 0xffff && g[5] === 0) return v4Refused(v4(g[6]!, g[7]!));
  // NAT64 64:ff9b::/96 and the local-use 64:ff9b:1::/48: refused whole (a local translator is his network's).
  if (g[0] === 0x64 && g[1] === 0xff9b) return true;
  // 6to4 2002::/16 carries an IPv4 address in groups 1 and 2.
  if (g[0] === 0x2002) return v4Refused(v4(g[1]!, g[2]!));
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard
  const top = g[0]!;
  if ((top & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((top & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((top & 0xffc0) === 0xfec0) return true; // site-local fec0::/10
  if ((top & 0xff00) === 0xff00) return true; // multicast
  // Only global unicast (2000::/3) is reached at all.
  return (top & 0xe000) !== 0x2000;
}

/** 4 or 6 for an IP address, 0 for anything else. (Not node:net's isIP: no source file of the app loads node:net, law 2's scan.) */
export function isIP(s: string): 0 | 4 | 6 {
  if (v4Number(s) !== undefined) return 4;
  if (s.includes(':') && v6Groups(s) !== undefined) return 6;
  return 0;
}

/** True when an IP address (either family, IPv6 with or without brackets) is never reached. Anything that is not an IP is refused. */
export function addressRefused(ip: string): boolean {
  const bare = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
  const fam = isIP(bare.split('%')[0]!);
  if (fam === 4) return v4Refused(bare);
  if (fam === 6) return v6Refused(bare);
  return true;
}

/**
 * Judges a host name as the browser's address parser leaves it (lower case, punycode, IPv4 written in any base
 * already turned into dotted form). An IP is judged by its range; a name by its shape: localhost, a name with no dot
 * and the local suffixes are refused. A name that passes still has to pass the look-up.
 */
export function hostRefused(hostname: string): boolean {
  let h = hostname.toLowerCase();
  if (h.startsWith('[')) return addressRefused(h);
  while (h.endsWith('.')) h = h.slice(0, -1);
  if (!h) return true;
  if (isIP(h)) return addressRefused(h);
  // A last label that is all digits (or hex) is an IP the parser did not take: never a name.
  const last = h.slice(h.lastIndexOf('.') + 1);
  if (/^(0x[0-9a-f]*|\d+)$/.test(last)) return true;
  if (h === 'localhost' || !h.includes('.')) return true;
  return LOCAL_SUFFIXES.some((s) => h.endsWith(s));
}

/** Parses an address as the browser would. Undefined when it is no address at all. */
export function parseAddress(address: string): URL | undefined {
  try {
    return new URL(address);
  } catch {
    return undefined;
  }
}

/**
 * The first check every address gets, with no look-up: the scheme, a name and password in it, and the host.
 * `about:blank` passes (the empty page); every other non-web scheme is refused.
 */
export function checkAddress(address: string): Verdict {
  const u = parseAddress(address);
  if (!u) return no('bad');
  if (u.href === 'about:blank') return OK;
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return no('scheme');
  if (u.username || u.password) return no('userinfo');
  if (hostRefused(u.hostname)) return no('network');
  return OK;
}

/** The host with no trailing dot, lower case. */
export function plainHost(u: URL): string {
  return u.hostname.toLowerCase().replace(/\.+$/, '');
}

/** True when `host` is `site` or one of its sub-sites (ends with a dot and the site). */
export function onSite(host: string, site: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, '');
  const s = site.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '');
  return h === s || h.endsWith(`.${s}`);
}

function withoutFragment(url: string): string {
  const u = parseAddress(url);
  if (!u) return url;
  u.hash = '';
  return u.href;
}

/** Looks up every address of a name. Injected in tests, so they need no network. */
export type Resolver = (host: string) => Promise<string[]>;

export const systemResolver: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Methods that only read. Everything else sends data. */
const READING = new Set(['GET', 'HEAD']);

/** One request the browser wants to make, as the session tells it. */
export interface Asked {
  url: string;
  method: string;
  /** A document for the page itself (the main frame of a tab), not a frame inside it or a resource. */
  topLevel: boolean;
  /** Made by the page in view itself (its main frame: its document, a fetch of its script), not a frame or a worker. */
  fromPage?: boolean;
}

/**
 * The stateful part: one per errand. Looks each name up once (S6-B2), keeps the site the errand is tied to
 * (milestone 3), and the short window in which a page may send data after a press that was allowed to send (S6-B6 c).
 */
export class Guard {
  private readonly looked = new Map<string, Promise<Verdict>>();
  private site: string | undefined;
  private sendingUntil = 0;
  /** The one sending a press that passed rule (b) may make: that form, to its own address, by its own method. */
  private one: { url: string; method: string } | undefined;
  /** The sign-in press after a saved login (B1): one sending of the page itself to its own site, by any address. */
  private oneSite: string | undefined;

  constructor(
    private readonly resolve: Resolver = systemResolver,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Ties the errand to one site: from now on every page-level address elsewhere is refused. The site is the base name
   * of what is given (milestone 3, S6-V7: "login.irctc.co.in" ties to "irctc.co.in"; under a shared-hosting ending each
   * sub-site is its own site), and its sub-sites pass.
   */
  tieTo(site: string): void {
    this.site = baseSite(site.toLowerCase().replace(/\.+$/, '').replace(/^www\./, ''));
  }

  get tiedTo(): string | undefined {
    return this.site;
  }

  /** Opens the window in which the page may send data (a press he approved, S6-B6 c). */
  allowSending(ms: number): void {
    this.sendingUntil = this.now() + ms;
  }

  /**
   * Lets through exactly one request that sends data: the page-level sending of the form a press that passed rule
   * (b) sends, to its own address (`url`) by its own method. Used once, or closed by the next action.
   */
  allowOne(url: string, method: string): void {
    this.one = { url: withoutFragment(url), method: method.toUpperCase() };
  }

  /**
   * Milestone 3 (B1): lets through exactly one request that sends data from the page in view itself to `site` (that
   * site or one under it, https only): the sign-in a page's script sends by fetch, or its form. Used once, or closed
   * by the next action.
   */
  allowOneOnSite(site: string): void {
    this.oneSite = site;
  }

  /** Closes them again (the next action of the runner). */
  stopSending(): void {
    this.sendingUntil = 0;
    this.one = undefined;
    this.oneSite = undefined;
  }

  get sendingOpen(): boolean {
    return this.now() < this.sendingUntil;
  }

  /** The address check alone, with the look-up (for `open`, before anything reaches the browser). */
  async address(address: string, topLevel = true): Promise<Verdict> {
    const first = checkAddress(address);
    if (!first.ok) return first;
    const u = parseAddress(address)!;
    if (u.href === 'about:blank') return OK;
    if (topLevel && this.site && !onSite(plainHost(u), this.site)) return no('tied');
    const host = plainHost(u);
    if (isIP(host) || host.startsWith('[')) return OK; // judged by its range already
    let pending = this.looked.get(host);
    if (!pending) {
      // Looked up once per errand; the answer is kept (a name that changes its address later is caught at the response).
      pending = this.resolve(host).then(
        (all): Verdict => (all.length === 0 ? no('lookup') : all.some((a) => addressRefused(a)) ? no('network') : OK),
        (): Verdict => no('lookup'),
      );
      this.looked.set(host, pending);
    }
    return pending;
  }

  /** The full check of one request the browser wants to make. */
  async request(r: Asked): Promise<Verdict> {
    const v = await this.address(r.url, r.topLevel);
    if (!v.ok) return v;
    const method = r.method.toUpperCase();
    if (READING.has(method) || this.sendingOpen) return OK;
    const one = this.one;
    if (one && r.topLevel && method === one.method && withoutFragment(r.url) === one.url) {
      this.one = undefined;
      this.oneSite = undefined;
      return OK;
    }
    const site = this.oneSite;
    const u = parseAddress(r.url);
    if (site && r.fromPage && u && u.protocol === 'https:' && onSite(plainHost(u), site)) {
      this.oneSite = undefined;
      this.one = undefined;
      return OK;
    }
    return no('sending');
  }

  /** The address the browser really reached, read from the response. A refused one ends the errand. Empty means not from the network (cache, the app's own page). */
  static reached(ip: string | undefined): Verdict {
    if (!ip) return OK;
    return addressRefused(ip) ? no('network') : OK;
  }
}

/**
 * The browser's own resolver rules: the second wall, under the interception. They stop by name the local
 * names and every IP literal in a refused range, for everything the interception does not see
 * (WebSocket, a preconnect, a DNS prefetch). Measured with Chromium 158: the rules apply to IP literals as well as
 * names (http and WebSocket alike), an IPv6 literal is matched by a pattern with its square bracket ("[f*"),
 * and "::1" (no brackets) matches the loopback. A name that only resolves into his network is not stopped here;
 * the interception's look-up and the response check stop it.
 */
export function resolverRules(): string {
  const rules: string[] = ['localhost', '*.localhost', ...LOCAL_SUFFIXES.filter((s) => s !== '.localhost').map((s) => `*${s}`)];
  for (const a of [0, 10, 127]) rules.push(`${a}.*`);
  rules.push('169.254.*', '192.168.*', '192.0.0.*', '192.0.2.*', '198.18.*', '198.19.*', '198.51.100.*', '203.0.113.*', '168.63.129.16');
  for (let b = 16; b <= 31; b++) rules.push(`172.${b}.*`);
  for (let b = 64; b <= 127; b++) rules.push(`100.${b}.*`);
  for (let a = 224; a <= 255; a++) rules.push(`${a}.*`);
  rules.push('::1', '[::*', '[f*', '[64:ff9b:*', '[2001:db8:*', '[2001:0:*', '[100::*');
  return rules.map((r) => `MAP ${r} ~NOTFOUND`).join(', ');
}
