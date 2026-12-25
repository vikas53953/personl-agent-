/**
 * The page as the runner gets it (S6-B4) and the page side of every action. `pageAgent` runs inside the page,
 * in an isolated world of the app's own (the page's scripts cannot see it, and cannot change the built-ins it
 * uses). It is one self-contained function: it is sent to the page as its source text, so it may use nothing
 * from outside itself.
 *
 * Numbering covers the main frame, frames from the same site and open shadow roots. A frame from another site is
 * named, but nothing in it is numbered (the app cannot reach into it).
 *
 * What the page hands back is not cut to its final length here: the session hides the registered secrets first
 * and cuts after, so a cut never leaves a piece of a secret behind (the caps here are far above the session's).
 */

/** One numbered thing on the page, as `look` lists it. */
export interface Item {
  n: number;
  kind: 'link' | 'button' | 'field' | 'choice' | 'checkbox' | 'radio';
  label: string;
  /** A field's content (never a password's: that is only "filled" or "empty"), a choice's chosen option, a box's state. */
  value?: string;
  /** The options of a choice, first 20. */
  options?: string[];
  /** The input's type, for a field. */
  type?: string;
  disabled?: boolean;
  /** Where a link goes (host and path only). */
  to?: string;
}

export interface Snapshot {
  url: string;
  title: string;
  text: string;
  items: Item[];
  /** Hosts of frames from another site (named, not operable). */
  foreign: string[];
  /** How many operable things were left out past the cap. */
  more: number;
  /** Things to operate above the screen, not numbered (the numbering starts at what is on screen). */
  above: number;
  /** Things to operate on or below the screen skipped because the runner scrolled past them (`skip`). */
  skipped: number;
  /** The page is scrolled down: the text starts at what is on screen. */
  scrolled: boolean;
  /** The text was longer than the page side's own cap. */
  textCut: boolean;
  /** This numbering's generation: every later call on a number names it, and is refused for another. */
  gen: number;
}

/** The fields of a form, raw, as the page holds them. A password's value never leaves the page. */
export interface RawField {
  tag: string;
  type: string;
  hints: string;
  label: string;
  value: string;
  filled: boolean;
  /** The element was typed in by the errand (the session adds: or it holds a text the errand typed). */
  byErrand: boolean;
  visible: boolean;
  /** Filled by the app with what he handed over (a code, a captcha's letters, S6-E6): not counted against the sign-in pass (B3). */
  handOver?: boolean;
}

export interface RawControl {
  tag: string;
  kind: string;
  /** What the control shows (its visible text), and its name for screen readers. */
  shown: string;
  name: string;
  /** Every word on it (the control the press activates, and the numbered element). */
  words: string[];
  submits: boolean;
  /** How the form is sent and where (the button's formmethod and formaction when it has them). */
  method: string;
  action: string;
  /** Inputs of type hidden in that form. */
  hidden: number;
  fields: RawField[];
  /** Fields elsewhere on the page with something in them (for the card: what the errand filled outside a form). */
  others: RawField[];
  /** For a link: the path and query of where it goes. */
  link?: string;
  /** The press lands on a real check box or round button (its click only ticks it). */
  realBox: boolean;
  /** The app typed a saved password into this form (milestone 3). */
  secretForm: boolean;
  /** The app typed a saved user name into this form, on a page that asks for the user name first (milestone 3). */
  userForm: boolean;
  /** For Enter: the element is a field one can type in. */
  typable: boolean;
  /** A stable description to compare later (pressApproved): the control, where its form goes, how, every value. */
  key: string;
}

/** What `aim` gives: where to click, and what a click there activates. */
export interface Aim {
  x: number;
  y: number;
  ctl: RawControl;
  /** The click lands on (activates) another element than the numbered one (for the click into a field). */
  other: boolean;
}

/** The most items `look` numbers. */
export const ITEMS_MAX = 200;

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Runs in the page. `op` says what to do; returns plain data only. Kept free of anything outside itself.
 */
export function pageAgent(op: string, arg: any): any {
  const G = globalThis as any;
  const S = (G.__jigri ||= { items: [] as any[], filled: new WeakSet(), secretForms: new WeakSet(), userForms: new WeakSet(), gen: 0 });
  S.userForms ||= new WeakSet();
  S.handed ||= new WeakSet();
  const ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'combobox', 'textbox', 'searchbox']);
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'TITLE']);
  const DATES = new Set(['date', 'time', 'month', 'week', 'datetime-local']);
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
  // One line: every run of white space (newlines too) is one space.
  const norm = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const tagOf = (el: Element) => el.tagName.toLowerCase();
  const typeOf = (el: Element) => (tagOf(el) === 'input' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : '');
  const isPassword = (el: Element) => tagOf(el) === 'input' && typeOf(el) === 'password';
  const isRealBox = (el: Element) => tagOf(el) === 'input' && (typeOf(el) === 'checkbox' || typeOf(el) === 'radio');
  const parentOf = (n: Node): Element | null => {
    const p = n.parentNode;
    if (!p) return null;
    if (p.nodeType === 11) return ((p as ShadowRoot).host as Element) ?? null;
    return p.nodeType === 1 ? (p as Element) : null;
  };
  const sameDoc = (f: Element): Document | null => {
    try {
      return (f as HTMLIFrameElement).contentDocument;
    } catch {
      return null;
    }
  };
  const hostOf = (u: string) => {
    try {
      const x = new URL(u, document.baseURI);
      return x.host + x.pathname;
    } catch {
      return '';
    }
  };
  const textOf = (el: Element) => norm((el as HTMLElement).innerText ?? el.textContent);
  // A label's own words, without the controls inside it (a list's options, a field's text).
  const labelText = (l: Element): string => {
    let s = '';
    const rec = (n: Node) => {
      for (const c of [...n.childNodes]) {
        if (c.nodeType === 3) s += c.nodeValue;
        else if (c.nodeType === 1) {
          if (/^(INPUT|SELECT|TEXTAREA|BUTTON|OPTION|DATALIST|SCRIPT|STYLE|TEMPLATE)$/.test((c as Element).tagName)) {
            s += ' ';
            continue;
          }
          rec(c);
        }
      }
    };
    rec(l);
    return norm(s);
  };
  const labelsOf = (el: Element): string => {
    const doc = el.ownerDocument;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by
        .split(/\s+/)
        .map((id) => doc.getElementById(id))
        .filter(Boolean)
        .map((x) => labelText(x as Element))
        .join(' ');
      if (norm(t)) return norm(t);
    }
    const ls = (el as any).labels as NodeListOf<HTMLLabelElement> | undefined;
    if (ls && ls.length) return norm([...ls].map((l) => labelText(l)).join(' '));
    return '';
  };
  const clickable = (el: Element): boolean => {
    const tag = el.tagName;
    if (tag === 'BODY' || tag === 'HTML') return false;
    if (el.hasAttribute('onclick')) return true;
    const ti = el.getAttribute('tabindex');
    if (ti !== null && ti.trim() !== '' && Number(ti) >= 0) return true;
    if (getComputedStyle(el).cursor === 'pointer') {
      // The pointer is passed down to everything inside: only the outermost element that has it is numbered.
      const p = parentOf(el);
      return !p || getComputedStyle(p).cursor !== 'pointer';
    }
    return false;
  };
  const kindOf = (el: Element): string | undefined => {
    const tag = tagOf(el);
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (tag === 'input') {
      const t = typeOf(el);
      if (t === 'hidden') return undefined;
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (['submit', 'button', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'file') return 'button';
      return 'field';
    }
    if (tag === 'textarea') return 'field';
    if (tag === 'select') return 'choice';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'a' && el.hasAttribute('href')) return 'link';
    if (ROLES.has(role)) {
      if (role === 'link') return 'link';
      if (role === 'checkbox' || role === 'switch' || role === 'menuitemcheckbox') return 'checkbox';
      if (role === 'radio' || role === 'menuitemradio') return 'radio';
      if (role === 'textbox' || role === 'searchbox') return 'field';
      if (role === 'combobox') return 'choice';
      return 'button';
    }
    const ce = el.getAttribute('contenteditable');
    if ((ce === '' || ce === 'true') && !(el.parentElement && (el.parentElement as HTMLElement).isContentEditable)) return 'field';
    return undefined;
  };
  const valueOf = (el: Element): string => {
    const tag = tagOf(el);
    if (tag === 'input' || tag === 'textarea') return String((el as HTMLInputElement).value ?? '');
    if ((el as HTMLElement).isContentEditable) return textOf(el);
    return '';
  };
  // The name for screen readers.
  const nameOf = (el: Element): string => norm(el.getAttribute('aria-label')) || labelsOf(el) || norm(el.getAttribute('title')) || norm(el.getAttribute('alt'));
  // What the control shows a person: its text (a button's, a link's), an input button's value, a picture's words.
  const shownOf = (el: Element, kind: string | undefined): string => {
    if (kind === 'field' || kind === 'choice' || kind === 'checkbox' || kind === 'radio') {
      return kind === 'checkbox' || kind === 'radio' ? labelsOf(el) || textOf(el) : labelsOf(el);
    }
    const t = textOf(el);
    if (t) return t;
    if (tagOf(el) === 'input') return norm((el as HTMLInputElement).value) || norm(el.getAttribute('alt'));
    const img = el.querySelector('img[alt]');
    return img ? norm(img.getAttribute('alt')) : '';
  };
  const labelOf = (el: Element, kind?: string): string => {
    const k = kind ?? kindOf(el);
    const own = norm(el.getAttribute('aria-label')) || labelsOf(el);
    if (own) return own;
    if (k === 'link' || k === 'button' || k === 'checkbox' || k === 'radio') {
      const s = shownOf(el, k === 'checkbox' || k === 'radio' ? 'button' : k);
      if (s) return s;
    }
    return norm(el.getAttribute('title')) || norm(el.getAttribute('placeholder')) || norm(el.getAttribute('name')) || '';
  };
  const wordsOf = (el: Element, kind?: string): string[] => {
    const k = kind ?? kindOf(el) ?? 'button';
    const out = [shownOf(el, k), nameOf(el), labelOf(el, k), norm(el.getAttribute('title')), norm(el.getAttribute('name')), norm(el.getAttribute('alt'))];
    if (tagOf(el) === 'input' && ['submit', 'button', 'image', 'reset'].includes(typeOf(el))) out.push(norm((el as HTMLInputElement).value));
    return [...new Set(out.filter(Boolean).map((w) => clip(w, 1000)))];
  };
  const formOf = (el: Element): HTMLFormElement | null => ((el as any).form as HTMLFormElement | null) ?? el.closest('form');
  // A form's own properties, read past the page's fields: a field named "action" or "elements" would stand in for them.
  const formProp = (f: HTMLFormElement, name: string): any => Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, name)!.get!.call(f);
  const elementsOf = (f: HTMLFormElement): Element[] => [...(formProp(f, 'elements') as HTMLFormControlsCollection)];
  // A small hash, so a password's value can be compared without leaving the page.
  const hash = (s: string) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
  };
  const drawn = (el: Element): boolean => {
    const anyEl = el as any;
    if (typeof anyEl.checkVisibility === 'function' && !anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const fieldOf = (f: Element): any => {
    const tag = tagOf(f);
    const t = typeOf(f);
    const pw = isPassword(f);
    let value = '';
    let filled = false;
    if (tag === 'select') {
      const s = f as HTMLSelectElement;
      value = norm(s.selectedOptions[0]?.textContent);
      filled = s.selectedIndex > 0;
    } else if (t === 'checkbox' || t === 'radio') {
      filled = (f as HTMLInputElement).checked;
      value = filled ? 'ticked' : 'not ticked';
    } else {
      const v = valueOf(f);
      filled = v.length > 0;
      value = pw ? '' : clip(v, 2100);
    }
    const hints = [f.getAttribute('autocomplete'), f.getAttribute('name'), f.id, labelOf(f), f.getAttribute('placeholder'), f.getAttribute('inputmode')].map(norm).join(' ');
    const visible = drawn(f) || ((t === 'checkbox' || t === 'radio') && !!(f as any).labels && [...(f as any).labels].some((l: Element) => drawn(l)));
    return { tag, type: tag === 'textarea' ? 'textarea' : t, hints, label: clip(labelOf(f), 1000), value, filled, byErrand: S.filled.has(f), visible, ...(S.handed.has(f) ? { handOver: true } : {}) };
  };
  const isField = (f: Element) => {
    const tag = tagOf(f);
    if (tag === 'input') return !['hidden', 'submit', 'button', 'image', 'reset', 'file'].includes(typeOf(f));
    return tag === 'select' || tag === 'textarea' || ((f as HTMLElement).isContentEditable && kindOf(f) === 'field') || kindOf(f) === 'field';
  };
  const fieldsOf = (form: HTMLFormElement | null): any[] => (form ? elementsOf(form).filter((f) => ['input', 'select', 'textarea'].includes(tagOf(f)) && isField(f)).map(fieldOf) : []);
  const hiddenOf = (form: HTMLFormElement | null): Element[] => (form ? elementsOf(form).filter((f) => tagOf(f) === 'input' && typeOf(f) === 'hidden') : []);
  // Every value the form sends, for the approval's key: hidden ones too; a password only as a hash.
  const valuesOf = (form: HTMLFormElement | null): any[] =>
    form
      ? elementsOf(form).map((f) => {
          const tag = tagOf(f);
          const t = typeOf(f);
          const v = tag === 'select' ? [...(f as HTMLSelectElement).options].map((o) => o.selected).join(',') + norm((f as HTMLSelectElement).value) : t === 'checkbox' || t === 'radio' ? String((f as HTMLInputElement).checked) : valueOf(f);
          return [tag, t, f.getAttribute('name'), (f as any).disabled ? 1 : 0, isPassword(f) ? `#${hash(v)}:${v.length}` : v, f.getAttribute('formaction'), f.getAttribute('formmethod')];
        })
      : [];

  // ---------------------------------------------------------------------------------------------
  // The walk: the page as it is drawn, open shadow roots (with their slots), frames of the same site.
  // ---------------------------------------------------------------------------------------------
  interface Visit {
    el?: (el: Element, frames: Element[], top: boolean) => void;
    text?: (t: string, rect: DOMRect | null, top: boolean) => void;
    brk?: (k: string) => void;
    frame?: (f: Element, top: boolean) => boolean;
    foreign?: (f: Element) => void;
  }
  // Nothing under this element shows.
  const pruned = (el: Element, cs: CSSStyleDeclaration): boolean => {
    if (cs.display === 'none') return true;
    if (cs.display === 'contents') return false;
    const anyEl = el as any;
    if (typeof anyEl.checkVisibility === 'function' && !anyEl.checkVisibility({ checkOpacity: true })) return true;
    const r = el.getBoundingClientRect();
    // A box of no size shows its children only when it does not clip them (floats, absolute children).
    if ((r.width === 0 || r.height === 0) && (cs.overflowX !== 'visible' || cs.overflowY !== 'visible')) return true;
    if ((r.width <= 1 || r.height <= 1) && cs.clip && cs.clip !== 'auto') return true;
    return false;
  };
  // Where the text breaks around an element: a line, a space, or nothing (inline: "<b>Mum</b>bai" is one word).
  const breakOf = (el: Element, cs: CSSStyleDeclaration): string => {
    if (el.tagName === 'BR') return '\n';
    const d = cs.display;
    if (d === 'inline' || d === 'contents' || d === 'none') return '';
    if (d.startsWith('inline') || d === 'table-cell' || d.startsWith('ruby')) return ' ';
    return '\n';
  };
  const textRect = (t: Text, parent: Element): DOMRect | null => {
    const cs = getComputedStyle(parent);
    if (cs.visibility !== 'visible') return null;
    const rg = (t.ownerDocument ?? document).createRange();
    rg.selectNodeContents(t);
    for (const r of rg.getClientRects()) if (r.width > 0 && r.height > 0) return r;
    return null;
  };
  const walk = (root: Node, frames: Element[], v: Visit): void => {
    const top = frames.length === 0;
    const visit = (node: Node): void => {
      if (node.nodeType === 3) {
        const raw = node.nodeValue ?? '';
        if (!raw) return;
        if (!raw.trim()) {
          v.text?.(' ', null, top);
          return;
        }
        const p = node.parentElement ?? parentOf(node);
        const r = p ? textRect(node as Text, p) : null;
        if (r) v.text?.(raw.replace(/\s+/g, ' '), r, top);
        return;
      }
      if (node.nodeType === 9 || node.nodeType === 11) {
        for (const c of [...node.childNodes]) visit(c);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      if (SKIP.has(el.tagName)) return;
      const cs = getComputedStyle(el);
      if (!isRealBox(el) && pruned(el, cs)) return;
      v.el?.(el, frames, top);
      const br = breakOf(el, cs);
      if (br) v.brk?.(br);
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        const d = sameDoc(el);
        if (d && d.body) {
          if (!v.frame || v.frame(el, top)) walk(d.body, [...frames, el], v);
        } else v.foreign?.(el);
        if (br) v.brk?.(br);
        return;
      }
      if (el.tagName === 'SLOT') {
        const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
        for (const a of assigned) visit(a);
        if ((el as HTMLSlotElement).assignedNodes().length) {
          if (br) v.brk?.(br);
          return;
        }
      }
      if (el.shadowRoot) visit(el.shadowRoot);
      else if (el.tagName !== 'SELECT' && el.tagName !== 'TEXTAREA') for (const c of [...el.childNodes]) visit(c);
      if (br) v.brk?.(br);
    };
    visit(root);
  };

  const topDoc = document;
  const center = (el: Element, frames: Element[]) => {
    const rects = el.getClientRects();
    const r = rects.length ? rects[0]! : el.getBoundingClientRect();
    let x = r.left + Math.min(r.width, 2000) / 2;
    let y = r.top + Math.min(r.height, 2000) / 2;
    for (let i = frames.length - 1; i >= 0; i--) {
      const f = frames[i]!;
      const fr = f.getBoundingClientRect();
      const cs = getComputedStyle(f);
      x += fr.left + f.clientLeft + parseFloat(cs.paddingLeft || '0');
      y += fr.top + f.clientTop + parseFloat(cs.paddingTop || '0');
    }
    return { x, y };
  };
  const hitAt = (x: number, y: number): Element | null => {
    let root: Document | ShadowRoot = topDoc;
    let px = x;
    let py = y;
    let hit: Element | null = root.elementFromPoint(px, py);
    for (let guard = 0; hit && guard < 50; guard++) {
      if (hit.shadowRoot) {
        const inner: Element | null = hit.shadowRoot.elementFromPoint(px, py);
        if (inner && inner !== hit) {
          root = hit.shadowRoot;
          hit = inner;
          continue;
        }
      }
      if (hit.tagName === 'IFRAME' || hit.tagName === 'FRAME') {
        const d = sameDoc(hit);
        if (d) {
          const fr = hit.getBoundingClientRect();
          const cs = getComputedStyle(hit);
          px -= fr.left + hit.clientLeft + parseFloat(cs.paddingLeft || '0');
          py -= fr.top + hit.clientTop + parseFloat(cs.paddingTop || '0');
          root = d;
          const next: Element | null = d.elementFromPoint(px, py);
          if (!next || next === hit) break;
          hit = next;
          continue;
        }
      }
      break;
    }
    return hit;
  };
  const within = (hit: Node | null, el: Element): boolean => {
    for (let n: Node | null = hit; n; n = parentOf(n)) if (n === el) return true;
    return false;
  };
  // The element a click on `hit` activates: the nearest button, link, field, list or summary around it (a click on
  // a part of a button presses the button), a label's control; with none of those, the numbered element itself.
  const activator = (hit: Element | null, itemEl: Element): Element => {
    for (let n: Element | null = hit; n; n = parentOf(n)) {
      const tag = tagOf(n);
      if (tag === 'button' || tag === 'select' || tag === 'textarea' || tag === 'summary') return n;
      if (tag === 'input' && typeOf(n) !== 'hidden') return n;
      if ((tag === 'a' || tag === 'area') && n.hasAttribute('href')) return n;
      if (tag === 'label') return ((n as HTMLLabelElement).control as Element | null) ?? n;
      if ((n as HTMLElement).isContentEditable && kindOf(n) === 'field') return n;
    }
    return itemEl;
  };
  const describeEl = (el: Element) => `${tagOf(el)} "${clip(labelOf(el) || textOf(el), 40)}"`;
  const item = (n: number) => {
    if (arg.gen !== undefined && arg.gen !== S.gen) return { error: 'stale' };
    const it = S.items[n - 1];
    if (!it) return { error: S.items.length ? 'unknown' : 'stale' };
    if (!it.el.isConnected) return { error: 'gone' };
    return { it };
  };
  // Fields elsewhere on the page with something in them (for the card).
  const othersOf = (form: HTMLFormElement | null): any[] => {
    const out: any[] = [];
    const seen = new Set<Element>();
    walk(topDoc.body ?? topDoc.documentElement, [], {
      el: (el) => {
        if (seen.has(el) || !isField(el) || (kindOf(el) !== 'field' && tagOf(el) !== 'select')) return;
        if (form && formOf(el) === form) return;
        seen.add(el);
        const f = fieldOf(el);
        if (f.filled || f.byErrand) out.push(f);
      },
    });
    return out;
  };
  // The press as the rules see it: `target` is the element the press activates, `itemEl` the numbered one.
  const control = (target: Element, itemEl: Element, enter: boolean): any => {
    const tag = tagOf(target);
    const t = typeOf(target);
    const kind = kindOf(target) ?? (target === itemEl ? kindOf(itemEl) : undefined) ?? 'button';
    const form = formOf(target);
    let words = wordsOf(target, kind);
    if (itemEl !== target) words = [...new Set([...words, ...wordsOf(itemEl)])];
    const typable = kind === 'field';
    let submitter: Element | null = null;
    let submits = false;
    if (enter) {
      submits = !!form && tag === 'input' && typable;
      if (form) {
        submitter = elementsOf(form).find((x) => (tagOf(x) === 'button' && ((x as HTMLButtonElement).type || 'submit') === 'submit') || (tagOf(x) === 'input' && ['submit', 'image'].includes(typeOf(x)))) ?? null;
        if (submitter) words = [...new Set([...words, ...wordsOf(submitter)])];
      }
    } else {
      submits = !!form && ((tag === 'button' && ((target as HTMLButtonElement).type || 'submit') === 'submit') || (tag === 'input' && (t === 'submit' || t === 'image')));
      if (submits) submitter = target;
    }
    let method = form ? String(formProp(form, 'method') || 'get').toLowerCase() : '';
    let action = form ? String(formProp(form, 'action') || location.href) : '';
    if (submitter && submitter.hasAttribute('formmethod')) method = String((submitter as HTMLButtonElement).formMethod || method).toLowerCase();
    if (submitter && submitter.hasAttribute('formaction')) action = String((submitter as HTMLButtonElement).formAction || action);
    if (method === 'dialog') submits = false; // closes a box, sends nothing
    const fields = form ? fieldsOf(form) : [];
    const hidden = hiddenOf(form).length;
    const others = othersOf(form);
    let link: string | undefined;
    if ((tag === 'a' || tag === 'area') && target.hasAttribute('href')) {
      try {
        const u = new URL((target as HTMLAnchorElement).href, document.baseURI);
        link = u.pathname + u.search;
      } catch {
        link = String(target.getAttribute('href'));
      }
    }
    const secretForm = !!form && S.secretForms.has(form);
    const userForm = !!form && S.userForms.has(form);
    const shown = clip(enter ? labelOf(target, kind) : shownOf(target, kind) || shownOf(itemEl, kindOf(itemEl)), 1000);
    const name = clip(nameOf(target) || labelOf(target, kind), 1000);
    const key = JSON.stringify([location.href, tag, t, words, submits, method, action, form ? String(formProp(form, 'enctype')) : '', form ? String(formProp(form, 'target')) : '', hidden, valuesOf(form), others.map((o: any) => [o.label, o.value, o.filled])]);
    return { tag, kind, shown, name, words, submits, method, action, hidden, fields, others, link, realBox: !enter && isRealBox(target), secretForm, userForm, typable, key };
  };

  if (op === 'snapshot') {
    S.items = [];
    S.gen++;
    const out: any[] = [];
    const foreign: string[] = [];
    const parts: string[] = [];
    let len = 0;
    let textCut = false;
    let more = 0;
    let above = 0;
    let skipped = 0;
    let seen = 0;
    const max = arg.max as number;
    const skip = Math.max(0, Number(arg.skip) || 0);
    const numbered = new Set<Element>();
    walk(topDoc.body ?? topDoc.documentElement, [], {
      el: (el, frames, top) => {
        let kind = kindOf(el);
        if (!kind && drawn(el) && clickable(el)) kind = 'button';
        if (!kind) return;
        let via: Element | undefined;
        if (!drawn(el)) {
          // A box drawn by its label (the input itself hidden): operated through the label.
          const ls = (el as any).labels as NodeListOf<HTMLLabelElement> | undefined;
          const l = ls && [...ls].find((x) => drawn(x));
          if (!l) return;
          via = l;
        }
        // The numbering starts at what is on screen: what is above it is counted, not numbered.
        if (top && (via ?? el).getBoundingClientRect().bottom <= 0) {
          above++;
          return;
        }
        if (seen++ < skip) {
          skipped++;
          return;
        }
        if (S.items.length >= max) {
          more++;
          return;
        }
        S.items.push({ el, frames, via });
        numbered.add(el);
        const n = S.items.length;
        const it: any = { n, kind, label: clip(labelOf(el, kind), 1000) };
        if (tagOf(el) === 'input') it.type = typeOf(el);
        if ((el as any).disabled || el.getAttribute('aria-disabled') === 'true') it.disabled = true;
        if (kind === 'field') {
          if (isPassword(el)) it.value = valueOf(el).length ? 'filled' : 'empty';
          else it.value = clip(valueOf(el), 1000);
        } else if (kind === 'choice' && tagOf(el) === 'select') {
          const s = el as HTMLSelectElement;
          it.value = clip(norm(s.selectedOptions[0]?.textContent), 1000);
          it.options = [...s.options].slice(0, 20).map((o) => clip(norm(o.textContent), 300));
        } else if (kind === 'checkbox' || kind === 'radio') {
          const checked = tagOf(el) === 'input' ? (el as HTMLInputElement).checked : el.getAttribute('aria-checked') === 'true';
          it.value = checked ? 'ticked' : 'not ticked';
        } else if (kind === 'link') {
          const href = el.getAttribute('href');
          if (href) it.to = clip(hostOf(href), 1000);
        }
        out.push(it);
      },
      text: (t, rect, top) => {
        if (top && rect && rect.bottom <= 0) return;
        if (len >= 40_000) {
          if (t.trim()) textCut = true;
          return;
        }
        parts.push(t);
        len += t.length;
      },
      brk: (k) => parts.push(k),
      frame: (f, top) => !(top && f.getBoundingClientRect().bottom <= 0),
      foreign: (f) => foreign.push(hostOf((f as HTMLIFrameElement).src || 'about:blank') || 'a frame'),
    });
    const text = parts
      .join('')
      .split('\n')
      .map((l) => l.replace(/[ \t\f\r]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
    return { url: location.href, title: norm(document.title), text, items: out, foreign, more, above, skipped, scrolled: scrollY > 0, textCut, gen: S.gen };
  }

  if (op === 'aim') {
    // Where a click on item n lands, and what it activates there (checked now, on the element the number stood for).
    const got = item(arg.n);
    if (got.error) return got;
    const it = got.it;
    const el: Element = it.via ?? it.el;
    if (arg.enter) return { x: 0, y: 0, ctl: control(it.el, it.el, true), other: false };
    if ((it.el as any).disabled) return { error: 'disabled' };
    for (const f of it.frames) f.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    if (!drawn(el)) return { error: 'hidden' };
    const { x, y } = center(el, it.frames);
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { error: 'outside' };
    const hit = hitAt(x, y);
    const ok = within(hit, el) || within(hit, it.el) || (hit && ((it.el as any).labels ? [...(it.el as any).labels].some((l: Element) => within(hit, l)) : false));
    if (!ok) return { error: 'covered', by: hit ? describeEl(hit) : 'nothing' };
    const target = activator(hit, it.el);
    return { x, y, ctl: control(target, it.el, false), other: target !== it.el };
  }

  if (op === 'canType') {
    const got = item(arg.n);
    if (got.error) return got;
    const el: Element = got.it.el;
    if (kindOf(el) !== 'field') return { error: 'notfield' };
    if ((el as any).disabled) return { error: 'disabled' };
    if ((el as any).readOnly) return { error: 'readonly' };
    return { password: isPassword(el), tag: tagOf(el), type: typeOf(el), editable: (el as HTMLElement).isContentEditable };
  }

  if (op === 'setValue') {
    // A date, time, month or week field: set in the page's own format, with the events a pick fires.
    const got = item(arg.n);
    if (got.error) return got;
    const el = got.it.el as HTMLInputElement;
    const t = typeOf(el);
    if (!DATES.has(t)) return { error: 'notfield' };
    const raw = norm(arg.text);
    const pad = (n: number) => String(n).padStart(2, '0');
    const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const asDate = (s: string): string | undefined => {
      let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
      if (m) return `${m[1]}-${pad(+m[2]!)}-${pad(+m[3]!)}`;
      m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s); // day first, as in India
      if (m) return `${m[3]}-${pad(+m[2]!)}-${pad(+m[1]!)}`;
      m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/i.exec(s);
      if (m && MONTHS.includes(m[2]!.toLowerCase())) return `${m[3]}-${pad(MONTHS.indexOf(m[2]!.toLowerCase()) + 1)}-${pad(+m[1]!)}`;
      m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(s);
      if (m && MONTHS.includes(m[1]!.toLowerCase())) return `${m[3]}-${pad(MONTHS.indexOf(m[1]!.toLowerCase()) + 1)}-${pad(+m[2]!)}`;
      return undefined;
    };
    const asTime = (s: string): string | undefined => {
      const m = /^(\d{1,2})(?:[:.](\d{2}))?(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(s);
      if (!m) return undefined;
      let h = +m[1]!;
      const ap = (m[4] ?? '').toLowerCase().replace(/\./g, '');
      if (ap === 'pm' && h < 12) h += 12;
      if (ap === 'am' && h === 12) h = 0;
      if (h > 23 || (m[2] === undefined && !ap)) return undefined;
      return `${pad(h)}:${m[2] ?? '00'}${m[3] ? `:${m[3]}` : ''}`;
    };
    let v: string | undefined;
    if (t === 'date') v = asDate(raw);
    else if (t === 'time') v = asTime(raw);
    else if (t === 'month') v = /^\d{4}-\d{2}$/.test(raw) ? raw : asDate(`${raw}-01`)?.slice(0, 7) ?? asDate(`1 ${raw}`)?.slice(0, 7);
    else if (t === 'week') v = /^\d{4}-W\d{2}$/i.test(raw) ? raw.toUpperCase() : undefined;
    else {
      const [d, tm] = raw.split(/[T ]+(?=\d{1,2}[:.]?\d{0,2}\s*(?:am|pm)?$)/i);
      const dd = d ? asDate(d) : undefined;
      const tt = tm ? asTime(tm) : undefined;
      v = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw) ? raw : dd && tt ? `${dd}T${tt}` : undefined;
    }
    if (v === undefined) return { ok: false, format: t };
    el.focus();
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    S.filled.add(el);
    return { ok: el.value === v, value: el.value };
  }

  if (op === 'readback') {
    // After typing: does the field hold what was typed? A password's value is compared here and never handed back.
    const got = item(arg.n);
    if (got.error) return got;
    const el: Element = got.it.el;
    const v = valueOf(el);
    const same = norm(v) === norm(arg.text);
    return { same, empty: v.length === 0, value: same || isPassword(el) ? '' : clip(v, 1000), password: isPassword(el) };
  }

  if (op === 'state') {
    const got = item(arg.n);
    if (got.error) return got;
    const el: Element = got.it.el;
    const kind = kindOf(el) ?? 'button';
    const checked = tagOf(el) === 'input' ? (el as HTMLInputElement).checked : el.getAttribute('aria-checked') === 'true';
    return { kind, tag: tagOf(el), checked };
  }

  if (op === 'focused') {
    // After the click: is focus in the field (also inside a frame or a shadow root)?
    const got = item(arg.n);
    if (got.error) return got;
    let a: Element | null = topDoc.activeElement;
    for (let i = 0; a && i < 20; i++) {
      if (a === got.it.el) return { ok: true };
      if (a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      else if ((a.tagName === 'IFRAME' || a.tagName === 'FRAME') && sameDoc(a)) a = sameDoc(a)!.activeElement;
      else break;
    }
    return { ok: (got.it.el as HTMLElement).isContentEditable && within(a, got.it.el) };
  }

  if (op === 'mark') {
    const got = item(arg.n);
    if (got.error) return got;
    S.filled.add(got.it.el);
    if (arg.secret) {
      const f = formOf(got.it.el);
      if (f) S.secretForms.add(f);
    }
    if (arg.user) {
      const f = formOf(got.it.el);
      if (f) S.userForms.add(f);
    }
    return { ok: true };
  }

  if (op === 'loginFields') {
    // Milestone 3 (S6-V6): where a saved login goes on the page in view, by the numbers of the last look. The password
    // only into a field of kind password; the user name into the form's user field: one marked for a user name or a
    // mail by its autocomplete, else the text or mail field just before the password field, else (a page that asks
    // for the user name first, B2) a field in a form not sent by GET, or one whose label, name, type or autocomplete
    // says mail, phone, user or login; a search box is never one. Several password fields in one form (a sign-up, a
    // change of password): none.
    if (arg.gen !== undefined && arg.gen !== S.gen) return { error: 'stale' };
    const list = S.items.map((it: any, i: number) => ({ el: it.el as Element, n: i + 1, framed: it.frames.length > 0 }));
    const usable = (el: Element) => el.isConnected && !(el as any).disabled && !(el as any).readOnly && drawn(el);
    const ac = (el: Element) => norm(el.getAttribute('autocomplete')).toLowerCase();
    const textLike = (el: Element) => tagOf(el) === 'input' && ['text', 'email', 'tel', ''].includes(typeOf(el));
    const hint = (el: Element) => norm([ac(el), el.getAttribute('name'), el.id, typeOf(el), labelOf(el), el.getAttribute('placeholder'), el.getAttribute('aria-label')].join(' ')).toLowerCase();
    const saysUser = (el: Element) => /e-?mail|phone|mobile|\buser|login|log-in|sign-?in|account|\bid\b/.test(hint(el));
    const searchy = (el: Element) => typeOf(el) === 'search' || !!el.closest('[role=search],search') || /\bsearch\b|\bq\b/.test(hint(el));
    const sentByGet = (el: Element) => {
      const f = formOf(el);
      return !!f && String(formProp(f, 'method') || 'get').toLowerCase() === 'get';
    };
    const pws = list.filter((x: any) => isPassword(x.el) && usable(x.el) && !/new-password/.test(ac(x.el)));
    const pw = pws[0];
    // Only fields for a new password: a sign-up or a change of password, never a sign-in.
    if (!pw && list.some((x: any) => isPassword(x.el) && usable(x.el))) return { notSignIn: true };
    if (pw) {
      const f = formOf(pw.el);
      if (f && elementsOf(f).filter((e) => isPassword(e)).length > 1) return { notSignIn: true };
    }
    const users = list.filter((x: any) => textLike(x.el) && usable(x.el) && !searchy(x.el) && (pw ? formOf(x.el) === formOf(pw.el) : saysUser(x.el) || (!!formOf(x.el) && !sentByGet(x.el))));
    let user = users.find((x: any) => /\b(username|email)\b/.test(ac(x.el)));
    if (!user && pw) user = users.filter((x: any) => x.n < pw.n).at(-1);
    if (!user && !pw) user = users.length === 1 ? users[0] : users.find((x: any) => saysUser(x.el));
    return { pw: pw ? pw.n : 0, user: user ? user.n : 0, userValue: user ? String((user.el as HTMLInputElement).value ?? '') : '', framed: !!(pw?.framed || user?.framed) };
  }

  if (op === 'fill') {
    // Milestone 3 (A2): a saved user name, a saved password or a code he handed over is written into the element
    // itself, from the app's own world of the page's main frame: the value set as the browser's own setter sets it,
    // then the events typing fires. Never through the cursor, so a frame that takes the focus gets nothing. A field
    // inside a frame is refused.
    const got = item(arg.n);
    if (got.error) return got;
    const it = got.it;
    if (it.frames.length) return { error: 'framed' };
    const el = it.el as HTMLInputElement | HTMLTextAreaElement;
    const tag = tagOf(el);
    if (tag !== 'input' && tag !== 'textarea') return { error: 'notfield' };
    if (arg.as === 'secret' && !isPassword(el)) return { error: 'notpassword' };
    if (tag === 'input' && ['checkbox', 'radio', 'file', 'hidden', 'submit', 'button', 'image', 'reset', 'range', 'color'].includes(typeOf(el))) return { error: 'notfield' };
    if ((el as any).disabled) return { error: 'disabled' };
    if ((el as any).readOnly) return { error: 'readonly' };
    const text = String(arg.text ?? '');
    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    S.filled.add(el);
    const f = formOf(el);
    if (arg.as === 'secret' && f) S.secretForms.add(f);
    if (arg.as === 'user' && arg.userStep && f) S.userForms.add(f);
    if (arg.as === 'hand') S.handed.add(el);
    return { same: Object.getOwnPropertyDescriptor(proto, 'value')!.get!.call(el) === text };
  }

  if (op === 'unsecret') {
    // The sign-in press passed once: the form's pass is used up.
    const got = item(arg.n);
    if (got.error) return got;
    const f = formOf(got.it.el);
    if (f) {
      S.secretForms.delete(f);
      S.userForms.delete(f);
    }
    return { ok: true };
  }

  if (op === 'choose') {
    const got = item(arg.n);
    if (got.error) return got;
    const el: Element = got.it.el;
    if (tagOf(el) !== 'select') return { error: kindOf(el) === 'choice' ? 'custom' : 'notchoice' };
    const s = el as HTMLSelectElement;
    if (s.disabled) return { error: 'disabled' };
    const want = norm(arg.option).toLowerCase();
    const opts = [...s.options];
    const i = [opts.findIndex((o) => norm(o.textContent).toLowerCase() === want), opts.findIndex((o) => norm(o.value).toLowerCase() === want), opts.findIndex((o) => norm(o.textContent).toLowerCase().includes(want))].find((x) => x >= 0);
    if (i === undefined || !want) return { error: 'nooption' };
    if (opts[i]!.disabled) return { error: 'disabled' };
    s.focus();
    s.selectedIndex = i;
    s.dispatchEvent(new Event('input', { bubbles: true }));
    s.dispatchEvent(new Event('change', { bubbles: true }));
    S.filled.add(el);
    return { chosen: norm(opts[i]!.textContent) };
  }

  if (op === 'clear') {
    // What shows in clear on the page, for the secret check: the visible text, every field's value but a
    // password's, what a field shows when empty, a list's options, the words on pictures and buttons, the title.
    // And how many frames from another site it holds (their insides cannot be read).
    const parts: string[] = [];
    let foreign = 0;
    walk(topDoc.documentElement, [], {
      el: (el) => {
        const tag = tagOf(el);
        if ((tag === 'input' || tag === 'textarea') && !isPassword(el)) parts.push(valueOf(el));
        for (const a of ['placeholder', 'title', 'aria-label', 'alt', 'value', 'aria-valuetext']) {
          const v = el.getAttribute(a);
          if (v && !(a === 'value' && isPassword(el))) parts.push(v);
        }
        if (tag === 'select') for (const o of [...(el as HTMLSelectElement).options]) parts.push(String(o.textContent ?? ''), o.label);
        if (tag === 'textarea') parts.push(String((el as HTMLTextAreaElement).value));
      },
      text: (t) => parts.push(t),
      foreign: () => foreign++,
    });
    parts.push(document.title);
    return { parts, foreign };
  }

  if (op === 'signature') {
    // Changes when the page's content changes (every character of its text, its title, what the fields hold).
    let n = 0;
    let h = 2166136261;
    const add = (s: string) => {
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    };
    walk(topDoc.body ?? topDoc.documentElement, [], {
      el: (el) => {
        if (kindOf(el)) n++;
        const tag = tagOf(el);
        if (tag === 'input' || tag === 'textarea') add(`\u0001${valueOf(el)}${isRealBox(el) ? String((el as HTMLInputElement).checked) : ''}`);
        else if (tag === 'select') add(`\u0001${(el as HTMLSelectElement).selectedIndex}`);
      },
      text: (t) => add(t),
    });
    add(`\u0002${document.title}`);
    return { sig: `${location.href}|${n}|${(h >>> 0).toString(36)}` };
  }

  if (op === 'size') {
    return { width: innerWidth, height: innerHeight, scrollY, full: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0) };
  }

  return { error: 'op' };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The source sent to the page for one call. */
export function agentCall(op: string, arg: unknown): string {
  return `(${pageAgent.toString()})(${JSON.stringify(op)}, ${JSON.stringify(arg ?? {})})`;
}
