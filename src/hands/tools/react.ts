import { ToolRefused } from '../../agent/hands-host.js';
import { TELEGRAM_REACTIONS } from '../../channels/telegram.js';
import { s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool react. */
export const reactTool: Tool = async ({ m, state, tap }, a) => {
  const emoji = s(a.emoji, 16);
  if (m.channel === 'telegram' && !TELEGRAM_REACTIONS.has(emoji)) throw new ToolRefused(`That emoji cannot be a reaction here. Pick one of: ${[...TELEGRAM_REACTIONS].join(' ')}`);
  if (!emoji) throw new ToolRefused('No emoji given.');
  // One reaction per message: a run started again (more thinking time, or after a failure) does not put a second one over the first.
  if (state.reacted && state.reactedIn !== state.tries) return 'Your reaction is already on his message. Go on.';
  tap(emoji);
  return 'Reacted.';
};
