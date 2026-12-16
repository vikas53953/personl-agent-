/**
 * Several short chat bubbles per reply (the owner's "Sharp Friend" prompt, 13 Dec 2026).
 * Each line the model writes for a chat reply goes out as its own message, the way a person
 * texts. A long answer, a list, code or steps stay in ONE message: the model wraps them in
 * <block>...</block>, and a run of list lines is kept together even without the tags.
 * The app's own lines ("Reminder set: ...") are one bubble of their own, after the model's words.
 * The caller says which lines are the app's; nothing here guesses that from the wording.
 */

export const MAX_BUBBLES = 4;
/** M11: the cap when texting like Poke. */
export const MAX_BUBBLES_POKE = 3;
/** Chat lines together longer than this, written without the tags, are an answer, not banter: one message. */
const MAX_CHAT_CHARS = 600;

const BLOCK = /<block>([\s\S]*?)<\/block>/gi;
const STRAY_TAG = /<\/?block>/gi;
/** A numbered or dashed item, a code line, or a table row. Two or more in a row are one list. */
const LISTY = /^\s*(\d{1,2}[.)]\s|[-*•]\s|```|\||\$ |> )/;
/** A short "label: value" line ("din 1: beach"). Three or more in a row are one list. */
const LABEL = /^[^:\n]{1,20}:\s+\S/;

/** The reply with the block tags taken out. What the chat history and a single message hold. */
export function unblock(text: string): string {
  return text
    .replace(/\s*<\/?block>\s*/gi, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type Piece = { text: string; whole: boolean };

/** M11: a line that is a web address and nothing else. */
const LINK_ONLY = /^<?https?:\/\/\S+>?$/i;
/** M11: bold or italic marks around words. The chat app shows them as plain asterisks, so they go. */
const plain = (line: string): string => line.replace(/(\*\*|__)(?=\S)([^*_\n]+?)(?<=\S)\1/g, '$2');

/** Runs of list lines become one piece each. */
function lines(part: string): Piece[] {
  const rows = part
    .replace(STRAY_TAG, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const out: Piece[] = [];
  for (let i = 0; i < rows.length; ) {
    let j = i;
    while (j < rows.length && LISTY.test(rows[j]!)) j++;
    if (j - i < 2) {
      j = i;
      while (j < rows.length && LABEL.test(rows[j]!)) j++;
      if (j - i < 3) j = i;
    }
    if (j > i) {
      // The line that leads into a list ("three things:") stays with it.
      const lead = out[out.length - 1];
      const head = lead && !lead.whole && lead.text.endsWith(':') ? `${out.pop()!.text}\n` : '';
      out.push({ text: head + rows.slice(i, j).join('\n'), whole: true });
    }
    else out.push({ text: rows[i]!, whole: false });
    i = Math.max(j, i + 1);
  }
  return out;
}

/**
 * The messages one reply goes out as, in order. Never empty for non-empty text; joined with
 * a line break they are the reply itself (with the tags gone), so nothing is lost or reordered.
 * `app` are the app's own lines the text ends with.
 */
/**
 * `poke` (M11, texting like Poke): a link on a line of its own is always its own message and never folded into
 * the words around it, and bold marks are taken off chat lines.
 */
export function bubbles(text: string, app: string[] = [], max: number = MAX_BUBBLES, poke = false): string[] {
  const tail = app.filter(Boolean).join('\n');
  if (tail && text.endsWith(tail)) text = text.slice(0, text.length - tail.length);
  // A block he never closed runs to the end.
  if ((text.match(/<block>/gi)?.length ?? 0) > (text.match(/<\/block>/gi)?.length ?? 0)) text += '</block>';

  let pieces: Piece[] = [];
  let tagged = false;
  let at = 0;
  for (const m of text.matchAll(BLOCK)) {
    pieces.push(...lines(text.slice(at, m.index)));
    const inner = (m[1] ?? '').replace(STRAY_TAG, '').trim();
    if (inner) {
      pieces.push({ text: inner, whole: true });
      tagged = true;
    }
    at = m.index + m[0].length;
  }
  pieces.push(...lines(text.slice(at)));
  if (poke) pieces = pieces.map((p) => (p.whole ? p : LINK_ONLY.test(p.text) ? { text: p.text.replace(/^<|>$/g, ''), whole: true } : { text: plain(p.text), whole: false }));

  const loose = pieces.filter((p) => !p.whole);
  const long = !tagged && loose.reduce((n, p) => n + p.text.length, 0) > MAX_CHAT_CHARS;
  if (long || (pieces.length > max && !pieces.some((p) => p.whole))) {
    pieces = [{ text: pieces.map((p) => p.text).join('\n'), whole: true }];
  } else if (pieces.length > max) {
    // Too many pieces around a block: the chat lines on each side of it go together, the block stays alone.
    const merged: Piece[] = [];
    for (const p of pieces) {
      const last = merged[merged.length - 1];
      if (!p.whole && last && !last.whole) last.text += `\n${p.text}`;
      else merged.push({ ...p });
    }
    pieces = merged;
  }
  const out = pieces.map((p) => p.text);
  if (tail) out.push(tail);
  return out.filter(Boolean);
}
