import { ToolRefused } from '../../agent/hands-host.js';
import { extractReminders, sameDue, sameErrand } from '../../reminders.js';
import { storedSays } from '../../reminder-says.js';
import { formatWhen } from '../../time.js';
import type { Tool } from '../tool-run.js';
import { besideIt, cancelReminderTool, dropIt, hisToDrop, inLine } from './cancel-reminder.js';
import { setReminderTool } from './set-reminder.js';

/** "just tomorrow", "once", "ek baar": one day of a repeating reminder is meant, not all of them. */
const ONE_DAY = /\b(?:once|this time|ek baar|(?:just|only|sirf|bas)\s+(?:for\s+)?(?:today|tonight|tomorrow|this|aaj|kal))\b/i;

/**
 * A reminder gets another time: both halves happen or neither. First his own words must ask for the old one to move, then the new one
 * is set from his own words as every reminder is, and only when it stands does the old one go. Never a card: a tap later would leave two.
 */
const moveIt: Tool = async (run, a) => {
  const { jigri, state, own, before, shownJobs, spansFrom, carriedOn, act, keepRepeat, ownerText } = run;
  const span = typeof a.in_minutes === 'number' ? { in_minutes: a.in_minutes } : {};
  const asked = extractReminders(`[[REMIND ${JSON.stringify({ at: a.at, ...span, text: 'x' })}]]`, jigri.tz, jigri.now(), spansFrom, carriedOn).requests[0];
  if (!asked) throw new ToolRefused('Nothing was changed: move needs at, the new local time as YYYY-MM-DDTHH:MM, and it must lie ahead.');
  // Carried on after a restart: the run that was cut off had set what his words ask for. Then this move is done, or only its old half is left.
  const stands = before.own && typeof a.n === 'number' ? shownJobs[a.n - 1] : undefined;
  if (stands && sameDue(stands.dueAt, asked.at)) return `Nothing to change: it already comes ${formatWhen(stands.dueAt, jigri.tz)}, moved for this same message before the restart. Tell him that time once, in a few words.`;
  const old = await hisToDrop(run, a, true);
  if (old.repeat !== 'none' && ONE_DAY.test(ownerText)) throw new ToolRefused('Nothing was changed: that reminder repeats and he speaks of one day only, while a move changes every day. Ask him in a few words: move it for good, or keep it and set one extra for that day.');
  besideIt(run, a);
  const json = { at: a.at, ...span, repeat: old.repeat, text: old.outside ? 'the reminder he moved' : old.text, urgent: old.urgent };
  const twin = before.own ? jigri.store.pendingJobs().find((j) => j.id !== old.id && !state.movedTo.has(j.id) && sameDue(j.dueAt, asked.at) && (old.outside || sameErrand(old.text, j.text))) : undefined;
  if (twin) {
    state.movedTo.add(twin.id);
    if (old.repeat !== 'none' && twin.repeat === 'none') await keepRepeat(twin.id, old.repeat);
    if (jigri.store.getJob(old.id)) dropIt(run, old);
    return `Moved: it now comes ${formatWhen(twin.dueAt, jigri.tz)}, and the old time is gone. He sees only what you write: tell him the new day and time once, in a few words, and do not mention the old one.`;
  }
  let said = await act('REMIND', json, true);
  // The one that now stands for the old: about the same thing, first at the time asked for, then at the time his own words were read as.
  // Its time alone is not enough: another reminder of this message can fall on it. Words he did not write are not compared.
  const open = own.set.map((r, i) => ({ r, id: own.ids[i]! })).filter(({ id }) => id !== old.id && !state.movedTo.has(id) && jigri.store.getJob(id) !== undefined);
  const fits = old.outside ? open.filter(({ r }) => sameDue(r.at, asked.at)) : open.filter(({ r }) => sameErrand(old.text, r.text));
  const next = fits.find(({ r }) => sameDue(r.at, asked.at)) ?? fits[0];
  if (!next) {
    const set = open.map(({ r }) => storedSays(r, jigri.tz));
    throw new ToolRefused(
      `The reminder ${old.outside ? '' : `${JSON.stringify(old.text)} `}due ${formatWhen(old.dueAt, jigri.tz)} stays as it was: the app found no new time for it in his own words. ${
        set.length > 0 ? `Set in this message, from his own words: ${set.join(' | ')}. Do not cancel the old one: tell him what is set, and ask in a few words if that is the same thing or when the old one should come.` : 'Ask him for the new time in a few words.'
      }`,
    );
  }
  state.movedTo.add(next.id);
  if (old.repeat !== 'none' && next.r.repeat === 'none') {
    await keepRepeat(next.id, old.repeat);
    said = await act('REMIND', json, true);
  }
  // Another run beside this one, or a Cancel tap, can have taken it away meanwhile.
  if (jigri.store.getJob(old.id)) dropIt(run, old);
  return `${said} It was a move and the old time, ${formatWhen(old.dueAt, jigri.tz)}, is gone with it: do not mention that one.`;
};

/** Carried on after a restart: one move after the other, so each check is told how many are done already. */
const move: Tool = (run, a, name) => (run.before.cancelled ? inLine(run.state, () => moveIt(run, a, name)) : moveIt(run, a, name));

/** The tool reminder: set_reminder, cancel_reminder and a move, by its action (docs/feel/M12-tools.md). */
export const reminderTool: Tool = async (run, a, name) => {
  if (a.action === 'set') {
    if (typeof a.at !== 'string' || typeof a.text !== 'string' || !a.text.trim()) throw new ToolRefused('Nothing was set: set needs at (YYYY-MM-DDTHH:MM) and text.');
    return setReminderTool(run, a, name);
  }
  if (a.action === 'cancel') return cancelReminderTool(run, a, name);
  if (a.action === 'move') return move(run, a, name);
  throw new ToolRefused('Nothing was changed: action is one of set, move, cancel.');
};
