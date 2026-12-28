import { ToolRefused } from '../../agent/hands-host.js';
import { recallKept, recallNote, recallWithAfter, secretOn } from '../../recall.js';
import { MAX_QUERY, LOOKED_UP, s } from '../shared.js';
import type { Tool } from '../tool-run.js';

/** A line of the app's that only the model reads: what a diary look-up found. */
const LOOKED_UP_HEAD = 'Looked up in what he wrote before: ';

/** The tool recall. */
export const recallTool: Tool = async ({ jigri, fwd, media, state, lineFor, diaryBefore, own }, a, name) => {
  // The diary (G11): his own earlier lines. Like his notes, not beside a forwarded message, a photo or a file.
  if (fwd || media !== undefined) throw new ToolRefused('No look-up in what he told you while a forwarded message, a photo or a file is in view. Tell him he can ask again in a plain message.');
  // Not after this run has read a web page or his mail: text he did not write must not be able to ask for his own lines.
  if (state.lookedUp) throw new ToolRefused('No look-up in what he told you after a web or mail lookup in the same answer. Answer from what is in front of you; he can ask again in his next message.');
  const queries = (Array.isArray(a.queries) ? a.queries : typeof a.q === 'string' ? [a.q] : []).map((q) => s(q, MAX_QUERY)).filter(Boolean).slice(0, 3);
  if (queries.length === 0) throw new ToolRefused('No search words given.');
  lineFor(name);
  if (jigri.historyTainted()) state.recalledBesideOutside = true;
  const found = recallWithAfter(jigri.store, queries, diaryBefore);
  const secret = secretOn(jigri.store, queries, diaryBefore);
  jigri.store.audit('memory', `diary look-up: ${found.length} line(s) found${secret.length > 0 ? `, ${secret.length} with a secret held back` : ''}`);
  // What was found stays in the chat the model reads (never shown to him).
  const kept = recallKept(found);
  if (kept && !own.lines.some((l) => LOOKED_UP.test(l))) own.lines.push(`${LOOKED_UP_HEAD}${kept}`);
  return recallNote(found, jigri.tz, secret);
};
