import { ToolRefused } from '../../agent/hands-host.js';
import { shownSymbol } from '../../price-feed.js';
import { showPrice } from '../../traps.js';
import type { Tool } from '../tool-run.js';

/** The tool cancel_trap. */
export const cancelTrapTool: Tool = async ({ jigri, shownTraps, ownSays, state }, a) => {
  const traps = jigri.traps;
  if (!traps) throw new ToolRefused('Price traps are not switched on in this setup.');
  const n = typeof a.n === 'number' && Number.isInteger(a.n) ? a.n : undefined;
  const shown = n !== undefined && n >= 1 ? shownTraps[n - 1] : undefined;
  if (!shown || !traps.armed().some((t) => t.id === shown.id)) throw new ToolRefused('There is no such number in the list you were shown, or that trap has already fired or gone. Nothing was changed.');
  // Its name and level are values the app checked when it was set, so they can stand in front of the check.
  await ownSays(`stop the price alert for ${shownSymbol(shown.symbol)} at ${showPrice(shown.level)}.`);
  if (!traps.drop(shown.id)) throw new ToolRefused('That trap has already fired or gone. Nothing was changed.');
  state.acted = true;
  return `Gone: the ${shownSymbol(shown.symbol)} ${showPrice(shown.level)} trap is off. Tell him in a few words of your own.`;
};
