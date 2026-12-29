import { ToolRefused } from '../../agent/hands-host.js';
import type { Tool } from '../tool-run.js';
import { cancelTrapTool } from './cancel-trap.js';
import { setTrapTool } from './set-trap.js';

/** The tool price_alert: set_trap and cancel_trap by its action (docs/feel/M12-tools.md). */
export const priceAlertTool: Tool = async (run, a, name) => {
  if (a.action === 'set') return setTrapTool(run, a, name);
  if (a.action === 'cancel') return cancelTrapTool(run, a, name);
  throw new ToolRefused('Nothing was changed: action is one of set, cancel.');
};
