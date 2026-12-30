import type { WriteRequest } from '../actions/google-write.js';
import type { Skill } from '../skills.js';
import type { readTraps } from '../app.js';

/** What the tools of one run have done and seen so far. One object for the whole run: the tools change it, the end of the run reads it. */
export class RunState {
  /** Law 4: text he did not type is in view. */
  outside: boolean;
  /** The reply is written from outside text itself, so it is stored marked. */
  fromUntrusted: boolean;
  /** Apps: a card of this message ended without his Approve. Set by use_app; no second try in the same message. */
  appDeclined: 'cancelled' | 'expired' | undefined;
  /** Apps: text he did not write that came from somewhere other than an app (the web, a forward, a photo or file, the old mail link). */
  untrustedElsewhere: boolean;
  /** Apps: the milliseconds its app tasks have used; the brain waits only so long for one message. */
  appSpent = 0;
  /** The web, his mail, his calendar or an app was read in this run. */
  lookedUp = false;
  /** His own earlier lines were read while text he did not write is in the chat: nothing is looked up after that. */
  recalledBesideOutside = false;
  /** What the last web search found. */
  webText: string | undefined;
  /** The pages of the live prices he asked the source of: the app shows them under the answer. */
  pricePages: string[] = [];
  /** Watchers started, or being asked about, through the full check. The early lines don't know of those, so they are not used beside them. */
  watchFull = 0;
  /** A mail or event to go on a card for his Approve. */
  write: WriteRequest | undefined;
  /** The emoji put on his message. */
  reacted: string | undefined;
  /** Pictures, files and buttons sent. */
  delivered = 0;
  /** A tool has changed something of his. */
  acted = false;
  /** A reminder or memory tool has been called, so the own-words check is in use. Such a run is never started again. */
  wanted = false;
  /** The reminders that a move of this run ended in: one new reminder stands for one old one only. */
  readonly movedTo = new Set<number>();
  /** M12, way "brain": what else his message asks beside its reminders, as the brain wrote it with its calls. '' is nothing, undefined is not said. */
  beside: string | undefined;
  /** How many times the run was started for this message. */
  tries = 0;
  /** Which of those starts put the reaction. */
  reactedIn = 0;
  /** A question to go out with answer buttons after the reply. */
  asked: { question: string; options: string[] } | undefined;
  /** The words for the voice note, when it gave its own. */
  spoken: { lang: 'hi' | 'en'; text: string } | undefined;
  /** The brain asked for more thinking time: the run is started again once, thinking harder. */
  restart = false;
  /** This start has the longer thinking time. */
  deep = false;
  /** E3 (his pick, 21 Dec): research, a plan or a hard question thinks at the highest level; a picture at the picture level. */
  hard = false;
  /** It wrote or closed a note of open work. */
  noted = false;
  cancelLine: Promise<void> = Promise.resolve();
  /** What his own words of this message ask to be trapped: worked out once, however many set_trap calls the run makes. */
  trapCheck: Promise<ReturnType<typeof readTraps>> | undefined;
  /**
   * The skill his message set going in this run. What it asks for is his own words too, from the day he taught it, and
   * that day can be long out of the lines the check reads: without this, "test form" next week would be refused.
   */
  skillInUse: Skill | undefined;
  /** It was told once that its csv does not line up. */
  unevenTold = false;

  constructor(start: { outside: boolean; fromUntrusted: boolean; untrustedElsewhere: boolean }) {
    this.outside = start.outside;
    this.fromUntrusted = start.fromUntrusted;
    this.untrustedElsewhere = start.untrustedElsewhere;
  }
}
