import { ToolRefused } from '../../agent/hands-host.js';
import type { Tool } from '../tool-run.js';
import { setBriefTool } from './set-brief.js';
import { setNewsTool } from './set-news.js';

/** The tool brief: set_brief and set_news by its action (docs/feel/M12-tools.md). */
export const briefTool: Tool = async (run, a, name) => {
  if (a.action === 'set') return setBriefTool(run, a, name);
  if (a.action === 'news') {
    // One call for both would drop the time without a word.
    if (a.time || a.city) throw new ToolRefused('Nothing was changed: news takes no time and no city. Call brief with action set for those, and once more with action news alone for the news.');
    return setNewsTool(run, a, name);
  }
  throw new ToolRefused('Nothing was changed: action is one of set, news.');
};
