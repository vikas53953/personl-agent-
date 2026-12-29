import { ToolRefused } from '../../agent/hands-host.js';
import { asksToEraseIt, asksToPutAway, asksToBringBack } from '../../memory.js';
import { toolName } from '../../agent/joined-tools.js';
import type { Tool } from '../tool-run.js';

/** The tools bring_back and erase. */
export const bringBackEraseTool: Tool = async ({ jigri, meant, ownerText, shownFacts, act }, a, name) => {
  if (name === 'erase' && !asksToEraseIt(meant) && !asksToPutAway(ownerText)) throw new ToolRefused('Nothing was erased: this message of his does not ask to have anything erased. Answer what he asked. If he wants something gone for good, he says "erase it for good".');
  if (name === 'erase' && a.known === true) {
    // A fact still in use, erased in one step.
    const f = typeof a.n === 'number' ? shownFacts[a.n - 1] : undefined;
    const at = f ? jigri.store.facts().findIndex((x) => x.id === f.id) : -1;
    if (!f || at < 0) throw new ToolRefused('There is no such number in the list you were shown, or it is already gone. Nothing was changed.');
    return act('FORGET', { n: at + 1, erase: true });
  }
  if (name === 'bring_back' && !asksToBringBack(meant)) throw new ToolRefused('Nothing was brought back: this message of his does not ask to have anything back. Answer what he asked and say nothing about this, about forgetting or about bringing back.');
  // The run is not shown what is put away: which one he means is worked out from his own words, by the own-words check.
  if (jigri.store.awayFacts().length === 0) throw new ToolRefused('Nothing is put away: he has nothing to bring back or erase here. If he means something he said that is in no note, call ' + toolName('forget', jigri.joined) + ' with `about` and a few of his words: when he asks for an erase it is erased. If he had something erased for good before, it is gone; say so without guessing what it was.');
  return act('FORGET', name === 'erase' ? { erase: true } : { back: true });
};
