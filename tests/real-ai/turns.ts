import { TEXT } from '../../src/app.js';
import { reactedLine } from '../../src/feel.js';
import type { Store } from '../../src/store.js';

// Counting what the owner got, for the real-AI suites.
//
// One reply can go out as several short messages (bubbles, src/bubbles.ts), so a count of
// messages counts bubbles, not answers. Two things the app already keeps tell them apart,
// with no hook in the app:
// - the chat history the model reads keeps a reply as ONE assistant row, the bubbles joined
//   by line breaks (src/app.ts say()). A question with choice buttons after a few bubbles is
//   two rows (the lines before it, then the question), so rows are compared by their text,
//   never counted as answers;
// - the app logs one 'model' audit row for each model reply it got.
// So "one answer" is: one model call, and every message he saw, joined, is the text of the
// rows stored for that turn. Command answers (/reminders) and the slow-reply notices are not
// kept in the chat history.

/** The app's slow-reply notices. They are not an answer and the chat history never keeps them. */
export const NOTICES: readonly string[] = [TEXT.working, TEXT.brainRetry];
export const withoutNotices = (texts: string[]): string[] => texts.filter((t) => !NOTICES.includes(t));

const ALL = 1_000_000;
const modelRows = (store: Store) => store.auditRows().filter((r) => r.kind === 'model').length;

/** Where the chat history and the model-call log stand now. */
export interface Mark {
  chat: number;
  calls: number;
}

export function mark(store: Store): Mark {
  return { chat: store.recentMessages(ALL).length, calls: modelRows(store) };
}

/** Model replies the app got since `at`. One per answer on the plain chat path (a web lookup takes two). */
export function modelCallsSince(store: Store, at: Mark): number {
  return modelRows(store) - at.calls;
}

/** What the app stored as its own answers since `at`, oldest first. */
export function answersSince(store: Store, at: Mark): string[] {
  return store
    .recentMessages(ALL)
    .slice(at.chat)
    .filter((t) => t.role === 'assistant')
    .map((t) => t.text);
}

/** An answer that is only an emoji on his message: the chat keeps "Reacted: X", and no message goes out. */
const REACTED = new RegExp(`^${reactedLine('')}\\S+$`, 'u');

/**
 * Undefined when the messages he saw (notices left out) are exactly the stored answers, in
 * order, however many bubbles each went out as. Otherwise a line that shows both, for the
 * failure message.
 */
export function strayMessages(seen: string[], answers: string[]): string | undefined {
  const shown = withoutNotices(seen);
  const sent = answers.filter((a) => !REACTED.test(a));
  if (shown.join('\n') === sent.join('\n')) return undefined;
  return `messages: ${shown.map((t) => JSON.stringify(t)).join(' | ')}\nstored answers: ${answers.map((t) => JSON.stringify(t)).join(' | ')}`;
}
