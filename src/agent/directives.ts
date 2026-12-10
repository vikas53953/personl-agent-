/** Every directive the model can write. The app acts on some of them, and only in turns that allow it. */
export const DIRECTIVES = /\[\[(REMIND|REMEMBER|FORGET|SEARCH|MAIL|CALENDAR)\b.*?\]\]/gs;

/** One that was cut off before its closing brackets. */
export const UNCLOSED = /\[\[(REMIND|REMEMBER|FORGET|SEARCH|MAIL|CALENDAR)\b[\s\S]*$/;

/**
 * Removes every directive, including ones hidden inside each other, so none
 * reaches the owner or the stored chat. A tainted turn's reply goes through
 * this and nothing else: no directive in it is ever applied.
 */
export function clean(text: string): string {
  let out = text;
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
