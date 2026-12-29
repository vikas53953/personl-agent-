import { ToolRefused } from '../../agent/hands-host.js';
import type { Tool } from '../tool-run.js';
import { bringBackEraseTool } from './bring-back-erase.js';
import { forgetTool } from './forget.js';
import { rememberTool } from './remember.js';

/** The tool memory: remember, forget and bring_back by its action (docs/feel/M12-tools.md). erase is not one of them. */
export const memoryTool: Tool = async (run, a, name) => {
  if (a.action === 'keep') {
    if (typeof a.fact !== 'string' || !a.fact.trim()) throw new ToolRefused('Nothing was kept: keep needs fact, one short sentence.');
    return rememberTool(run, a, name);
  }
  if (a.action === 'forget') return forgetTool(run, a, name);
  if (a.action === 'bring_back') return bringBackEraseTool(run, a, 'bring_back');
  throw new ToolRefused('Nothing was changed: action is one of keep, forget, bring_back.');
};
