import { createHash, randomBytes } from 'node:crypto';

/**
 * Sprint 6, milestone 3 (S6-V2): the app's side of the secure page (docs/vault/index.html).
 *
 * For one request the app makes a one-time ECDH P-256 key pair; the private key stays in memory, not extractable,
 * and is dropped after one use or 10 minutes. The page's address carries the public key, the site and the request
 * id. On his phone the page makes a key pair of its own, derives the shared secret with ECDH, a key with HKDF-SHA-256
 * (salt: the request id, info: the site) and encrypts {site, user, password, request id} with AES-256-GCM (the
 * request id and the site are its extra data). The plaintext is padded to a fixed length so the block does not tell
 * how long the password is. The block goes back through Telegram as the Web App's data; only this side can open it.
 *
 * Signed requests (A8): the app signs "k|s|r" with its long-term ECDSA P-256 key (vault.signingKey) and adds the
 * signature to the address as `g`. The owner's own copy of the page (made by `npm run agent:login -- page`, from the
 * template docs/vault/index.html) carries the public half and refuses any request it cannot verify; the template
 * itself refuses every request.
 *
 * The page's script and this file are two writings of one protocol: a unit row runs the page's own functions under
 * Node against these, so they cannot drift.
 */

const subtle = globalThis.crypto.subtle;

export const PROTOCOL = 'jigri-vault-1';
/** The plaintext is always this many bytes: two for the length, the JSON, then zeros. */
export const PADDED = 2048;
/** How long a request holds. */
export const REQUEST_MS = 10 * 60_000;
/** The most Telegram carries back from the page (core.telegram.org/bots/webapps, sendData: up to 4096 bytes). */
export const DATA_MAX = 4096;

const enc = new TextEncoder();

export function b64u(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(s: string): Uint8Array<ArrayBuffer> | undefined {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) return undefined;
  const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const out = new Uint8Array(b.length);
  out.set(b);
  return out;
}

/** One open request: what the page's address carries, and the private key that opens its answer. */
export interface LoginRequest {
  /** 32 hex characters. */
  id: string;
  site: string;
  /** The page's address for this request. */
  url: string;
  privateKey: CryptoKey;
  /** The raw public key (65 bytes), base64url. */
  publicKey: string;
  expires: number;
}

/** The page's address: `{page}?k={public key}&s={site}&r={request id}`, and `&g={signature}` when signed. */
export function pageAddress(page: string, publicKey: string, site: string, id: string, signature?: string): string {
  const u = new URL(page);
  u.search = '';
  u.hash = '';
  u.searchParams.set('k', publicKey);
  u.searchParams.set('s', site);
  u.searchParams.set('r', id);
  if (signature) u.searchParams.set('g', signature);
  return u.href;
}

/** What the signature covers: "k|s|r", as the address carries them. */
export function signedText(publicKey: string, site: string, id: string): string {
  return `${publicKey}|${site}|${id}`;
}

/**
 * A new request for `site` on the page at `page` (AGENT_VAULT_PAGE), signed with `signKey` (the vault's long-term
 * ECDSA key) when given. An unsigned request is refused by every page; only tests make one.
 */
export async function newRequest(page: string, site: string, now = Date.now(), signKey?: CryptoKey): Promise<LoginRequest> {
  const pair = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])) as CryptoKeyPair;
  const publicKey = b64u(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
  const id = randomBytes(16).toString('hex');
  const sig = signKey ? b64u(new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signKey, enc.encode(signedText(publicKey, site, id))))) : undefined;
  return { id, site, url: pageAddress(page, publicKey, site, id, sig), privateKey: pair.privateKey, publicKey, expires: now + REQUEST_MS };
}

/** The line of the template that the owner's copy replaces with his public key. */
const KEY_LINE = /const SIGNING_KEY = '[^'\n]*';/;

const cspHash = (t: string) => `'sha256-${createHash('sha256').update(t, 'utf8').digest('base64')}'`;

/**
 * The page as a file (S6-V2, A8): the template with `publicKey` (base64url, 65 raw bytes) written in, and its
 * content policy's script and style hashes computed for the text that results. Without a key: the template with its
 * hashes made right (it refuses every request). Throws on a template that is not the page.
 */
export function buildPage(templateIn: string, publicKey?: string): string {
  // A checkout on Windows (core.autocrlf) gives the template CRLF line ends; a browser reads a script's text with LF,
  // so hashes made over CRLF never match and the page refuses everything. The page is built with LF only.
  const template = templateIn.replace(/\r\n?/g, '\n');
  if (!KEY_LINE.test(template)) throw new Error('not the page template');
  if (publicKey !== undefined && !/^[A-Za-z0-9_-]{87}$/.test(publicKey)) throw new Error('not a public key');
  const html = publicKey === undefined ? template : template.replace(KEY_LINE, `const SIGNING_KEY = '${publicKey}';`);
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1];
  if (script === undefined || style === undefined) throw new Error('not the page template');
  return html
    .replace(/script-src '[^']*'/, `script-src ${cspHash(script)}`)
    .replace(/style-src '[^']*'/, `style-src ${cspHash(style)}`);
}

/** The AES-GCM key both sides derive. */
async function sharedKey(privateKey: CryptoKey, otherPublic: CryptoKey, id: string, site: string): Promise<CryptoKey> {
  const bits = await subtle.deriveBits({ name: 'ECDH', public: otherPublic }, privateKey, 256);
  const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(id), info: enc.encode(`${PROTOCOL}|${site}`) }, hk, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}

/** The outer request id of a block, read without opening it (to find its request). */
export function blockRequest(data: string): string | undefined {
  if (typeof data !== 'string' || data.length > DATA_MAX) return undefined;
  try {
    const o = JSON.parse(data) as { v?: unknown; r?: unknown };
    return o && o.v === 1 && typeof o.r === 'string' && /^[0-9a-f]{32}$/.test(o.r) ? o.r : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Opens a block for `req`: the user name and the password, or undefined when it does not open (another key, a
 * changed byte, another request) or holds another site than the one asked for (`site: false`).
 */
export async function openBlock(req: Pick<LoginRequest, 'id' | 'site' | 'privateKey'>, data: string): Promise<{ user: string; password: string } | { site: false } | undefined> {
  try {
    if (typeof data !== 'string' || data.length > DATA_MAX) return undefined;
    const o = JSON.parse(data) as { v?: unknown; r?: unknown; e?: unknown; i?: unknown; c?: unknown };
    if (!o || o.v !== 1 || o.r !== req.id || typeof o.e !== 'string' || typeof o.i !== 'string' || typeof o.c !== 'string') return undefined;
    const e = unb64u(o.e);
    const iv = unb64u(o.i);
    const ct = unb64u(o.c);
    if (!e || e.length !== 65 || !iv || iv.length !== 12 || !ct || ct.length !== PADDED + 16) return undefined;
    const theirs = await subtle.importKey('raw', e, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const key = await sharedKey(req.privateKey, theirs, req.id, req.site);
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${PROTOCOL}|${req.id}|${req.site}`) }, key, ct));
    const len = (plain[0]! << 8) | plain[1]!;
    if (len < 2 || len > PADDED - 2) return undefined;
    const inner = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain.subarray(2, 2 + len))) as { s?: unknown; u?: unknown; p?: unknown; r?: unknown };
    plain.fill(0);
    if (inner.r !== req.id) return undefined;
    if (inner.s !== req.site) return { site: false };
    if (typeof inner.u !== 'string' || typeof inner.p !== 'string') return undefined;
    return { user: inner.u, password: inner.p };
  } catch {
    return undefined;
  }
}
