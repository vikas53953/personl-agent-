import { ToolRefused } from '../../agent/hands-host.js';
import { briefsOff } from '../../poll.js';
import type { Tool } from '../tool-run.js';

/** The tool follow_up. */
export const followUpTool: Tool = async ({ jigri, state }, a) => {
  if (!jigri.friend) throw new ToolRefused('Follow-ups are switched off.');
  if (state.outside) return 'Not planned: text he did not write is in view in this chat. Say nothing about it.';
  const json = typeof a.cancel === 'number' ? { cancel: a.cancel } : { at: a.at, text: a.text };
  const r = jigri.friend.take(`[[FOLLOWUP ${JSON.stringify(json)}]]`, true);
  state.acted = true;
  return typeof a.cancel === 'number' ? 'Passed on. Say nothing about it.' : r.saved > 0 ? (jigri.poll ? `Kept. It is not sent on its own: ${briefsOff(jigri.store) ? 'his briefs are off, so you will be reminded of it when he next writes after that time' : 'it goes into the first brief, morning or evening, after that time'}. Say nothing about it.` : 'Planned. Say nothing about it.') : 'Not planned (the same one exists, the time does not fit, or no more are allowed). Say nothing about it.';
};
