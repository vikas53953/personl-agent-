import { ToolRefused } from '../../agent/hands-host.js';
import type { Tool } from '../tool-run.js';

/** The tools think_deeper and think_hard. */
export const thinkMoreTool: Tool = async ({ state, tooLate, job }, _a, name) => {
  if (state.deep) return 'You already have more thinking time for this message. Go on.';
  if (tooLate()) return 'Too late for this message: something was already done. Go on as you are.';
  if (!state.restart) state.hard = name === 'think_hard';
  state.restart = true;
  job.flight?.abort();
  throw new ToolRefused('Starting again with more thinking time.');
};
