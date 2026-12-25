/**
 * The final press (S6-B6): which click or Enter the runner may not make by itself. Pure functions over a
 * description of the control and its form, read from the page by view.ts. Decided by code, not by a model
 * (choice 6): it will sometimes ask for a press that was harmless; it should never let a committing press through.
 */

/** What kind of field it is, as far as the press rules care. */
export type FieldKind = 'password' | 'card' | 'mail' | 'phone' | 'text' | 'choice' | 'check' | 'other';

/** One field of the form a control submits. */
export interface FieldDesc {
  kind: FieldKind;
  label: string;
  /** What is in it now. For a password the page's value is never read out: '' or a fixed mask. */
  value: string;
  /** Holds something (a ticked box, a chosen option other than the first, any typed text). */
  filled: boolean;
  /** Filled by the runner (or the app) in this errand: the element was typed in, or it holds a text the errand typed. */
  byErrand: boolean;
  /** Shows on the page. A field that does not show counts as something the page sends by itself. Shows when not given. */
  visible?: boolean;
  /** Filled by the app with what he handed over (a captcha's letters, a code): not counted against the sign-in pass (B3). */
  handOver?: boolean;
}

/** A control the runner wants to press (or the field it wants to press Enter in), as read from the page. */
export interface ControlDesc {
  /** Its words: the visible text first, then the name for screen readers, value, name, title and label, as found. */
  words: string[];
  /** Pressing it sends a form as the page's markup says: a submit button, an image input, a button with no type in a form, or Enter in a form's field. */
  submits: boolean;
  /** How that form is sent ("get" or "post"); "get" when not given, as HTML has it. */
  method?: string;
  /** The fields of that form (empty when it sends none). */
  fields: FieldDesc[];
  /** Hidden values the form sends besides its fields (inputs of type hidden). */
  hidden?: number;
  /** For a link: the path and query of the address it goes to. */
  link?: string;
}

/** Why a press needs his approval. */
export type FinalReason = 'words' | 'form';

/**
 * Characters a person does not see (zero-width, joiners, soft hyphen, direction marks, variation selectors, the
 * byte-order mark): taken out before words are matched or secrets are looked for.
 */
export const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;

/** Latin look-alikes from other scripts (Cyrillic, Greek), as they are read. */
const LOOKALIKE: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', к: 'k', м: 'm', т: 't', н: 'h', в: 'b', ԁ: 'd', ӏ: 'l', ԛ: 'q', ԝ: 'w', ү: 'y', һ: 'h',
  α: 'a', ο: 'o', ρ: 'p', τ: 't', υ: 'u', ν: 'v', κ: 'k', ε: 'e', ι: 'i', β: 'b', χ: 'x', γ: 'y',
};
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKE).join('')}]`, 'g');

/** Words as he would read them: wide and compatibility forms folded (NFKC), invisible characters out, look-alikes read as Latin, lower case. */
export function plainWords(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE, '').toLowerCase().replace(LOOKALIKE_RE, (c) => LOOKALIKE[c] ?? c);
}

/**
 * The committing words (S6-B6 a), English and Hinglish. Whole words only ("Postcode" passes), with "re", "pre" or
 * "auto" in front (reorder, prepay, autopay), and with the usual endings (booking, payment, confirmation, ordered).
 */
const WORDS = [
  'submit', 'send', 'book', 'reserve', 'pay', 'buy', 'purchase', 'order', 'checkout', 'check out', 'confirm', 'complete',
  'finish', 'apply', 'register', 'sign up', 'signup', 'create account', 'create an account', 'create my account', 'subscribe',
  'unsubscribe', 'cancel', 'delete', 'remove', 'transfer', 'donate', 'post', 'publish', 'place order', 'proceed to pay', 'enroll', 'enrol',
  // Forms the endings below do not make.
  'reservation', 'subscription', 'registration', 'cancellation', 'deletion', 'removal', 'donation', 'purchasing', 'applied', 'submission',
];
const ENDINGS = '(?:s|es|ed|d|ing|ment|ments|ation|ations|led|ling|ted|ting|red|ring|lation)?';
const WORD_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:re|pre|auto)?-?(${WORDS.map((w) => w.replace(/ /g, '[\\s_-]*')).join('|')})${ENDINGS}(?![\\p{L}\\p{N}])`, 'giu');
/** Hinglish words in Latin letters ("paisa bhejo", "jama karo"); the English stems above already catch "book karo", "pay karo". */
const HINGLISH_RE = /(?<![\p{L}\p{N}])(bhej(?:o|a|e|i|na|iye|ein|en|enge|ega|unga)?|jama|radd)(?![\p{L}\p{N}])/giu;

/** Hindi words, matched anywhere (no word edges in the script for a simple pattern). */
const HINDI = ['बुक', 'भुगतान', 'जमा', 'ऑर्डर', 'आर्डर', 'पुष्टि', 'रद्द', 'खरीद', 'भेज', 'सबमिट', 'पंजीकरण', 'रजिस्टर', 'सदस्यता', 'हटा'].map(plainWords);

/**
 * Controls that hold a committing word but commit nothing, when they send no form: the bare "Cancel" or "Close"
 * of a box, filter and sort controls, a cookie banner's own buttons. Only these phrasings pass.
 */
const HARMLESS = [
  /^(cancel|close|x|×|✕|✖)$/,
  /^(apply|remove|clear|reset)( all)? filters?$/,
  /^filters? \(\d+\)$/,
  /^remove ?: ?\S/,
  /^sort\b/,
  /\bcookies?\b/,
  /^(confirm|save) (my )?(choices|preferences)$/,
];

/**
 * The committing words found in one piece of text, in order. `strict` (the press sends a form, or the text is a
 * link's address): the harmless phrasings do not pass.
 */
export function commitWords(text: string, strict = false): string[] {
  const t = plainWords(text).replace(/\s+/g, ' ').trim();
  if (!t) return [];
  if (!strict && HARMLESS.some((r) => r.test(t))) return [];
  const out: string[] = [];
  for (const m of t.matchAll(WORD_RE)) out.push(m[1]!.replace(/[\s_-]+/g, ' '));
  for (const m of t.matchAll(HINGLISH_RE)) out.push(m[1]!);
  for (const h of HINDI) if (t.includes(h)) out.push(h);
  return out;
}

/** The words of a link's path and query ("/subscription/cancel?confirm=1" reads "subscription cancel confirm 1"). */
export function addressWords(pathAndQuery: string): string {
  let t = pathAndQuery;
  try {
    t = decodeURIComponent(t.replace(/\+/g, ' '));
  } catch {
    // a broken escape: read as it is
  }
  return t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Kinds that make any form sensitive by themselves when filled (S6-B6 b): a filled password or card field. */
const SENSITIVE: ReadonlySet<FieldKind> = new Set(['password', 'card']);

/**
 * A plain look-up (S6-B6 b): a form sent by GET with no filled password or card field, or a form sent by POST
 * with exactly one visible field and nothing else (no hidden value, nothing the page filled in itself). A filled
 * password or card field makes a one-field POST form need approval too (a sign-in has its own rule, signInPress).
 */
export function plainLookUp(c: Pick<ControlDesc, 'method' | 'fields' | 'hidden'>): boolean {
  if (c.fields.some((f) => f.filled && SENSITIVE.has(f.kind))) return false;
  const method = (c.method ?? 'get').toLowerCase();
  if (method === 'get') return true;
  if (c.fields.length !== 1 || (c.hidden ?? 0) > 0) return false;
  const f = c.fields[0]!;
  return f.visible !== false && !(f.filled && !f.byErrand);
}

/** The verdict on one press. `reasons` is empty when it may be made. */
export function finalPress(c: ControlDesc): { final: boolean; reasons: FinalReason[]; matched: string[] } {
  const strict = c.submits;
  const found = c.words.flatMap((w) => commitWords(w, strict));
  if (c.link) found.push(...commitWords(addressWords(c.link), true));
  const matched = [...new Set(found)];
  const reasons: FinalReason[] = [];
  if (matched.length) reasons.push('words');
  if (c.submits && !plainLookUp(c)) reasons.push('form');
  return { final: reasons.length > 0, reasons, matched };
}

/**
 * The one sign-in press that passes without a card (milestone 3, S6-V7): the app typed a saved password into
 * the only password field of this form, at most one other field is filled (the user name), and the words on the
 * control commit nothing but a plain "submit", "continue" or "next".
 */
export function signInPress(c: ControlDesc, secretTypedHere: boolean): boolean {
  if (!secretTypedHere) return false;
  const passwords = c.fields.filter((f) => f.kind === 'password');
  if (passwords.length !== 1 || !passwords[0]!.filled) return false;
  // The user name may be filled, and what he handed over himself (a captcha on the sign-in form, B3); nothing else.
  const others = c.fields.filter((f) => f.kind !== 'password' && f.filled && f.kind !== 'check' && !f.handOver);
  if (others.length > 1) return false;
  const matched = [...new Set(c.words.flatMap((w) => commitWords(w, true)))];
  return matched.every((w) => w === 'submit');
}

/**
 * The first step of a site that asks for the user name first (milestone 3, S6-V6 and S6-V7): the app typed the saved
 * user name into this form, the form has no password field, the user name is the only filled field, and the words on
 * the control commit nothing but a plain "submit", "continue" or "next". Passes once, like signInPress.
 */
export function userStepPress(c: ControlDesc, userTypedHere: boolean): boolean {
  if (!userTypedHere) return false;
  if (c.fields.some((f) => f.kind === 'password' || f.kind === 'card')) return false;
  const filled = c.fields.filter((f) => f.filled && f.kind !== 'check');
  if (filled.length !== 1 || !filled[0]!.byErrand) return false;
  const matched = [...new Set(c.words.flatMap((w) => commitWords(w, true)))];
  return matched.every((w) => w === 'submit');
}

/**
 * The kind of a field from what the page says about it (S6-B6 b). `type` is the input's type, `hints` its
 * autocomplete, name, id, label and placeholder.
 */
export function fieldKind(tag: string, type: string, hints: string): FieldKind {
  const t = type.toLowerCase();
  const h = hints.toLowerCase();
  if (tag === 'select') return 'choice';
  if (t === 'checkbox' || t === 'radio') return 'check';
  if (t === 'password' || /current-password|new-password/.test(h)) return 'password';
  if (/\bcc-|card.?number|cardnumber|credit.?card|debit.?card|\bcvv\b|\bcvc\b|\bcsc\b|security code|expiry|exp-date|card/.test(h)) return 'card';
  if (t === 'email' || /e-?mail/.test(h)) return 'mail';
  if (t === 'tel' || /\btel\b|phone|mobile|\bcell\b/.test(h)) return 'phone';
  if (tag === 'textarea' || ['', 'text', 'search', 'url', 'number', 'date', 'datetime-local', 'month', 'week', 'time'].includes(t)) return 'text';
  return 'other';
}

/** A field's value as the approval card may show it: a password as dots, a long value cut at 60 characters. */
export function shownValue(f: Pick<FieldDesc, 'kind' | 'value' | 'filled'>): string {
  if (f.kind === 'password') return f.filled ? '••••••••' : '';
  return f.value.length > 60 ? `${f.value.slice(0, 60)}…` : f.value;
}
