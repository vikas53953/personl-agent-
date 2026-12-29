import { ToolRefused } from '../../agent/hands-host.js';
import { NOTE_MAX } from '../../reminders.js';
import { restOf } from '../../reminder-says.js';
import { formatWhen } from '../../time.js';
import type { Tool, ToolRun } from '../tool-run.js';
import type { Store } from '../../store.js';

type Reminder = NonNullable<ReturnType<Store['getJob']>>;

/** What else his message asks, as the brain says with each call. A call that leaves it out counts as something, so nothing is put together then. */
export function besideIt({ state }: ToolRun, a: Record<string, unknown>): void {
  state.beside = (state.beside ?? '') + (typeof a.rest === 'string' ? restOf(a.rest) : '?');
}

/** After the cancels and moves of this run that came before. */
export function inLine<T>(state: ToolRun['state'], one: () => Promise<T>): Promise<T> {
  const next = state.cancelLine.then(one);
  state.cancelLine = next.then(() => undefined, () => undefined);
  return next;
}

/** The reminder he means, once his own words asked for it to go (`move`: or to get another time). Nothing is changed yet; anything else is refused. */
export async function hisToDrop({ jigri, m, hisWords, shownJobs, before, holdOnce, afterOutside, ownAsks }: ToolRun, a: Record<string, unknown>, move = false): Promise<Reminder> {
  const n = typeof a.n === 'number' && Number.isInteger(a.n) ? a.n : undefined;
  const cmd = `/reminders cancel ${n ?? 'N'} (N from his /reminders list)${move ? ' and then the new time in a plain message' : ''}`;
  hisWords(cmd);
  // Only a number of the lines it was shown: past those it has seen nothing to pick from.
  const shown = n !== undefined && n >= 1 && n <= NOTE_MAX ? shownJobs[n - 1] : undefined;
  // Gone meanwhile (a run beside this one, a Cancel tap, or it went off): nothing to do, and the model is told so.
  const job = shown ? jigri.store.getJob(shown.id) : undefined;
  if (!job) throw new ToolRefused('There is no such number in the list you were shown, or that reminder is already gone. Nothing was changed.');
  // Carried on after a restart: the run that was cut off had already cancelled for these same words of his. Held back once.
  if (before.cancelled && holdOnce('cancel', String(job.id))) {
    throw new ToolRefused(`Not ${move ? 'moved' : 'cancelled'}. Before the restart this same message of his already had ${before.cancelled === 1 ? 'one reminder' : `${before.cancelled} reminders`} cancelled or moved: gone from the list you were shown. Only if his message asks for a further one to ${move ? 'move' : 'go'}, call the tool once more.`);
  }
  // Its words came from outside text, so the check would see a time alone and could not tell that he means another one.
  if (job.outside && afterOutside()) throw new ToolRefused(`Nothing was changed: that reminder was written from text he did not write, and such text is in view. If he himself asked to cancel it, tell him in a few words to send ${cmd}, which always works.`);
  // Words of a reminder that came from outside text are not put in front of the check either.
  const which = `his reminder ${job.outside ? '' : `${JSON.stringify(job.text)} `}that is due ${formatWhen(job.dueAt, jigri.tz)}`;
  // Carried on after a restart: the check beside the answer sees the list as it is now and cannot know what the cut-off run took from it, so its line does not count then.
  const already = before.cancelled ? (jigri.work.steps(m).cancelled ?? before.cancelled) : 0;
  const gone = already ? ` For this same message the app has already cancelled ${already === 1 ? 'one other reminder' : `${already} other reminders`}: say YES only when it asks for one more than that.` : '';
  await ownAsks(`${move ? `move ${which} to another time.` : `cancel ${which}.`}${gone}`, cmd, true, job.outside || gone ? [] : [`CANCEL ${n}`]);
  if (!jigri.store.getJob(job.id)) throw new ToolRefused('That reminder is already gone. Nothing was changed.');
  return job;
}

/** The reminder goes, and the app's line for it is kept. Back: its words as they may be told to the brain, and that line. */
export function dropIt({ jigri, m, state, own, cancelledOne }: ToolRun, job: Reminder): { words: string; line: string } {
  // Gone and on record in one step: a kill between the two would have the next run cancel one more.
  jigri.store.together(() => {
    cancelledOne(job);
    jigri.work.cancelled(m);
  });
  state.acted = true;
  // The app's own line under the reply, and so in the chat the model reads, once (reminders() writes its own for /reminders).
  // The words of a reminder that came from outside text are not handed back to the brain, and the run counts as having read such text from here on.
  const words = job.outside ? `the reminder due ${formatWhen(job.dueAt, jigri.tz)}` : job.text;
  if (job.outside) {
    jigri.work.sawOutside(m);
    state.outside = true;
    state.fromUntrusted = true;
  }
  const line = `Cancelled: ${words}`;
  own.lines.push(line);
  jigri.store.audit('job', 'hands: a reminder cancelled on his ask');
  return { words, line };
}

/** The tool cancel_reminder, and the action cancel of the tool reminder. */
export const cancelReminderTool: Tool = async (run, a) => {
  const { jigri, before, state } = run;
  besideIt(run, a);
  const one = async (): Promise<{ job: Reminder; words: string; line: string }> => {
    const job = await hisToDrop(run, a);
    return { job, ...dropIt(run, job) };
  };
  // Carried on after a restart: one after the other, so each check is told how many are gone already.
  const { job, words, line } = await (before.cancelled ? inLine(state, one) : one());
  if (jigri.feel.poke) return `Cancelled: ${words}, due ${formatWhen(job.dueAt, jigri.tz)}. He sees only what you write. If he is moving it, set the new one and tell him only the new time; if not, tell him in a few words that it is gone.`;
  return `Cancelled. The app shows him this line under your reply, so do not repeat it: ${line}`;
};
