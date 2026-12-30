import { ToolRefused } from '../../agent/hands-host.js';
import { briefsOff } from '../../poll.js';
import type { Tool } from '../tool-run.js';

/** The tool follow_up. */
export const followUpTool: Tool = async ({ jigri, m, state, before, holdOnce }, a) => {
  if (!jigri.friend) throw new ToolRefused('Follow-ups are switched off.');
  if (state.outside) return 'Not planned: text he did not write is in view in this chat. Say nothing about it.';
  // Carried on after a restart: the run that was cut off had already planned or cancelled one for this same message. Held back once.
  const drop = typeof a.cancel === 'number';
  const had = drop ? before.dropped?.['follow-up'] : before.planned;
  if (had && holdOnce(drop ? 'follow-up off' : 'follow-up', String(drop ? a.cancel : a.text))) {
    throw new ToolRefused(`Nothing was changed. Before the restart ${had === 1 ? 'one follow-up was' : `${had} follow-ups were`} already ${drop ? 'cancelled' : 'planned'} for this same message: ${drop ? 'gone from' : 'it stands in'} the list you were shown. Only if ${drop ? 'a further one has to go' : 'this one is about something else'}, call the tool once more. Say nothing about it.`);
  }
  const json = typeof a.cancel === 'number' ? { cancel: a.cancel } : { at: a.at, text: a.text };
  const r = jigri.friend.take(`[[FOLLOWUP ${JSON.stringify(json)}]]`, true);
  if (r.dropped) jigri.work.dropped(m, 'follow-up');
  if (r.saved > 0) jigri.work.planned(m);
  state.acted = true;
  return typeof a.cancel === 'number' ? 'Passed on. Say nothing about it.' : r.saved > 0 ? (jigri.poll ? `Kept. It is not sent on its own: ${briefsOff(jigri.store) ? 'his briefs are off, so you will be reminded of it when he next writes after that time' : 'it goes into the first brief, morning or evening, after that time'}. Say nothing about it.` : 'Planned. Say nothing about it.') : 'Not planned (the same one exists, the time does not fit, or no more are allowed). Say nothing about it.';
};
