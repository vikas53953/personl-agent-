/**
 * The page as the runner gets it (S6-B4) and the page side of every action. `pageAgent` runs inside the page,
 * in an isolated world of the app's own (the page's scripts cannot see it, and cannot change the built-ins it
 * uses). It is one self-contained function: it is sent to the page as its source text, so it may use nothing
 * from outside itself.
 *
 * Numbering covers the main frame, frames from the same site and open shadow roots. A frame from another site is
 * named, but nothing in it is numbered (the app cannot reach into it).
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
}

/** The fields of a form, raw, as the page holds them. A password's value never leaves the page. */
export interface RawField {
  tag: string;
  type: string;
  hints: string;
  label: string;
  value: string;
  filled: boolean;
  byErrand: boolean;
}

export interface RawControl {
  tag: string;
  kind: string;
  words: string[];
  submits: boolean;
  fields: RawField[];
  /** The app typed a saved password into this form (milestone 3). */
  secretForm: boolean;
  /** For Enter: the element is a field one can type in. */
  typable: boolean;
  /** A stable description to compare later (pressApproved). */
  key: string;
}

/** The most items `look` numbers. */
export const ITEMS_MAX = 200;

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Runs in the page. `op` says what to do; returns plain data only. Kept free of anything outside itself.
 */
export function pageAgent(op: string, arg: any): any {
  const G = globalThis as any;
  const S = (G.__jigri ||= { items: [] as any[], filled: new WeakSet(), secretForms: new WeakSet(), gen: 0 });
  const ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'combobox', 'textbox', 'searchbox']);
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK']);
  const BLOCK = /^(P|DIV|LI|UL|OL|TR|TABLE|SECTION|ARTICLE|HEADER|FOOTER|NAV|MAIN|ASIDE|H[1-6]|FORM|FIELDSET|BR|HR|DT|DD|DL|BLOCKQUOTE|PRE|LABEL|OPTION|SELECT|BUTTON|TD|TH)$/;
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const norm = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const visible = (el: Element): boolean => {
    const anyEl = el as any;
    if (typeof anyEl.checkVisibility === 'function' && !anyEl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const sameDoc = (f: HTMLIFrameElement): Document | null => {
    try {
      return f.contentDocument;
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
  const labelsOf = (el: Element): string => {
    const doc = el.ownerDocument;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by
        .split(/\s+/)
        .map((id) => doc.getElementById(id))
        .filter(Boolean)
        .map((x) => textOf(x as Element))
        .join(' ');
      if (t) return t;
    }
    const ls = (el as any).labels as NodeListOf<HTMLLabelElement> | undefined;
    if (ls && ls.length) return norm([...ls].map((l) => textOf(l)).join(' '));
    return '';
  };
  const tagOf = (el: Element) => el.tagName.toLowerCase();
  const typeOf = (el: Element) => (tagOf(el) === 'input' ? ((el as HTMLInputElement).type || 'text').toLowerCase() : '');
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
  const isPassword = (el: Element) => tagOf(el) === 'input' && typeOf(el) === 'password';
  const valueOf = (el: Element): string => {
    const tag = tagOf(el);
    if (tag === 'input' || tag === 'textarea') return String((el as HTMLInputElement).value ?? '');
    if ((el as HTMLElement).isContentEditable) return textOf(el);
    return '';
  };
  const labelOf = (el: Element): string => {
    const own = norm(el.getAttribute('aria-label')) || labelsOf(el);
    if (own) return own;
    const kind = kindOf(el);
    if (kind === 'link' || kind === 'button') {
      const t = textOf(el);
      if (t) return t;
      if (tagOf(el) === 'input') return norm((el as HTMLInputElement).value) || norm(el.getAttribute('alt'));
      const img = el.querySelector('img[alt]');
      if (img) return norm(img.getAttribute('alt'));
    }
    return norm(el.getAttribute('title')) || norm(el.getAttribute('placeholder')) || norm(el.getAttribute('name')) || '';
  };
  const wordsOf = (el: Element): string[] => {
    const out = [labelOf(el), norm(el.getAttribute('aria-label')), labelsOf(el), norm(el.getAttribute('title')), norm(el.getAttribute('name')), norm(el.getAttribute('alt'))];
    const kind = kindOf(el);
    if (kind === 'button' || kind === 'link') out.push(clip(textOf(el), 200));
    if (tagOf(el) === 'input' && ['submit', 'button', 'image', 'reset'].includes(typeOf(el))) out.push(norm((el as HTMLInputElement).value));
    return [...new Set(out.filter(Boolean))];
  };
  const formOf = (el: Element): HTMLFormElement | null => ((el as any).form as HTMLFormElement | null) ?? el.closest('form');
  const fieldsOf = (form: HTMLFormElement | null): any[] => {
    if (!form) return [];
    const out: any[] = [];
    for (const f of [...form.elements]) {
      const tag = tagOf(f);
      const t = typeOf(f);
      if (tag === 'input' && ['hidden', 'submit', 'button', 'image', 'reset', 'file'].includes(t)) continue;
      if (!['input', 'select', 'textarea'].includes(tag)) continue;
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
        value = pw ? '' : clip(v, 200);
      }
      const hints = [f.getAttribute('autocomplete'), f.getAttribute('name'), f.id, labelOf(f), f.getAttribute('placeholder'), f.getAttribute('inputmode')].map(norm).join(' ');
      out.push({ tag, type: tag === 'textarea' ? 'textarea' : t, hints, label: clip(labelOf(f), 80), value, filled, byErrand: S.filled.has(f) });
    }
    return out;
  };

  // Walks the page as it is drawn: open shadow roots (with their slots), frames of the same site; text and items.
  const walk = (root: Document | ShadowRoot | Element, frames: HTMLIFrameElement[], onEl: (el: Element, frames: HTMLIFrameElement[]) => boolean, onText: (t: string) => void, onForeign: (f: HTMLIFrameElement) => void): void => {
    const visit = (node: Node): void => {
      if (node.nodeType === 3) {
        const t = node.nodeValue;
        if (t && t.trim()) onText(t);
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return;
      if (node.nodeType === 1) {
        const el = node as Element;
        if (SKIP.has(el.tagName)) return;
        if (!visible(el) && !(el.tagName === 'INPUT' && ((el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio'))) {
          // A hidden element's children may still show (display: contents); everything else under it is hidden.
          if (getComputedStyle(el).display !== 'contents') return;
        }
        const keepGoing = onEl(el, frames);
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          const d = sameDoc(el as HTMLIFrameElement);
          if (d && d.body) {
            onText('\n');
            walk(d.body, [...frames, el as HTMLIFrameElement], onEl, onText, onForeign);
            onText('\n');
          } else onForeign(el as HTMLIFrameElement);
          return;
        }
        if (BLOCK.test(el.tagName)) onText('\n');
        if (el.tagName === 'SLOT') {
          for (const a of (el as HTMLSlotElement).assignedNodes({ flatten: true })) visit(a);
          if ((el as HTMLSlotElement).assignedNodes().length) return;
        }
        if (el.shadowRoot) {
          visit(el.shadowRoot);
          return;
        }
        if (!keepGoing) return;
        if (el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return;
      }
      for (const c of [...node.childNodes]) visit(c);
      if (node.nodeType === 1 && BLOCK.test((node as Element).tagName)) onText('\n');
    };
    visit(root);
  };

  const topDoc = document;
  const center = (el: Element, frames: HTMLIFrameElement[]) => {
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
        const d = sameDoc(hit as HTMLIFrameElement);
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
  const within = (hit: Element | null, el: Element): boolean => {
    for (let n: Node | null = hit; n; ) {
      if (n === el) return true;
      n = n.parentNode ?? ((n as ShadowRoot).host as Node | undefined) ?? null;
    }
    return false;
  };
  const describeEl = (el: Element) => `${tagOf(el)}${el.id ? '' : ''} "${clip(labelOf(el) || textOf(el), 40)}"`;
  const item = (n: number) => {
    const it = S.items[n - 1];
    if (!it) return { error: 'unknown' };
    if (!it.el.isConnected) return { error: 'gone' };
    return { it };
  };

  if (op === 'snapshot') {
    S.items = [];
    S.gen++;
    const out: any[] = [];
    const foreign: string[] = [];
    let text = '';
    let more = 0;
    const max = arg.max as number;
    walk(
      topDoc.body ?? topDoc.documentElement,
      [],
      (el, frames) => {
        const kind = kindOf(el);
        if (!kind) return true;
        let target = el;
        let via: Element | undefined;
        if (!visible(el)) {
          // A box drawn by its label (the input itself hidden): operated through the label.
          const ls = (el as any).labels as NodeListOf<HTMLLabelElement> | undefined;
          const l = ls && [...ls].find((x) => visible(x));
          if (!l) return true;
          via = l;
        }
        if (S.items.length >= max) {
          more++;
          return true;
        }
        S.items.push({ el: target, frames, via });
        const n = S.items.length;
        const it: any = { n, kind, label: clip(labelOf(target), 100) };
        if (tagOf(el) === 'input') it.type = typeOf(el);
        if ((el as any).disabled || el.getAttribute('aria-disabled') === 'true') it.disabled = true;
        if (kind === 'field') {
          if (isPassword(el)) it.value = valueOf(el).length ? 'filled' : 'empty';
          else it.value = clip(valueOf(el), 120);
        } else if (kind === 'choice' && tagOf(el) === 'select') {
          const s = el as HTMLSelectElement;
          it.value = norm(s.selectedOptions[0]?.textContent);
          it.options = [...s.options].slice(0, 20).map((o) => clip(norm(o.textContent), 60));
        } else if (kind === 'checkbox' || kind === 'radio') {
          const checked = tagOf(el) === 'input' ? (el as HTMLInputElement).checked : el.getAttribute('aria-checked') === 'true';
          it.value = checked ? 'ticked' : 'not ticked';
        } else if (kind === 'link') {
          const href = el.getAttribute('href');
          if (href) it.to = hostOf(href);
        }
        out.push(it);
        // The text of a button or link is its label; its inside is not walked again for items, only for text.
        return true;
      },
      (t) => {
        if (text.length < 40_000) text += t === '\n' ? '\n' : ` ${t}`;
      },
      (f) => foreign.push(hostOf(f.src || 'about:blank') || 'a frame'),
    );
    text = text
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
    return { url: location.href, title: document.title, text, items: out, foreign, more };
  }

  if (op === 'locate') {
    const got = item(arg.n);
    if (got.error) return got;
    const it = got.it;
    const el: Element = it.via ?? it.el;
    if ((it.el as any).disabled) return { error: 'disabled' };
    for (const f of it.frames) f.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    if (!visible(el)) return { error: 'hidden' };
    const { x, y } = center(el, it.frames);
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { error: 'outside' };
    const hit = hitAt(x, y);
    const ok = within(hit, el) || within(hit, it.el) || (hit && ((it.el as any).labels ? [...(it.el as any).labels].some((l: Element) => within(hit, l)) : false));
    if (!ok) return { error: 'covered', by: hit ? describeEl(hit) : 'nothing' };
    return { x, y };
  }

  if (op === 'control') {
    // The press as the rules see it: a click on item n, or Enter in it.
    const got = item(arg.n);
    if (got.error) return got;
    const el: Element = got.it.el;
    const tag = tagOf(el);
    const t = typeOf(el);
    const form = formOf(el);
    const kind = kindOf(el) ?? 'button';
    let submits = false;
    let words = wordsOf(el);
    const typable = kind === 'field';
    if (arg.enter) {
      submits = !!form && tag === 'input' && typable;
      if (form) {
        const dflt = [...form.elements].find((x) => (tagOf(x) === 'button' && (((x as HTMLButtonElement).type || 'submit') === 'submit')) || (tagOf(x) === 'input' && ['submit', 'image'].includes(typeOf(x))));
        if (dflt) words = [...words, ...wordsOf(dflt)];
      }
    } else {
      submits = !!form && ((tag === 'button' && ((el as HTMLButtonElement).type || 'submit') === 'submit') || (tag === 'input' && (t === 'submit' || t === 'image')));
    }
    const fields = form ? fieldsOf(form) : [];
    const secretForm = !!form && S.secretForms.has(form);
    const key = JSON.stringify([location.href, tag, t, words, fields.map((f: any) => [f.label, f.value, f.filled])]);
    return { tag, kind, words, submits, fields, secretForm, typable, key };
  }

  if (op === 'canType') {
    const got = item(arg.n);
    if (got.error) return got;
    const el: Element = got.it.el;
    if (kindOf(el) !== 'field') return { error: 'notfield' };
    if ((el as any).disabled) return { error: 'disabled' };
    if ((el as any).readOnly) return { error: 'readonly' };
    return { password: isPassword(el), tag: tagOf(el), editable: (el as HTMLElement).isContentEditable };
  }

  if (op === 'focused') {
    // After the click: is focus in the field (also inside a frame or a shadow root)?
    const got = item(arg.n);
    if (got.error) return got;
    let a: Element | null = topDoc.activeElement;
    for (let i = 0; a && i < 20; i++) {
      if (a === got.it.el) return { ok: true };
      if (a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      else if ((a.tagName === 'IFRAME' || a.tagName === 'FRAME') && sameDoc(a as HTMLIFrameElement)) a = sameDoc(a as HTMLIFrameElement)!.activeElement;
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
    return { ok: true };
  }

  if (op === 'unsecret') {
    // The sign-in press passed once: the form's pass is used up.
    const got = item(arg.n);
    if (got.error) return got;
    const f = formOf(got.it.el);
    if (f) S.secretForms.delete(f);
    return { ok: true };
  }

  if (op === 'choose') {
    const got = item(arg.n);
    if (got.error) return got;
    const el: Element = got.it.el;
    if (tagOf(el) !== 'select') return { error: 'notchoice' };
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
    // What shows in clear on the page: the visible text and every field's value but a password's. For the secret check.
    const parts: string[] = [];
    walk(
      topDoc.documentElement,
      [],
      (el) => {
        const tag = tagOf(el);
        if ((tag === 'input' || tag === 'textarea') && !isPassword(el)) parts.push(valueOf(el));
        return true;
      },
      (t) => parts.push(t),
      () => undefined,
    );
    parts.push(document.title);
    return { parts };
  }

  if (op === 'signature') {
    // Changes when the page's content changes: for "did the page change?".
    let n = 0;
    let len = 0;
    let h = 0;
    walk(
      topDoc.body ?? topDoc.documentElement,
      [],
      (el) => {
        if (kindOf(el)) n++;
        const v = tagOf(el) === 'input' || tagOf(el) === 'textarea' ? valueOf(el) : '';
        len += v.length;
        return true;
      },
      (t) => {
        len += t.length;
        for (let i = 0; i < t.length; i += 7) h = (h * 31 + t.charCodeAt(i)) | 0;
      },
      () => undefined,
    );
    return { sig: `${location.href}|${n}|${len}|${h}` };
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
