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

/** "I stopped the BGP picture, so it won't be sent" says it twice over and turns nothing round (real Telegram, 26 Dec). */
const NOT_COMING = /\b(?:it|that|the (?:picture|infographic|image|file|pdf|csv))(?:\s+(?:will not|is not|isn['’]t|won['’]t)|['’]s not)\s+(?:be (?:sent|coming|drawn|made)|come|coming|arrive|arriving|show up|land|go out|going out)\b/gi;

/** Do the reply's own words plainly say that the work was stopped? When in doubt no, and the app's line is shown as well. */
export function saysStopped(text: string): boolean {
  return text.split(/\n|(?<=[.!?])\s+/).some((part) => STOPPED_WORDS.test(part) && !TURNED_ROUND.test(part.replace(NOT_COMING, ' ')));
}

/** "BGP picture's still being drawn", "that one is still on its way", "wo abhi ban rahi hai". */
const STILL_GOING =
  /\bstill\s+(?:being\s+(?:drawn|made|built|written|rendered|put together|worked on)|drawing|making|building|writing|rendering|cooking|coming|going|running|working on (?:it|that|the|your)|on (?:it|its way|the way)|in progress|in the works)\b|\babhi(?: bhi)?\s+(?:ban|chal|aa)\s+rah[aei]\b/i;
/** What a piece of work of ours is called. */
const OUR_WORK = /\b(?:picture|infographic|image|drawing|graphic|poster|chart|csv|pdf|file|sheet|page|search|look-?up|that one|(?:that|the) other one)s?\b/i;
/** Verbs that only a piece of work can have: "still being drawn" is about a picture whatever it is called. */
const OUR_VERB = /\bstill\s+being\s+(?:drawn|rendered)\b/i;

/**
 * The reply without the words that call his other work still going on. Only for a reply whose other work has all ended since it was
 * begun (stopped by him, or sent): such words were true when they were written and are not when they go out. Only words that also name
 * a piece of our work go ("the bug in OSPF is still going strong" stays), and only their own part of the sentence ("csv's done, BGP
 * picture's still being drawn" keeps its first half). A line that asks him something or is about him stays, and so does a reply that
 * is nothing else.
 */
export function withoutStillGoing(text: string): string {
  const untrue = (part: string): boolean => STILL_GOING.test(part) && (OUR_WORK.test(part) || OUR_VERB.test(part)) && !/\?|\byou(?:['’]re)?\b/i.test(part);
  const lines = text.split('\n').map((line) => {
    if (!untrue(line) && !line.split(/(?<=[.!?])\s+/).some(untrue)) return line;
    const sentences = line.split(/(?<=[.!?])\s+/).map((sentence) => {
      if (!untrue(sentence)) return sentence;
      // Its parts, each with the comma, "and" or "but" that leads to it.
      const parts = sentence.split(/(?=,\s|\s(?:and|but|aur|lekin|par)\s)/i);
      const kept = parts.filter((part) => !STILL_GOING.test(part));
      return kept.length === parts.length ? '' : kept.join('').replace(/^(?:,\s*|\s*(?:and|but|aur|lekin|par)\s+)+/i, '').trim();
    });
    return sentences.filter(Boolean).join(' ') || undefined;
  });
  const kept = lines.filter((line) => line !== undefined).join('\n').trim();
  return kept || text;
}
