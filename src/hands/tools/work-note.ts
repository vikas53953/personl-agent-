import { takeTaskNote } from '../../work.js';
import { HISTORY_TURNS } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** The tool work_note. */
export const workNoteTool: Tool = async ({ jigri, fwd, media, state, shownTasks }, a) => {
  // Its own note of where longer work stands. Never beside a forwarded message, a photo or a file: the list is not shown there either.
  if (fwd || media) return 'Not noted: a forwarded message, a photo or a file is in view.';
  // Law 4: also not while such text stands anywhere in twice the chat the model reads: an answer that retold it can still be in view after its marked rows have left.
  state.noted = true;
  return takeTaskNote(jigri.store, shownTasks, a, state.outside || jigri.store.recentMessages(HISTORY_TURNS * 2).some((x) => x.tainted), jigri.now());
};
