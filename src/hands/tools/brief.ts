import { ToolRefused } from '../../agent/hands-host.js';
import type { Tool } from '../tool-run.js';
import { setBriefTool } from './set-brief.js';
import { setNewsTool } from './set-news.js';

const NO_ACTION = 'Nothing was changed: action is one of set, news.';
/** One call for both would drop the time without a word. */
const MIXED = 'Nothing was changed: news takes no time and no city. Call brief with action set for those, and once more with action news alone for the news.';

const act: Tool = async (run, a, name) => {
  if (a.action === 'set') return setBriefTool(run, a, name);
  if (a.action !== 'news') throw new ToolRefused(NO_ACTION);
  if (a.time || a.city) throw new ToolRefused(MIXED);
  return setNewsTool(run, a, name);
};

/** The tool brief: set_brief and set_news by its action (docs/feel/M12-tools.md). The log names the action and how it ended, and none of his words. */
export const briefTool: Tool = async (run, a, name) => {
  const which = a.action === 'set' || a.action === 'news' ? a.action : 'none';
  const log = (end: string): void => run.jigri.store.audit('job', `hands: brief, action ${which}: ${end}`);
  try {
    const said = await act(run, a, name);
    log('done');
    return said;
  } catch (e) {
    const text = e instanceof ToolRefused ? e.message : '';
    log(text === NO_ACTION ? 'refused, no such action' : text === MIXED ? 'refused, news with a time or a city' : text.startsWith('Give a time, a city') ? 'refused, neither a time nor a city' : 'refused by the checks of the old tool');
    throw e;
  }
};
