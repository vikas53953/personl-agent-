import { besideIt } from './cancel-reminder.js';
import type { Tool } from '../tool-run.js';

/** The tool set_reminder. */
export const setReminderTool: Tool = async (run, a) => {
  besideIt(run, a);
  return run.act('REMIND', { at: a.at, ...(typeof a.in_minutes === 'number' ? { in_minutes: a.in_minutes } : {}), repeat: typeof a.repeat === 'string' ? a.repeat : 'none', text: a.text, urgent: a.urgent === true });
};
