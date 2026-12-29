import { besideIt } from './cancel-reminder.js';
import type { Tool } from '../tool-run.js';

/** The tool set_reminder. */
export const setReminderTool: Tool = async (run, a) => {
  const { news, act } = run;
  besideIt(run, a);
  news?.heard(a.lang, a.rest);
  return act('REMIND', { at: a.at, ...(typeof a.in_minutes === 'number' ? { in_minutes: a.in_minutes } : {}), repeat: typeof a.repeat === 'string' ? a.repeat : 'none', text: a.text, urgent: a.urgent === true });
};
