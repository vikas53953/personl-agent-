import { ToolRefused } from '../../agent/hands-host.js';
import { shownSymbol } from '../../price-feed.js';
import { showPrice } from '../../traps.js';
import type { Tool } from '../tool-run.js';

/** The tool cancel_trap. */
export const cancelTrapTool: Tool = async ({ jigri, m, shownTraps, before, holdOnce, ownSays, state }, a) => {
  const traps = jigri.traps;
  if (!traps) throw new ToolRefused('Price traps are not switched on in this setup.');
  const n = typeof a.n === 'number' && Number.isInteger(a.n) ? a.n : undefined;
  const shown = n !== undefined && n >= 1 ? shownTraps[n - 1] : undefined;
  if (!shown || !traps.armed().some((t) => t.id === shown.id)) throw new ToolRefused('There is no such number in the list you were shown, or that trap has already fired or gone. Nothing was changed.');
  // Carried on after a restart: the run that was cut off had already ended one for these same words of his. Held back once.
  const had = before.dropped?.['price alert'];
  if (had && holdOnce('price alert', String(shown.id))) {
    throw new ToolRefused(`Not cancelled. Before the restart this same message of his already had ${had === 1 ? 'one price alert' : `${had} price alerts`} ended: gone from the list you were shown. Only if his message asks for a further one to go, call the tool once more.`);
  }
  // Its name and level are values the app checked when it was set, so they can stand in front of the check.
  await ownSays(`stop the price alert for ${shownSymbol(shown.symbol)} at ${showPrice(shown.level)}.`);
  // Gone and on record in one step, as for a reminder.
  let gone = false;
  jigri.store.together(() => {
    gone = traps.drop(shown.id) !== undefined;
    if (gone) jigri.work.dropped(m, 'price alert');
  });
  if (!gone) throw new ToolRefused('That trap has already fired or gone. Nothing was changed.');
  state.acted = true;
  return `Gone: the ${shownSymbol(shown.symbol)} ${showPrice(shown.level)} trap is off. Tell him in a few words of your own.`;
};
