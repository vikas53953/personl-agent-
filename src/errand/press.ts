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
  /** Filled by the runner (or the app) in this errand, by `type`, `choose` or a click on a box. */
  byErrand: boolean;
}

/** A control the runner wants to press (or the field it wants to press Enter in), as read from the page. */
export interface ControlDesc {
  /** Its text, value, name, title, aria-label and label, as found. */
  words: string[];
  /** Pressing it submits a form: a submit button, an image input, a button with no type inside a form, or Enter in a form's field. */
  submits: boolean;
  /** The fields of that form (empty when it submits none). */
  fields: FieldDesc[];
}

/** Why a press needs his approval. */
export type FinalReason = 'words' | 'form';

/**
 * The committing words (S6-B6 a), English, Hindi and Hinglish. A word matches at the start of a word and may go on
 * ("booking", "payment", "confirmation"), so the list asks too often rather than too seldom.
 */
const WORDS = [
  'submit', 'send', 'book', 'reserve', 'pay', 'buy', 'purchase', 'order', 'checkout', 'check out', 'confirm', 'complete',
  'finish', 'apply', 'register', 'sign up', 'signup', 'create account', 'create an account', 'create my account', 'subscribe',
  'unsubscribe', 'cancel', 'delete', 'remove', 'transfer', 'donate', 'post', 'publish', 'accept', 'agree', 'place order',
  'proceed to pay', 'enroll', 'enrol',
  // Hinglish (in Latin letters): the English stems above already catch "book karo", "pay karo", "order karo".
  'bhej', 'jama', 'radd',
];
const WORD_RE = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${WORDS.map((w) => w.replace(/ /g, '[\\s_-]*')).join('|')})`, 'iu');

/** Hindi words, matched anywhere (no word edges in the script for a simple pattern). */
const HINDI = ['बुक', 'भुगतान', 'जमा', 'ऑर्डर', 'आर्डर', 'पुष्टि', 'रद्द', 'खरीद', 'भेज', 'सबमिट', 'पंजीकरण', 'रजिस्टर', 'सदस्यता', 'हटा', 'स्वीकार'];

/**
 * Plain controls that hold a committing word but commit nothing: the "Cancel" that closes a box, and filters on a
 * list of results. Only these exact phrasings pass.
 */
const HARMLESS = [/^(cancel|x|×|✕)$/i, /^(apply|remove|clear)\s+(all\s+)?filters?$/i, /^filters?\s*\(\d+\)$/i];

/** The committing words found in one piece of text, in order. */
export function commitWords(text: string): string[] {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return [];
  if (HARMLESS.some((r) => r.test(t))) return [];
  const out: string[] = [];
  const re = new RegExp(WORD_RE.source, 'giu');
  for (const m of t.matchAll(re)) out.push(m[1]!.toLowerCase().replace(/[\s_-]+/g, ' '));
  for (const h of HINDI) if (t.includes(h)) out.push(h);
  return out;
}

/** Kinds that make a form sensitive by themselves when filled (S6-B6 b). */
const SENSITIVE: ReadonlySet<FieldKind> = new Set(['password', 'card', 'mail', 'phone']);

/** The verdict on one press. `reasons` is empty when it may be made. */
export function finalPress(c: ControlDesc): { final: boolean; reasons: FinalReason[]; matched: string[] } {
  const matched = [...new Set(c.words.flatMap(commitWords))];
  const reasons: FinalReason[] = [];
  if (matched.length) reasons.push('words');
  if (c.submits) {
    const byErrand = c.fields.filter((f) => f.byErrand && f.filled).length;
    const sensitive = c.fields.some((f) => f.filled && SENSITIVE.has(f.kind));
    if (byErrand >= 2 || sensitive) reasons.push('form');
  }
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
  const others = c.fields.filter((f) => f.kind !== 'password' && f.filled && f.kind !== 'check');
  if (others.length > 1) return false;
  const matched = [...new Set(c.words.flatMap(commitWords))];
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
