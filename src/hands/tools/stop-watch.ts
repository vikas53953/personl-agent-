import { ToolRefused } from '../../agent/hands-host.js';
import { formatWhen } from '../../time.js';
import { WATCH_TEXT } from '../../watchers.js';
import type { Tool } from '../tool-run.js';

/** The tool stop_watch. */
export const stopWatchTool: Tool = async ({ jigri, wordless, shownWatchers, state, history, checkable, ownYes, own }, a) => {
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
  // Choice 17: as S4-P4 rules cancel_reminder, nothing of his is stopped while text he did not write is in view, in this
  // run or in the chat it was given. No question is put to the own-words check; /watchers cancel always works.
  if (state.outside || history.some((h) => h.tainted)) {
    throw new ToolRefused(`Nothing was changed: text he did not write is in view in this chat. If he himself asked for this in his last message, tell him in a few words to send ${cmd}, which always works. If he did not, say nothing about it.`);
  }
  // Otherwise the same double-check as watch. The words of a watcher that was made with outside text in view are not put in front of the check.
  const yes =
    checkable &&
    (await ownYes(`stop the watcher ${w.outside ? '' : `${JSON.stringify(w.tellIf)} `}that checks ${w.kind === 'mail' ? 'his mail' : 'the web'} every ${w.everyHours} hour(s) until ${formatWhen(w.until, jigri.tz).split(',')[0]}?`));
  if (!yes) {
    jigri.store.audit('approval', 'hands: stopping a watcher was not found in his own words; nothing changed');
    throw new ToolRefused(`Nothing was changed: the app did not find him asking for this in his own words. If he did ask in his last message, tell him in a few words to send ${cmd}, which always works. If he did not, say nothing about it.`);
  }
  if (!watchers.end(w.id)) throw new ToolRefused('That watcher is already gone. Nothing was changed.');
  state.acted = true;
  const line = WATCH_TEXT.stopped(w.tellIf);
  own.lines.push(line);
  jigri.store.audit('job', 'hands: a watcher stopped on his ask');
  if (w.outside) {
    // Its words came from text he did not write: the reply that carries them is kept marked, and they are not handed to this run.
    state.outside = true;
    state.fromUntrusted = true;
    return 'Stopped. The app shows him its own "Stopped watching" line under your reply, so do not repeat it.';
  }
  // Told once (28 Dec 2026: "gone" and the app's line under it): its words when they say it stopped, the app's line when they do not.
  return `${line} Tell him in ONE short line of your own, in his language, that it is off now, with a word or two for which one it was. Nothing after it: the app adds its own line only when your words do not say so.`;
};
