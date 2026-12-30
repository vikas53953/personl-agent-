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

/** Code he asked for (a fence, closed or not, or `words` in a line), or a tag: group 1 its slash, group 2 its name. */
const CODE_OR_TAG = /```[\s\S]*?(?:```|$)|`[^`\n]+`|<(\/?)([a-z][\w:-]*)\b[^<>]*>/gi;
/** End tags of the brain's own tool calls. On a line of their own they are never meant for him; an HTML end tag there may be. */
const CALL_TAG = /(?:^|:)(?:parameter|invoke|function_calls)$/i;

/**
 * Closing tags the brain got wrong (a block ended with the end tag of a quote or of a tool call, both seen 30 Dec 2026).
 * A block without an end of its own ends at the first closing tag that nothing in that block opened. Any other closing tag
 * stuck to the end of a line, with no opening tag in the message, is taken out. Pairs of tags and code stay as they are.
 */
export function closeBlocks(text: string): string {
  const tags = [...text.matchAll(CODE_OR_TAG)]
    .filter((m) => m[2] !== undefined)
    .map((m) => ({ at: m.index, end: m.index + m[0].length, close: m[1] === '/', name: m[2]!.toLowerCase() }));
  if (!tags.some((t) => t.close && t.name !== 'block')) return text;
  const cuts: { at: number; end: number; put: string }[] = [];
  tags.forEach((t, i) => {
    if (t.close || t.name !== 'block') return;
    const until = tags.findIndex((n, j) => j > i && !n.close && n.name === 'block');
    const inside = tags.slice(i + 1, until < 0 ? undefined : until);
    if (inside.some((n) => n.close && n.name === 'block')) return;
    const end = inside.find((n, j) => n.close && !inside.slice(0, j).some((o) => !o.close && o.name === n.name));
    if (end) cuts.push({ at: end.at, end: end.end, put: '</block>' });
  });
  for (const t of tags) {
    if (!t.close || t.name === 'block' || cuts.some((c) => c.at === t.at)) continue;
    if (tags.some((o) => !o.close && o.name === t.name) || !/^[ \t]*(?:\n|$)/.test(text.slice(t.end))) continue;
    const before = text.slice(0, t.at).split('\n').pop() ?? '';
    if (before.trim() === '' ? CALL_TAG.test(t.name) : /\S$/.test(before)) cuts.push({ at: t.at, end: t.end, put: '' });
  }
  for (const c of cuts.sort((x, y) => y.at - x.at)) text = text.slice(0, c.at) + c.put + text.slice(c.end);
  return text;
}

/** The reply with the block tags taken out. What the chat history and a single message hold. */
export function unblock(text: string): string {
  return closeBlocks(text)
    .replace(/\s*<\/?block>\s*/gi, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

type Piece = { text: string; whole: boolean };

/** M11: a line that is a web address and nothing else. */
const LINK_ONLY = /^<?https?:\/\/\S+>?$/i;
/** M11: a chat line without bold marks around words. The chat app shows them as plain asterisks, so they go. */
export function plain(line: string): string {
  // Only `**` that stands around words like bold does: not `2**10`, `**kwargs`, or anything inside a web address.
  // `__x__` is left alone: it cannot be told from a name such as `__init__`.
  return line.replace(/(?<![\w*/.:])(\*\*)(?=[^\s*])([^\n]*?[^\s*])\1(?![\w*/])/g, (all: string, _m: string, inner: string, at: number, whole: string) => {
    // Inside a web address nothing is touched.
    const from = whole.lastIndexOf(' ', at) + 1;
    const to = whole.indexOf(' ', at);
    return whole.slice(from, to < 0 ? undefined : to).includes('://') ? all : inner;
  });
}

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
  text = closeBlocks(text);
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
  // M11: a link that stands alone is never folded in, also when the words around it are (so it can be one message more than `max`).
  const links = poke && pieces.some((p) => p.whole && LINK_ONLY.test(p.text));
  if (!links && (long || (pieces.length > max && !pieces.some((p) => p.whole)))) {
    pieces = [{ text: pieces.map((p) => p.text).join('\n'), whole: true }];
  } else if (pieces.length > max || (links && long)) {
    // Too many pieces around a block: the chat lines on each side of it go together, the block stays alone.
    const merged: Piece[] = [];
    for (const p of pieces) {
      const last = merged[merged.length - 1];
      if (!p.whole && last && !last.whole) last.text += `\n${p.text}`;
      else merged.push({ ...p });
    }
    pieces = merged;
    // M11: still more than the cap (words, a block, words, a block): it is one answer, so it goes as one message. A lone link stays its own.
    const isLink = (p: Piece): boolean => p.whole && LINK_ONLY.test(p.text);
    if (poke && pieces.filter((p) => !isLink(p)).length > max) pieces = [{ text: pieces.filter((p) => !isLink(p)).map((p) => p.text).join('\n\n'), whole: true }, ...pieces.filter(isLink)];
  }
  const out = pieces.map((p) => p.text);
  if (tail) out.push(tail);
  return out.filter(Boolean);
}

/** Two or three short chat lines as one ("done." + "slow one, that" is one message). Longer text, a block, a list or a link stays as it is. */
export function oneLine(reply: string): string {
  const rows = reply.split('\n').map((l) => l.trim()).filter(Boolean);
  if (rows.length < 2 || rows.length > 3 || reply.length > 200 || /<\/?block>|https?:\/\/|```/i.test(reply) || rows.some((l) => /^([-*•]|\d{1,2}[.)])\s/.test(l))) return reply;
  return rows.map((l, i) => (i < rows.length - 1 && /[\p{L}\p{M}\p{N})]$/u.test(l) ? `${l}.` : l)).join(' ');
}

/** Short lines about `changes` reminders as one message: two lines for two changes, else one line (docs/feel/M12-one-speaker.md, B4). */
export function oneMessage(reply: string, changes: number): string {
  const one = oneLine(reply);
  return one !== reply && changes > 1 && reply.trim().split(/\n+/).length === 2 ? `<block>${reply.trim()}</block>` : one;
}
