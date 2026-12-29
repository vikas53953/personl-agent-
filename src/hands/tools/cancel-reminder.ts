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

/** The reminder he means, once his own words asked for it to go (`move`: or to get another time). Nothing is changed yet; anything else is refused. */
export async function hisToDrop({ jigri, hisWords, shownJobs, afterOutside, ownAsks }: ToolRun, a: Record<string, unknown>, move = false): Promise<Reminder> {
  const n = typeof a.n === 'number' && Number.isInteger(a.n) ? a.n : undefined;
  const cmd = `/reminders cancel ${n ?? 'N'} (N from his /reminders list)${move ? ' and then the new time in a plain message' : ''}`;
  hisWords(cmd);
  // Only a number of the lines it was shown: past those it has seen nothing to pick from.
  const shown = n !== undefined && n >= 1 && n <= NOTE_MAX ? shownJobs[n - 1] : undefined;
  // Gone meanwhile (a run beside this one, a Cancel tap, or it went off): nothing to do, and the model is told so.
  const job = shown ? jigri.store.getJob(shown.id) : undefined;
  if (!job) throw new ToolRefused('There is no such number in the list you were shown, or that reminder is already gone. Nothing was changed.');
  // Its words came from outside text, so the check would see a time alone and could not tell that he means another one.
  if (job.outside && afterOutside()) throw new ToolRefused(`Nothing was changed: that reminder was written from text he did not write, and such text is in view. If he himself asked to cancel it, tell him in a few words to send ${cmd}, which always works.`);
  // Words of a reminder that came from outside text are not put in front of the check either.
  const which = `his reminder ${job.outside ? '' : `${JSON.stringify(job.text)} `}that is due ${formatWhen(job.dueAt, jigri.tz)}`;
  await ownAsks(move ? `move ${which} to another time.` : `cancel ${which}.`, cmd, true, job.outside ? [] : [`CANCEL ${n}`]);
  if (!jigri.store.getJob(job.id)) throw new ToolRefused('That reminder is already gone. Nothing was changed.');
  return job;
}

/** The reminder goes, and the app's line for it is kept. Back: its words as they may be told to the brain, and that line. */
export function dropIt({ jigri, state, own, cancelledOne }: ToolRun, job: Reminder): { words: string; line: string } {
  cancelledOne(job);
  state.acted = true;
  // The app's own line under the reply, and so in the chat the model reads, once (reminders() writes its own for /reminders).
  // The words of a reminder that came from outside text are not handed back to the brain, and the run counts as having read such text from here on.
  const words = job.outside ? `the reminder due ${formatWhen(job.dueAt, jigri.tz)}` : job.text;
  if (job.outside) {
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
  const { jigri, news, tellNews, afterNews } = run;
  besideIt(run, a);
  const job = await hisToDrop(run, a);
  const { words, line } = dropIt(run, job);
  if (news) {
    news.heard(a.lang, a.rest);
    news.wasCancelled({ at: job.dueAt, repeat: job.repeat, ...(job.outside ? {} : { text: job.text }) }, line);
    await tellNews();
    return afterNews(`cancelled ${words}`);
  }
  if (jigri.feel.poke && jigri.feel.reminderVoice === 'brain') return `Cancelled: ${words}, due ${formatWhen(job.dueAt, jigri.tz)}. He sees only what you write. If he is moving it, set the new one and tell him only the new time; if not, tell him in a few words that it is gone.`;
  if (jigri.feel.poke) return `Cancelled: ${words}. Tell him in a few words of your own ("done, 7pm one is gone"). When he was moving it to another time, set the new one and say only the new time ("8pm it is").`;
  return `Cancelled. The app shows him this line under your reply, so do not repeat it: ${line}`;
};
