import { INVISIBLE } from './press.js';

/**
 * The hiding rules of a secret (S6-V8, law 7), on their own so the vault (src/vault.ts) can hide every saved password
 * in text it is given (mail at the errand address, Sprint 6 milestone 4) without the browser session.
 */

const safe = (f: () => string): string => {
  try {
    return f();
  } catch {
    return '';
  }
};

/** An address spelling read back: "+" as a space, every escape decoded (a broken one byte by byte). */
export function decodeLoose(t: string): string {
  return t.replace(/\+/g, ' ').replace(/(?:%[0-9a-fA-F]{2})+/g, (m) => {
    try {
      return decodeURIComponent(m);
    } catch {
      return m.replace(/%([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    }
  });
}

/** The spellings of one secret as a page or an address can show it. */
function spellings(s: string): string[] {
  const html = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const forms = new Set<string>([s, s.replace(INVISIBLE, ''), s.replace(/\s+/g, ' '), html, s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), encodeURIComponent(s), safe(() => encodeURI(s))]);
  // As a form puts it in an address (a space as "+"), as a path keeps it, as a query keeps it: only a spelling of the whole secret.
  for (const f of [new URLSearchParams({ x: s }).toString().slice(2), safe(() => new URL(`https://x.invalid/${s}`).pathname.slice(1)), safe(() => new URL(`https://x.invalid/?${s}`).search.slice(1))]) {
    if (f && (decodeLoose(f) === s || safe(() => decodeURIComponent(f)) === s)) forms.add(f);
  }
  for (const f of [...forms]) if (/%[0-9A-F]{2}/.test(f)) forms.add(f.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()));
  return [...forms].filter((f) => f.length > 0).sort((a, b) => b.length - a.length);
}

/** A secret reversed, in base64 (padded or not, also the address form) and in hex. */
function changedSpellings(p: string): string[] {
  const bytes = Buffer.from(p, 'utf8');
  const b64 = bytes.toString('base64');
  const forms = new Set([[...p].reverse().join(''), b64, b64.replace(/=+$/, ''), bytes.toString('base64url'), bytes.toString('hex'), bytes.toString('hex').toUpperCase()]);
  return [...forms].filter((f) => f.length >= 6 && f !== p).sort((a, b) => b.length - a.length);
}

/** The secret with white space, a line break or a sign between any of its characters ("T r 0 u b", "T-r-0-u-b"). */
function spacedPattern(p: string): RegExp {
  // Any run of signs that are no letter and no digit (A10): spaces, slashes, colons, quotes, anything.
  const gap = '[^\\p{L}\\p{N}]{0,8}?';
  return new RegExp([...p].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(gap), 'gu');
}

/**
 * Every registered secret replaced by `mark` ("[hidden]"): invisible characters are taken out of the text first,
 * and the secret is found as typed, HTML-encoded, and in every address spelling (escaped any way, "+" for a space).
 */
export function hideIn(text: string, secrets: readonly string[], mark = '[hidden]'): string {
  let out = text.replace(INVISIBLE, '');
  const list = [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return out;
  for (const s of list) for (const form of spellings(s)) out = out.split(form).join(mark);
  // Milestone 3: a page that mirrors a secret changed (reversed, base64, hex) or split by spaces, lines or signs
  // between its characters. Only for secrets of 6 characters or more, so short codes do not hide ordinary words.
  for (const s of list) {
    const p = s.replace(INVISIBLE, '');
    if ([...p].length < 6) continue;
    for (const form of changedSpellings(p)) out = out.split(form).join(mark);
    out = out.replace(spacedPattern(p), mark);
  }
  // An address spelling of its own (another escape of the same characters): each piece of text with an escape in it is read decoded.
  out = out.replace(/[^\s"'<>`]*(?:%[0-9a-fA-F]{2}|\+)[^\s"'<>`]*/g, (tok) => {
    const dec = decodeLoose(tok);
    if (dec === tok) return tok;
    let hid = dec;
    for (const s of list) {
      const p = s.replace(INVISIBLE, '');
      if (p) hid = hid.split(p).join(mark);
    }
    return hid === dec ? tok : hid;
  });
  return out;
}

