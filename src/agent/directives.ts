/** Every directive the model can write. The app acts on some of them, and only in turns that allow it. */
export const DIRECTIVES = /\[\[(REMIND|REMEMBER|FORGET|SEARCH|MAIL|CALENDAR|SEND_MAIL|ADD_EVENT|CHOICES|REACT|FOLLOWUP)\b.*?\]\]/gs;

/** One that was cut off before its closing brackets. */
export const UNCLOSED = /\[\[(REMIND|REMEMBER|FORGET|SEARCH|MAIL|CALENDAR|SEND_MAIL|ADD_EVENT|CHOICES|REACT|FOLLOWUP)\b[\s\S]*$/;

export type DirectiveName = 'REMIND' | 'REMEMBER' | 'FORGET' | 'SEARCH' | 'MAIL' | 'CALENDAR' | 'SEND_MAIL' | 'ADD_EVENT' | 'CHOICES' | 'REACT' | 'FOLLOWUP';

export interface Directive {
  name: DirectiveName;
  /** The JSON object text, exactly as written. */
  json: string;
  /** Where the whole `[[NAME {...}]]` starts and ends (end is exclusive). */
  start: number;
  end: number;
}

const HEAD = /\[\[(REMIND|REMEMBER|FORGET|SEARCH|MAIL|CALENDAR|SEND_MAIL|ADD_EVENT|CHOICES|REACT|FOLLOWUP)\b\s*/g;

/**
 * The end of the JSON object that starts at `from` (a `{`), read string by string,
 * so a `]]` or a brace inside a quoted value does not end it. -1 when it never closes.
 */
function objectEnd(text: string, from: number): number {
  let depth = 0;
  let inString = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Finds `[[NAME {json}]]` lines with a string-aware scan: `]]` inside a JSON string,
 * such as a mail body, does not end the directive. A head with no object after it, or
 * an object that is not followed by `]]`, is not a directive here (the regexes above
 * still catch it for removal). Directives found do not overlap.
 */
export function findDirectives(text: string, names?: readonly DirectiveName[]): Directive[] {
  const out: Directive[] = [];
  const head = new RegExp(HEAD.source, 'g');
  for (let m = head.exec(text); m; m = head.exec(text)) {
    const name = m[1] as DirectiveName;
    const open = m.index + m[0].length;
    if (text[open] !== '{') continue;
    const close = objectEnd(text, open);
    if (close < 0) continue;
    const tail = /^\s*\]\]/.exec(text.slice(close, close + 64));
    if (!tail) continue;
    const end = close + tail[0].length;
    if (!names || names.includes(name)) out.push({ name, json: text.slice(open, close), start: m.index, end });
    head.lastIndex = end; // the next one starts after this one, never inside its JSON
  }
  return out;
}

/** The text with the given directives cut out. */
export function cut(text: string, found: Directive[]): string {
  let out = '';
  let at = 0;
  for (const d of found) {
    out += text.slice(at, d.start);
    at = d.end;
  }
  return out + text.slice(at);
}

/**
 * Removes every directive, including ones hidden inside each other, so none
 * reaches the owner or the stored chat. A tainted turn's reply goes through
 * this and nothing else: no directive in it is ever applied.
 */
export function clean(text: string): string {
  // Whole directives first, read string by string, so a `]]` inside a value leaves no tail behind.
  let out = cut(text, findDirectives(text));
  for (;;) {
    // Each pass removes at least one whole directive, so this ends.
    const next = out.replace(DIRECTIVES, '');
    if (next === out) break;
    out = next;
  }
  // One that was cut off before its closing brackets goes too, to the end of the text.
  out = out.replace(UNCLOSED, '');
  return out.replace(/\[(?=\[)/g, '[ ').replace(/\n{3,}/g, '\n\n').trim();
}
