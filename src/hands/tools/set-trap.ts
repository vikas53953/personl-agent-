import { ToolRefused } from '../../agent/hands-host.js';
import { toolName } from '../../agent/joined-tools.js';
import { resolveSymbol } from '../../price-feed.js';
import { showPrice, type Quote, type TrapSide, TRAP_LIMITS } from '../../traps.js';
import { readTraps, TRAP_CHECK, s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool set_trap. */
export const setTrapTool: Tool = async ({ jigri, checkable, state, earlyLines, stopped, askAlone, trapsDone, job, ownerText }, a) => {
  const traps = jigri.traps;
  const feed = jigri.feed;
  if (!traps || !feed) throw new ToolRefused('Price traps are not switched on in this setup. Tell him so in a few words.');
  if (!checkable) throw new ToolRefused('Nothing was armed: this message holds no words of his own. If he wants the alert he can ask in a plain message.');
  state.wanted = true;
  // Law 4: every trap is written from his own typed lines alone, once per message. What this run passes in only
  // picks which of those traps this call is about; nothing of it is stored.
  state.trapCheck ??= (async () => {
    // Asked at the start of the message already, as a rule. When that has no alert it is asked alone.
    const early = readTraps(await earlyLines());
    if (early.length > 0) jigri.store.audit('approval', 'hands: his own words, read ahead of time, ask for a price alert');
    return early.length > 0 || stopped() ? early : readTraps(await askAlone(TRAP_CHECK));
  })();
  const asked = await state.trapCheck;
  if (stopped()) throw new ToolRefused('He stopped this. Do nothing more.');
  if (asked.length === 0) {
    jigri.store.audit('approval', 'hands: a price trap was not found in his own words; nothing armed');
    throw new ToolRefused('Nothing was armed: the app did not find him asking for a price alert, with a name and a level, in his own words in this message. If he did ask, ask him in a few words for what is missing (which price, which level). If he did not, say nothing about it.');
  }
  const named = asked.map((f) => ({ f, sym: resolveSymbol(f.what) }));
  const wantSym = resolveSymbol(s(a.what, 40))?.symbol;
  const wantLevel = typeof a.level === 'number' ? a.level : NaN;
  const left = named.filter((x) => !trapsDone.has(x.f));
  const pick = left.find((x) => x.sym?.symbol === wantSym && x.f.level === wantLevel) ?? (left.length === 1 && named.length === 1 ? left[0] : undefined);
  if (!pick) {
    if (left.length === 0) return 'Already handled in this message: nothing more to arm.';
    throw new ToolRefused(`Nothing was armed by this call: his own words ask for ${left.map((x) => `${x.sym?.shown ?? x.f.what} at ${showPrice(x.f.level)}`).join(' and ')}. Call ${toolName('set_trap', jigri.joined)} once for each of those, with that name and level.`);
  }
  trapsDone.add(pick.f);
  const found = pick.f;
  const sym = pick.sym;
  if (!sym) throw new ToolRefused(`Nothing was armed: the app does not know a price called "${found.what.slice(0, 40)}". Ask him which index, share or coin he means.`);
  let first: Quote;
  try {
    first = await feed.quote(sym.symbol, job.check.signal);
  } catch {
    jigri.store.audit('error', 'trap: no first price, nothing armed');
    throw new ToolRefused(`Nothing was armed: the app cannot read a live price for ${sym.shown} right now (the name may be wrong, or the price page is not answering). Tell him that plainly in one line.`);
  }
  if (stopped()) throw new ToolRefused('He stopped this. Do nothing more.');
  const price = first.price;
  // A level several times away from the price is a mix-up of names or units ("gold 75,000" against a dollar price), not a trap.
  if (found.level > price * 3 || found.level < price / 3) return `Nothing was armed: ${sym.shown} is at ${showPrice(price)} right now, very far from ${showPrice(found.level)}. He may mean another price or unit. Ask him in one line.`;
  // A way (above or below) is taken from the check only when it rests on a word of his own that is really in his
  // message. Otherwise the price now decides: "24,000 तोड़े" with the price under it can only mean rising to it.
  // (25 Dec real run: the check read "तोड़े" as falling, and nothing was armed.)
  const flat = (t: string) => t.toLowerCase().replace(/\s+/g, ' ');
  const stated = found.side !== undefined && found.dir !== undefined && flat(ownerText).includes(flat(found.dir));
  const side: TrapSide = stated && found.side ? found.side : price < found.level ? 'above' : 'below';
  if (price === found.level || (side === 'above' ? price > found.level : price < found.level)) {
    return `Nothing was armed: ${sym.shown} is at ${showPrice(price)} right now, already ${side === 'above' ? 'above' : 'below'} ${showPrice(found.level)}. Tell him that in one line and ask which level he wants instead.`;
  }
  const added = traps.add({ symbol: sym.symbol, level: found.level, side, said: ownerText || found.line, line: found.line, seen: first.recent?.at(-1)?.at });
  if (!added.ok) {
    if (added.why === 'same') return `That one is armed already: ${sym.shown} ${side} ${showPrice(found.level)}. Nothing new was set. Tell him it is already on, in a few words.`;
    throw new ToolRefused(added.why === 'full' ? `Nothing was armed: ${TRAP_LIMITS.armed} traps are armed already, which is the most. Tell him, and that cancelling one makes room.` : 'Nothing was armed: the level or the name could not be used. Ask him for it again in a few words.');
  }
  state.acted = true;
  jigri.store.audit('job', 'hands: a price trap armed on his ask');
  const ageMin = Math.round((jigri.now().getTime() - first.at.getTime()) / 60_000);
  const shut = feed.open?.(sym.symbol, jigri.now()) === false;
  const late = shut
    ? ' Its market is shut now, so the watch starts when it opens.'
    : ageMin * 60_000 > TRAP_LIMITS.freshMs
      ? ` This price page runs about ${ageMin} minutes behind, so the text can come that much after the move: say that in a few words too.`
      : '';
  return `Armed. ${sym.shown} is at ${showPrice(price)} now; the app checks it every 20 seconds and texts him once, the moment it goes ${side} ${showPrice(found.level)}.${late} Confirm it to him in ONE short line of your own, in his language, that carries the name and the level. The app shows him nothing else, and you say nothing more about it.`;
};
