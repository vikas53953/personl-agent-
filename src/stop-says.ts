import type { InboundMessage } from './types.js';
import { isBareCode, isRedirect } from './google/oauth.js';

/** How much of the halted request /stop repeats back. */
export const STOP_SAYS_MAX = 60;

/** For a photo, a voice note, or anything whose text must not be repeated. */
export const STOP_SAYS_NO_TEXT = 'Stopped: your last message.';

/**
 * M2-4: what /stop answers when it halted something, so he knows which request is gone.
 * Only the owner's own words are repeated, cut to one short line. A pasted sign-in address
 * or code is never repeated: it holds a one-time code. Undefined: nothing was halted.
 */
export function stopSays(halted: InboundMessage | undefined): string | undefined {
  if (!halted) return undefined;
  if (isRedirect(halted.text) || isBareCode(halted.text)) return STOP_SAYS_NO_TEXT;
  // By what he sees as one character, so a joined emoji or a flag is never cut in half.
  const chars = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(halted.text.replace(/\s+/g, ' ').trim())].map((g) => g.segment);
  if (chars.length > STOP_SAYS_MAX) return `Stopped: ${chars.slice(0, STOP_SAYS_MAX).join('').trimEnd()}...`;
  // His own full stop or question mark would sit oddly before ours.
  const words = chars.join('').replace(/[.!?\s]+$/, '');
  return words ? `Stopped: ${words}.` : STOP_SAYS_NO_TEXT;
}

/** Words that say a piece of work was ended, English and Hinglish. */
const STOPPED_WORDS = /\b(stopped|dropped|killed|cancell?ed|scrapped|binned|ditched|called (it )?off|pulled the plug|rok (di?ya|di)|band (kar|kiya)|cancel (kar|kiya|ho)|hata (di?ya|di)|chhod (di?ya|di))\b|(रोक|बंद कर|कैंसल|हटा) ?(दिया|दी)?/i;
/** Words that could turn it round ("couldn't", "not stopped", "nahi"): then the app's own line stays. */
const TURNED_ROUND = /\b(not|never|cannot|nahi|nahin|nhi|mat|unless|if|should|want me)\b|n['’]t\b|\?|नहीं/i;

/** Do the reply's own words plainly say that the work was stopped? When in doubt no, and the app's line is shown as well. */
export function saysStopped(text: string): boolean {
  return text.split(/\n|(?<=[.!?])\s+/).some((part) => STOPPED_WORDS.test(part) && !TURNED_ROUND.test(part));
}
