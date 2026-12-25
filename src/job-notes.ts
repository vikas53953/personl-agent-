import { localIso } from './time.js';

/**
 * Hands: the facts the app gives the brain about a job's wait and its delivery, as plain words.
 *
 * A run cannot see a clock or the other runs. What it is told here is what lets it read a short
 * line of his rightly ("still?" while he waits is about the wait) and be honest afterwards about
 * what reached him, when, and how long it took. Facts only: how it words its answer is its own.
 */

/** How long, in words for the model: "a few seconds", "40 seconds", "6 minutes". */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return 'a few seconds';
  if (s < 90) return `${s} seconds`;
  return `${Math.round(s / 60)} minutes`;
}

/** How much of his request a delivery row repeats. */
const ROW_SAYS_MAX = 80;

/** "after he asked: "..."" for his own words, or "after a message he forwarded" for anything else. */
function afterWhat(what: string): string {
  if (!what.startsWith('"')) return `after ${what}`;
  const words = what.slice(1, what.endsWith('"') ? -1 : undefined);
  return `after he asked: "${words.length > ROW_SAYS_MAX ? `${words.slice(0, ROW_SAYS_MAX).trimEnd()}...` : words}"`;
}

/**
 * The line kept in the chat history for a picture or file that reached him. Later runs read it:
 * what was sent, at what time of his day, how long after which request. Never shown to him.
 * `label` is the caption of a picture or the name of a file; `what` is the job's request as the
 * app shows it to other runs (his own words in quotes, or what kind of message it was).
 * `says` (a PDF, choice 23): the words of the page it was printed from, so a later question about
 * the file can be answered from what it says.
 */
export function sentRow(kind: 'picture' | 'file', label: string, what: string, startedAt: Date, now: Date, tz: string, says = ''): string {
  const hm = localIso(now, tz).split('T')[1] ?? '';
  const text = says ? ` | what it says, for you only (he has the file; he was never shown this line): ${says}` : '';
  return `[${kind} sent${label ? `: ${label}` : ''} | ${hm}, ${span(now.getTime() - startedAt.getTime())} ${afterWhat(what)}${text}]`;
}

/** S5-L2: what goes beside a delivery. Said at the moment it matters, in the tool's answer (first PC run: three remarks and a question came beside each one). */
const BESIDE = 'Beside it your final message is a line or two at most: the detail is in what he just got.';

/** The tool's answer after a picture or file went out: that he has it, and how long he waited for it. */
export function sentSays(kind: 'picture' | 'file', startedAt: Date, now: Date, beside = true): string {
  const waited = `${span(now.getTime() - startedAt.getTime())} after he asked`;
  return kind === 'picture'
    ? `The picture is in the chat now, ${waited}. He sees it with your caption: what it shows need not be said again. At most one more line of about ten words from you, or nothing.`
    : `The file is in the chat now, ${waited}. He has it with your caption: what is in it need not be said again in your final message.${beside ? ` ${BESIDE}` : ''}`;
}

/**
 * The closing lines of the note a run gets while other work of his is still going: that the work
 * runs by itself, how long he has been waiting on it, and what a new line from him most likely is about.
 * S4-T4: a line that corrects the work ("not AWS, Azure") is named beside cancelling it, since the work
 * cannot be changed while it runs: it is ended, and the run that got the correction does the corrected thing.
 * `startedAts`: when each piece of that work began.
 */
export function waitNote(startedAts: readonly Date[], now: Date, corrects = true): string {
  const longest = Math.max(0, ...startedAts.map((t) => now.getTime() - t.getTime()));
  const waiting = `${startedAts.length > 1 ? 'up to ' : ''}${span(longest)} so far`;
  return [
    'That work goes on by itself as he first asked for it, and its result arrives in this chat on its own when it is ready. It cannot be changed from here. Do not do it again here and do not send its result from here.',
    `He is the one waiting, on you: ${waiting}. What that work has already sent him, if anything, stands in the chat as a "[... sent ...]" line. His new message came during this wait, so a short or impatient line from him is most likely about the wait itself.`,
    corrects
      ? 'Answer his new message now, and keep your words brief. If he asks how it is going, tell him from the lines above. If he wants that work cancelled or corrected, or something else instead of it, call stop_job first; what he now wants is then yours to do here.'
      : 'Answer his new message now, and keep your words brief. If he asks how it is going, tell him from the lines above. If he wants that work cancelled, or something else instead of it, call stop_job first.',
  ].join(' ');
}
