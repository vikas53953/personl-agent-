/**
 * Several short chat bubbles per reply (the owner's "Sharp Friend" prompt, 13 Dec 2026).
 * Each line the model writes for a chat reply goes out as its own message, the way a person
 * texts. A long answer, a list, code or steps stay in ONE message: the model wraps them in
 * <block>...</block>, and anything that looks like one is kept together even without the tags.
 * The app's own lines ("Reminder set: ...") are one bubble of their own, after the model's words.
 */

export const MAX_BUBBLES = 4;
/** Chat lines together longer than this are an answer, not banter: one message. */
const MAX_CHAT_CHARS = 600;

const BLOCK = /<block>([\s\S]*?)<\/block>/gi;
const STRAY_TAG = /<\/?block>/gi;
/** Lines the app writes itself. They stay together, under the model's words. */
const APP_LINE =
  /^(Reminder set|Reminder|Saved|Forgot|Removed|Cancelled|Done|Snoozed to [^:]*|Card shown|Card result|You chose|Stopped|Sources|Careful)\b[^\n]{0,40}?:|^(I could not |To cancel |To remove |There is no )/;
/** A numbered or dashed item, a code line, or a table row: part of a block, never a bubble. */
const LISTY = /^\s*(\d{1,2}[.)]\s|[-*•]\s|```|\||\$ |> )/;

/** The reply with the block tags taken out. What the chat history and a single message hold. */
export function unblock(text: string): string {
  return text
    .replace(/\s*<\/?block>\s*/gi, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The messages one reply goes out as, in order. Never empty for non-empty text; joined with
 * a line break they are the reply itself (with the tags gone), so nothing is lost or reordered.
 */
export function bubbles(text: string): string[] {
  const chat: string[] = [];
  const app: string[] = [];
  let blocks = 0;
  let listy = false;
  let at = 0;
  const plain = (part: string) => {
    for (const raw of part.replace(STRAY_TAG, '').split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      if (app.length > 0 || APP_LINE.test(line)) app.push(line); // once the app's lines start, the rest is theirs
      else {
        if (LISTY.test(line)) listy = true;
        chat.push(line);
      }
    }
  };
  for (const m of text.matchAll(BLOCK)) {
    plain(text.slice(at, m.index));
    const inner = (m[1] ?? '').replace(STRAY_TAG, '').trim();
    if (inner) {
      if (app.length > 0) app.push(inner);
      else chat.push(inner);
      blocks++;
    }
    at = m.index + m[0].length;
  }
  plain(text.slice(at));

  // More than four pieces, a list or a long answer written without the tags: one message, as before.
  const long = chat.reduce((n, c) => n + c.length, 0) > MAX_CHAT_CHARS && blocks === 0;
  const out = chat.length > MAX_BUBBLES || (listy && blocks === 0) || long ? [chat.join('\n')] : chat;
  if (app.length > 0) out.push(app.join('\n'));
  return out.filter(Boolean);
}
