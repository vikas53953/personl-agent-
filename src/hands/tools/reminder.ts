import { ToolRefused } from '../../agent/hands-host.js';
import { extractReminders, sameDue, sameThing } from '../../reminders.js';
import { formatWhen } from '../../time.js';
import type { Tool } from '../tool-run.js';
import { cancelReminderTool, dropIt, hisToDrop } from './cancel-reminder.js';
import { setReminderTool } from './set-reminder.js';

/**
 * A reminder gets another time: both halves happen or neither. First his own words must ask for the old one to move, then the new one
 * is set from his own words as every reminder is, and only when it stands does the old one go. Never a card: a tap later would leave two.
 */
const move: Tool = async (run, a) => {
  const { jigri, state, own, job: work, news, act, tellNews, afterNews } = run;
  const span = typeof a.in_minutes === 'number' ? { in_minutes: a.in_minutes } : {};
  const asked = extractReminders(`[[REMIND ${JSON.stringify({ at: a.at, ...span, text: 'x' })}]]`, jigri.tz, jigri.now(), work.startedAt).requests[0];
  if (!asked) throw new ToolRefused('Nothing was changed: move needs at, the new local time as YYYY-MM-DDTHH:MM, and it must lie ahead.');
  const old = await hisToDrop(run, a, true);
  news?.heard(a.lang, a.rest);
  const said = await act('REMIND', { at: a.at, ...span, repeat: old.repeat, text: old.outside ? 'the reminder he moved' : old.text, urgent: old.urgent }, true);
  // The one that now stands for the old: at the time asked for, or, when his own words were read as another time, about the same thing.
  const open = own.set.map((r, i) => ({ r, id: own.ids[i]! })).filter(({ id }) => id !== old.id && !state.movedTo.has(id) && jigri.store.getJob(id) !== undefined);
  const same = open.filter(({ r }) => !old.outside && sameThing(old.text, r.text));
  const next = same.find(({ r }) => sameDue(r.at, asked.at)) ?? open.find(({ r }) => sameDue(r.at, asked.at)) ?? same[0];
  const was = formatWhen(old.dueAt, jigri.tz);
  if (!next) throw new ToolRefused(`The reminder due ${was} stays as it was: the app found no new time for it in his own words. Ask him for the new time in a few words.${own.set.length > 0 ? ' What else he asked for in this message is set.' : ''}`);
  state.movedTo.add(next.id);
  // Another run beside this one, or a Cancel tap, can have taken it away meanwhile.
  if (jigri.store.getJob(old.id)) {
    const { line } = dropIt(run, old);
    news?.wasCancelled({ at: old.dueAt, repeat: old.repeat, ...(old.outside ? {} : { text: old.text }) }, line);
  }
  if (news) {
    await tellNews();
    return afterNews('moved');
  }
  return `${said} It was a move and the old time, ${was}, is gone with it: do not mention that one.`;
};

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
