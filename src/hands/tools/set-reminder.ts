import { ToolRefused } from '../../agent/hands-host.js';
import { sameDue, extractReminders } from '../../reminders.js';
import { formatWhen } from '../../time.js';
import { besideIt } from './cancel-reminder.js';
import type { Tool } from '../tool-run.js';

/** The tool set_reminder. */
export const setReminderTool: Tool = async (run, a) => {
  besideIt(run, a);
  const { jigri, sentAt, before, own, act } = run;
  const ask = { at: a.at, ...(typeof a.in_minutes === 'number' ? { in_minutes: a.in_minutes } : {}), repeat: typeof a.repeat === 'string' ? a.repeat : 'none', text: a.text, urgent: a.urgent === true };
  // Carried on after a restart: a span that has run out meanwhile is said, not set.
  const over = sentAt && ask.in_minutes && ask.in_minutes > 0 ? new Date(sentAt.getTime() + ask.in_minutes * 60_000) : undefined;
  if (over && !before.own && over.getTime() <= jigri.now().getTime() && !own.set.some((o) => sameDue(o.at, over)) && extractReminders(`[[REMIND ${JSON.stringify(ask)}]]`, jigri.tz, jigri.now(), sentAt, true).requests.length === 0) {
    const { in_minutes: _span, ...clockOnly } = ask;
    const ahead = extractReminders(`[[REMIND ${JSON.stringify(clockOnly)}]]`, jigri.tz, jigri.now()).requests.length > 0;
    throw new ToolRefused(`Not set: counted from when he asked, that was ${formatWhen(over, jigri.tz)}, and it passed while the app was off. ${ahead ? 'If his own message names a clock time that is still ahead, and no span, call this again with at alone and no in_minutes. Otherwise tell' : 'Tell'} him so now, with what he wanted to be reminded of.`);
  }
  return act('REMIND', ask);
};
