import { ToolRefused } from '../../agent/hands-host.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool forget. */
export const forgetTool: Tool = async ({ jigri, act, shownFacts }, a) => {
  if (typeof a.about === 'string' && a.about.trim() && typeof a.n !== 'number') return act('FORGET', { lines: s(a.about, 200) });
  const fact = typeof a.n === 'number' ? shownFacts[a.n - 1] : undefined;
  const now = fact ? jigri.store.facts().findIndex((f) => f.id === fact.id) : -1;
  if (!fact || now < 0) throw new ToolRefused('There is no such number in the list you were shown, or it is already gone. Nothing was changed.');
  return act('FORGET', { n: now + 1 });
};
