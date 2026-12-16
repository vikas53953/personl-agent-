import { hostRefused, isIP } from './guard.js';

/**
 * Sprint 6, milestone 3 (S6-V1, S6-V6, S6-V7): site names, pure.
 *
 * - siteName: the name a saved login is kept under. The lower-case host with "www." and a trailing dot dropped, at
 *   least two labels, not an address, not a name of his network, and not a bare public or shared-hosting ending
 *   (a login for "github.io" or "co.in" would fit every site under it). Choice 17: a login belongs to that exact name.
 * - baseSite: the site an errand is tied to after a login (S6-V7): the last two labels; the last three when the
 *   second-level label is one of the usual ones under a two-letter country ending ("irctc.co.in"); and under a
 *   shared-hosting ending, one label more than the ending, since each sub-site there is someone else's site.
 */

/** Second-level labels under a two-letter country ending that are endings themselves ("co.in", "gov.uk", "nic.in"). */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu', 'nic', 'res', 'gen', 'ind', 'firm', 'ltd', 'plc', 'me', 'info', 'biz', 'mil', 'int', 'or', 'ne', 'go', 'gob', 'nom', 'sch', 'nhs', 'police', 'mod', 'govt', 'web']);

/**
 * Shared endings whose own sub-names are endings again (a service, a region: "s3.ap-south-1.amazonaws.com"): the
 * list cannot tell where the owner's label is, so a host under them is tied to itself exactly (fail closed).
 */
const EXACT_UNDER: readonly string[] = ['amazonaws.com', 'cloudapp.azure.com', 'cloudapp.net', 'appspot.com'];

/** Endings under which every sub-site is its own site (shared hosting). A short built-in list, not the whole public list. */
export const SHARED_SUFFIXES: readonly string[] = [
  'github.io', 'gitlab.io', 'blogspot.com', 'web.app', 'firebaseapp.com', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev',
  'herokuapp.com', 'azurewebsites.net', 'cloudfront.net', 'amazonaws.com', 'appspot.com', 'cloudapp.azure.com', 'cloudapp.net', 'glitch.me', 'repl.co', 'onrender.com', 'fly.dev',
];

/** Lower case, no trailing dot. */
function plain(host: string): string {
  return host.trim().toLowerCase().replace(/\.+$/, '');
}

/** The ending a shared-hosting name sits under, or undefined. */
function sharedEnding(h: string): string | undefined {
  return SHARED_SUFFIXES.filter((s) => h === s || h.endsWith(`.${s}`)).sort((a, b) => b.length - a.length)[0];
}

/** True for a name that is only an ending: one label, a country's second level ("co.in"), or a shared-hosting ending. */
export function bareSuffix(host: string): boolean {
  const h = plain(host).replace(/^www\./, '');
  const labels = h.split('.').filter(Boolean);
  if (labels.length < 2) return true;
  if (SHARED_SUFFIXES.includes(h)) return true;
  if (labels.length === 2 && labels[1]!.length === 2 && SECOND_LEVEL.has(labels[0]!)) return true;
  return false;
}

/** The base name of a host, for the tie of an errand (S6-V7). An address is its own base. */
export function baseSite(host: string): string {
  const h = plain(host);
  if (isIP(h) || h.startsWith('[')) return h;
  const labels = h.split('.').filter(Boolean);
  if (EXACT_UNDER.some((e) => h === e || h.endsWith(`.${e}`))) return h;
  const shared = sharedEnding(h);
  if (shared) {
    const n = shared.split('.').length;
    return labels.slice(-(Math.min(labels.length, n + 1))).join('.');
  }
  if (labels.length >= 3 && labels.at(-1)!.length === 2) {
    if (SECOND_LEVEL.has(labels.at(-2)!)) return labels.slice(-3).join('.');
    // A short second-level label under a country ending that the list does not know ("x.ab.cd") may be an ending
    // itself: the exact host, not a guess one level too wide (fail closed, A5).
    if (labels.at(-2)!.length <= 3) return h;
  }
  return labels.slice(-2).join('.');
}

/**
 * The name a login is saved under, from what he typed or from a page's address: "https://www.Shop.example/x" and
 * "shop.example" both give "shop.example". Undefined when it cannot be one (see above).
 */
export function siteName(input: string): string | undefined {
  const raw = String(input ?? '').trim();
  if (!raw || raw.length > 300 || /\s/.test(raw)) return undefined;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  if (u.username || u.password) return undefined;
  const h = plain(u.hostname).replace(/^www\./, '');
  if (!h || h.length > 253 || isIP(h) || h.startsWith('[')) return undefined;
  if (!/^[a-z0-9.-]+$/.test(h) || h.split('.').some((l) => !l || l.length > 63 || l.startsWith('-') || l.endsWith('-'))) return undefined;
  if (hostRefused(h) || bareSuffix(h)) return undefined;
  return h;
}

/** The exact site of a page for a saved login (S6-V6): https only, its host with "www." dropped; undefined otherwise. */
export function loginSiteOf(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  // https on its usual port only (A3): another port of the same host is another program.
  if (u.protocol !== 'https:' || u.port !== '') return undefined;
  return siteName(u.href);
}
