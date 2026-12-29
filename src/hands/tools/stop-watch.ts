import { ToolRefused } from '../../agent/hands-host.js';
import { formatWhen } from '../../time.js';
import { WATCH_TEXT } from '../../watchers.js';
import type { Tool, ToolRun } from '../tool-run.js';

/** Words that name no watcher by themselves. */
const SMALL = new Set('a an the is are was be on in of to for about when there it its that this one and or me my i you'.split(' '));
const words = (text: string): string[] => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/**
 * A watcher whose sentence was written while text he did not write was in view: only those of its words that he typed himself
 * may stand in front of the own-words check, so a stranger's words never do. '' when they do not tell it from his `others`:
 * the check could then not notice that the run picked the wrong number.
 */
export function inHisWords(tellIf: string, hisLines: string[], others: string[]): string {
  const low = (texts: string[]): Set<string> => new Set(texts.flatMap(words).map((w) => w.toLowerCase()));
  const his = low(hisLines);
  const theirs = low(others);
  const kept = words(tellIf).filter((w) => his.has(w.toLowerCase()));
  return kept.some((w) => !SMALL.has(w.toLowerCase()) && !theirs.has(w.toLowerCase())) ? kept.join(' ') : '';
}

const typedByHim = (run: ToolRun): string[] => [...run.history.filter((h) => h.role === 'user' && !h.tainted).map((h) => h.text), run.ownerText];

/** The tool stop_watch. */
export const stopWatchTool: Tool = async (run, a) => {
  const { jigri, m, wordless, hisWords, shownWatchers, before, holdOnce, state, afterOutside, checkable, ownYes, own } = run;
  const watchers = jigri.watchers;
  if (!watchers) throw new ToolRefused('Watchers are not switched on in this setup. Tell him so once.');
  const n = typeof a.n === 'number' && Number.isInteger(a.n) ? a.n : undefined;
  const cmd = `/watchers cancel ${n ?? 'N'} (N from his /watchers list)`;
  const noWords = wordless();
  if (noWords) throw new ToolRefused(`Nothing was changed: ${noWords}. If he himself asked for this in his last message, tell him in a few words to send ${cmd}, which always works. If he did not, say nothing about it.`);
  // Only a number of the lines this run was shown (S5-W7), and only a watcher that is still there.
  const shown = n !== undefined && n >= 1 ? shownWatchers[n - 1] : undefined;
  const w = shown ? jigri.store.getWatcher(shown.id) : undefined;
  if (!w || w.status !== 'active') throw new ToolRefused(`There is no such number in the list you were shown, or that watcher is already gone. Nothing was changed. He can also send ${cmd}.`);
  // Text that came in with this very message (a photo, a page read for it) still refuses, as for cancel_reminder.
  hisWords(cmd);
  // Carried on after a restart: the run that was cut off had already ended one for these same words of his. Held back once.
  const had = before.dropped?.watcher;
  if (had && holdOnce('stop watch', String(w.id))) {
    throw new ToolRefused(`Not stopped. Before the restart this same message of his already had ${had === 1 ? 'one watcher' : `${had} watchers`} ended: gone from the list you were shown. Only if his message asks for a further one to go, call the tool once more.`);
  }
  // 28 Dec 2026, in his real Telegram: a news answer hours earlier in the chat made "drop that india news one" a refusal. As for
  // cancel_reminder since 25 Dec, an earlier answer written from the web is no reason to refuse what he types now: the check
  // reads his own typed lines alone, goes by his last message, and only its plain yes stops anything.
  const others = shownWatchers.filter((o) => o.id !== w.id && jigri.store.getWatcher(o.id)?.status === 'active').map((o) => o.tellIf);
  const named = w.outside ? inHisWords(w.tellIf, typedByHim(run), others) : w.tellIf;
  if (!named && others.length > 0) throw new ToolRefused(`Nothing was changed: he has more than one watcher and the app cannot tell from his own words which one he means. Tell him in a few words to send ${cmd}, which always works.`);
  const yes =
    checkable &&
    (await ownYes(`stop the watcher ${named ? `${JSON.stringify(named)} ` : ''}that checks ${w.kind === 'mail' ? 'his mail' : 'the web'} every ${w.everyHours} hour(s) until ${formatWhen(w.until, jigri.tz).split(',')[0]}?`, afterOutside()));
  if (!yes) {
    jigri.store.audit('approval', 'hands: stopping a watcher was not found in his own words; nothing changed');
    throw new ToolRefused(`Nothing was changed: the app did not find him asking for this in his own words. If he did ask in his last message, tell him in a few words to send ${cmd}, which always works. If he did not, say nothing about it.`);
  }
  // Gone and on record in one step, as for a reminder.
  let gone = false;
  jigri.store.together(() => {
    gone = watchers.end(w.id) !== undefined;
    if (gone) jigri.work.dropped(m, 'watcher');
  });
  if (!gone) throw new ToolRefused('That watcher is already gone. Nothing was changed.');
  state.acted = true;
  const line = WATCH_TEXT.stopped(w.tellIf);
  own.lines.push(line);
  jigri.store.audit('job', 'hands: a watcher stopped on his ask');
  if (w.outside) {
    // Its words came from text he did not write: the reply that carries them is kept marked, and they are not handed to this run.
    jigri.work.sawOutside(m);
    state.outside = true;
    state.fromUntrusted = true;
    return 'Stopped. The app shows him its own "Stopped watching" line under your reply, so do not repeat it.';
  }
  // Told once (28 Dec 2026: "gone" and the app's line under it): its words when they say it stopped, the app's line when they do not.
  return `${line} Tell him in ONE short line of your own, in his language, that it is off now, with a word or two for which one it was. Nothing after it: the app adds its own line only when your words do not say so.`;
};
