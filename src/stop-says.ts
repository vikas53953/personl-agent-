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

/** Any word about the stop, English and Hinglish. */
const STOP_TALK =
  /\b(?:stop(?:ped|ping|s)?|halt(?:ed|ing)?|drop(?:ped|ping)?|kill(?:ed|ing)?|cancel(?:l?ed|l?ing)?|scrap(?:ped|ping)?|bin(?:ned|ning)|ditch(?:ed|ing)?|pull(?:ed|ing)|axed|call(?:ed|ing) (?:it )?off|(?:it|that|one|picture|infographic|image|drawing|graphic|csv|pdf|file)(?:['’]s| is) (?:off|gone|dead)|rok (?:di?ya|di|raha|rahi)|ruk ga(?:ya|yi)|band (?:kar|kiya|ho)|cancel (?:kar|kiya|ho)|hata (?:di?ya|di)|chhod (?:di?ya|di))\b|(?:रोक|बंद|कैंसल|हटा)/i;
/** The work is not coming: "no picture will come", "nothing else is coming", "okay, no BGP picture then". */
const NOT_COMING =
  /\bno (?:more )?(?:[\w-]+ ){0,2}(?:picture|infographic|image|drawing|graphic|poster|chart|csv|pdf|file)s?\b|\b(?:won['’]t|will not|not|nothing(?: else| more)?(?: is| will be)?) (?:be )?(?:com(?:e|ing)|sent|send(?:ing)?|arriv(?:e|ing)|draw(?:n|ing)|land(?:ing)?)\b|\bnahi+n? (?:aa\w*|bhej\w*|ban\w*)/i;
/** It says that the stop did not work, or only partly. */
const DENIES =
  /(?:\b(?:could|can|ca|did|was|is|has|have|does|do)(?:n['’]t|not| not)|\b(?:not|never|nahi+n?|unable to|failed to))\s+(?:(?:been|be|yet|actually|really|get|it|that|able to)\s+){0,3}(?:stop\w*|halt\w*|cancel\w*|kill\w*|drop\w*|rok\w*|ruk\w*)|\btoo late\b|\bnothing (?:was |is |got |to )?(?:stop\w*|cancel\w*|running)|\bbut not\b|\bexcept\b|\b(?:stopped|cancell?ed|killed|dropped) only\b|\bonly (?:stopped|cancell?ed|killed|dropped)\b|\b(?:already|just) (?:sent|went out|gone out|in the chat)\b|\bstop\w* (?:nahi+n?|mat)\b/i;

/**
 * Does the reply tell of the stop in its own words? Only asked when the app knows that the stop is true, so any word about it is enough
 * and the app's "Stopped: ..." line would say it twice (real Telegram, 26 Dec, three times). Not when the reply denies it, and not for a
 * question or an "if": "want me to cancel it?", "tell me if you want it stopped".
 */
export function saysStopped(text: string): boolean {
  if (DENIES.test(text)) return false;
  return text
    .split(/\n|(?<=[.!?])\s+/)
    .filter((sentence) => !/\?\s*$/.test(sentence) || /[.!,]/.test(sentence.slice(0, -1)))
    .some((sentence) => {
      const told = sentence.split(/\b(?:if|unless|should|want me)\b/i)[0]!;
      return STOP_TALK.test(told) || NOT_COMING.test(told);
    });
}

/** "gone", "ok, it's gone", "that one's gone". Not "bitcoin has gone up to 95k". */
const GONE = /^(?:(?:ok(?:ay)?|done|yep|yes|sure|haan?|theek hai)\b[\s,.!:]*)?(?:[\w-]+ ){0,5}?(?:[\w-]+['’]s |is |all )?gone\b(?!\s+(?:up|down|past|above|below|over|under|through|back|from|to)\b)/i;
/** "the bitcoin news watch is off", "switched it off", "removed". Not "the market is off 2%". */
const OFF = /(?:\b(?:is|are)|['’]s|\bnow|\b(?:switched|turned|taken)(?: (?:it|that|this))?) (?:now |all )?off\b(?!\s+(?:by\s+)?[\d.,]*\d)|\b(?:off(?: now)?|band)\s*(?:[.!,;]|$)|\b(?:removed|deleted)\b/i;
/** "not watching bitcoin news anymore", "no more bitcoin pings", "won't ping you about it". */
const NO_LONGER =
  /\b(?:not|no longer|won['’]t be|stopped) (?:watching|checking|tracking|looking)\b|\bno more (?:[\w-]+ ){0,3}(?:pings?|alerts?|news|updates?|stories|headlines|messages?|watch\w*)\b|\bwon['’]t (?:ping|tell|text|message|bother|watch|check)\b|\bnahi+n? (?:dekh|bata|bhej)(?:unga|ungi|enge)\b/i;

/** Does the reply tell, in its own words, that a watcher he had stopped is off? Asked only when the app knows it is. */
export function saysWatchOff(text: string): boolean {
  if (DENIES.test(text)) return false;
  return (
    saysStopped(text) ||
    text
      .split(/\n|(?<=[.!?])\s+/)
      .filter((s) => !/\?\s*$/.test(s))
      .some((s) => NO_LONGER.test(s) || (!/\b(?:not|never|nahi+n?|(?:is|was|has|could|did)n['’]t)\b/i.test(s) && (OFF.test(s) || GONE.test(s.trim()))))
  );
}

/** "BGP picture's still being drawn", "that one is still on its way", "wo abhi ban rahi hai". */
const STILL_GOING =
  /\bstill\s+(?:being\s+(?:drawn|made|built|written|rendered|put together|worked on)|drawing|making|building|writing|rendering|cooking|coming|going|running|working on (?:it|that|the|your)|on (?:it|its way|the way)|in progress|in the works)\b|\babhi(?: bhi)?\s+(?:ban|chal|aa)\s+rah[aei]\b/i;
/** What a piece of work of ours is called. */
const OUR_WORK = /\b(?:picture|infographic|image|drawing|graphic|poster|chart|csv|pdf|file|sheet|page|search|look-?up|that one|(?:that|the) [\w-]+ one)s?\b/i;
/** What such a sentence goes on with: "the BGP one's still cooking, it'll land on its own". */
const LANDS_LATER = /^[,\s]*(?:(?:and|so)\s+)?(?:it|that)['\u2019]?(?:ll| will)\s+(?:be\s+)?(?:land|come|follow|drop|show up|arrive|there|here|ready|done)\b/i;
/** Verbs that only a piece of work can have: "still being drawn" is about a picture whatever it is called. */
const OUR_VERB = /\bstill\s+being\s+(?:drawn|rendered)\b/i;

/**
 * The reply without the words that call his other work still going on. Only for a reply whose other work has all ended since it was
 * begun (stopped by him, or sent): such words were true when they were written and are not when they go out. Only words that also name
 * a piece of our work go ("the bug in OSPF is still going strong" stays), and only their own part of the sentence ("csv's done, BGP
 * picture's still being drawn" keeps its first half). A line that asks him something or is about him stays, and so does a reply that
 * is nothing else.
 */
export function withoutStillGoing(text: string, /** Something else of this answer reached him already: nothing left means nothing is said. */ mayBeEmpty = false): string {
  const untrue = (part: string): boolean => STILL_GOING.test(part) && (OUR_WORK.test(part) || OUR_VERB.test(part)) && !/\?|\byou(?:['’]re)?\b/i.test(part);
  // After a sentence that is cut, the ones that only go on about it go too ("It'll show up here on its own.").
  let cut = false;
  const lines = text.split('\n').map((line) => {
    if (!cut && !untrue(line) && !line.split(/(?<=[.!?])\s+/).some(untrue)) return line;
    const sentences = line.split(/(?<=[.!?])\s+/).map((sentence) => {
      if (!untrue(sentence)) {
        if (cut && LANDS_LATER.test(sentence)) return '';
        if (sentence.trim() !== '') cut = false;
        return sentence;
      }
      cut = true;
      // Its parts, each with the comma, "and" or "but" that leads to it.
      const parts = sentence.split(/(?=,\s|\s(?:and|but|aur|lekin|par)\s)/i);
      const kept = parts.filter((part) => !STILL_GOING.test(part) && !LANDS_LATER.test(part));
      return kept.length === parts.length ? '' : kept.join('').replace(/^(?:,\s*|\s*(?:and|but|aur|lekin|par)\s+)+/i, '').trim();
    });
    return sentences.filter(Boolean).join(' ') || undefined;
  });
  const kept = lines.filter((line) => line !== undefined).join('\n').trim();
  return kept || mayBeEmpty ? kept : text;
}

/** His newer line, not answered yet, reads like a stop: the answer going out before it must not say that the work is still coming. */
export const looksLikeStop = (line: string): boolean => /\b(?:stop|cancel|drop (?:it|that|the)|leave (?:it|that)|forget (?:it|that|the)|not needed|no need|don['\u2019]?t (?:need|want|make|draw|send)|rok\w*|band kar\w*|mat (?:bana|bhej)\w*|rehne do|chhod\w*)\b/i.test(line);
