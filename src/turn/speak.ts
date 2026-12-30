import type { Job, Turn } from '../app.js';
import type { Extra } from '../extras.js';
import type { Says } from './do.js';
import type { understand } from './understand.js';
import type { BrainReply, InboundMessage } from '../types.js';
import { TYPING_EVERY_MS, leadReaction, leadSettled, strayLead, askAgain, wordsOf, asksForWords, tuckEmoji, reactedLine, withoutReact } from '../feel.js';
import { closeBlocks, plain, bubbles, oneLine, oneMessage, unblock } from '../bubbles.js';
import { looksLikeStop, saysStopped, saysWatchOff, withoutStillGoing } from '../stop-says.js';
import { MOST_SOURCES, guardLinks, guardRawReply, sourcesBlock, sourcesFor, holdLinks } from '../links.js';
import type { ReminderTaps } from '../reminder-taps.js';
import { confirmation, type ReminderRequest } from '../reminders.js';
import { ERASED_KV } from '../memory.js';
import { clean } from '../agent/directives.js';
import { langOf, setSays, withoutTheirHour } from '../reminder-says.js';
import { type Limit } from '../plan-limit.js';
import { type WriteRequest } from '../actions/google-write.js';
import { CARD } from '../actions/proposal.js';
import { WA_COMMAND_TEXT } from '../channels/whatsapp/service.js';
import { type WatchRequest } from '../watchers.js';
import { type ErrandRequest } from '../errand/texts.js';
import { offeredWaited, type Waited } from '../poll.js';
import type { Step } from '../agent/steps.js';
import { statusText as stepWords } from '../live-status.js';
import { TELEGRAM_REACTIONS } from '../channels/telegram.js';
import { asksToEraseIt, holdsSecret, saysErased, MEMORY_LINE } from '../memory.js';
import { appUnsureText } from '../work.js';
import { TEXT } from '../app-text.js';
import type { JigriParts } from '../hands/tool-run.js';
import { MAX_REPLY, LOOKED_UP, ALREADY_SENT } from '../hands/shared.js';

/** M11, live writing: an answer shorter than this just arrives; a longer one is shown while it is written. */
export const DRAFT_MIN_CHARS = 40;

/**
 * M11, live writing: at least this long between two updates of the preview. The first few follow quickly, since a news answer is written
 * in about a second. Telegram takes at most 20 such calls in 5 seconds and 40 in 30, "typing" included (core.telegram.org/api/bots/ai).
 */
const DRAFT_QUICK_MS = 350;

const DRAFT_QUICK = 8;

const DRAFT_EVERY_MS = 1200;

/** Telegram counts per chat, not per answer: at most this many previews in 5 seconds and in 30, of all his work side by side. */
const DRAFTS_IN_5S = 12;

const draftsIn30s = (jobs: number): number => 38 - Math.max(1, jobs) * Math.ceil(30_000 / TYPING_EVERY_MS);

/** M11, live writing: the words so far as he may see them: no control lines of the app, no links, no block tags, no bold marks, no half-written tag at the end. */
export function draftText(soFar: string): string {
  const words = closeBlocks(soFar)
    .replace(/\[\[[^\n]*/g, '') // a control line runs to the end of its line
    .replace(/\[$/, '')
    .replace(/<\/?block>/gi, '\n')
    .replace(/<\/?[a-z]*$/i, '');
  return holdLinks(words) // which links he may tap is decided on the finished answer
    .split('\n')
    .map(plain)
    .join('\n')
    .replace(/(^|\s)\*\*(?=\S)/g, '$1') // bold that is opened and not yet closed
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000);
}

/**
 * A task in one of his apps: its status line comes after this long, not after a run's whole hold. Such a task is never quick
 * (19 to 38 s on his PC, 25 Dec), and with the whole hold he saw nothing new for about 22 s.
 */
const APP_STATUS_HOLD_MS = 6000;

/** Written into the chat when /stop halts a request, so the model never picks it up again. */
export const STOPPED_NOTE = 'Stopped: the owner sent /stop before I answered the message above. That request is cancelled.';

/** An answer promised a card, and /stop came before the card was shown. */
export const STOPPED_CARD_NOTE = 'Stopped: the owner sent /stop before the card for the message above was shown. No card was made and nothing is set, sent or added.';

/** Kept in the chat the model reads when /stop cut a reply that was going out in parts. */
export const STOPPED_MID_NOTE = 'The owner sent /stop while the reply above was going out. He saw only its first part.';

/** Kept in the chat the model reads when a reply could not be sent. */
export const UNSENT_NOTE = 'Sending failed: he did not see all of the reply above.';

/** Hands: said to a run that was started again because the first try's reaction line stood after other words. It asks for no workings: Opus declines that. */
const STRAY_NOTE = 'Your last try at this reply was not sent: its reaction line stood after other words, or its emoji is not one the chat app takes. The first line is the reaction, one emoji from the list or a single dot; after it comes only what you say to him, and an answer he asked for is always said. When nothing needs saying, that one line is the whole reply.';

/** The first try's words go with it, so an answer in them can be said again. Never when other people's text is in view: this note is the app's own voice. */
const strayWords = (text: string): string => (text ? ` The words of that try, as it stood: ${JSON.stringify(text.slice(0, 2000))}. What answers him in them is said again.` : '');

/**
 * True when `line` is the app's own "Morning brief: HH:MM." and the reply already says that time ("7:20", "07:20",
 * "7.20", and for a full hour "8am", "8 baje", "8 बजे"), or is "Morning brief: off." and the reply says so ("done, no more 7:30 calls").
 */
export function saysBriefTime(reply: string, line: string): boolean {
  if (line === 'Morning brief: off.' || line === 'Evening brief: off.') return /\b(?:(?<!(?:day|days|time|week|night) )off(?! (?:day|work))|no more|no brief|stopped|won'?t|band|nahi|nahin)\b|बंद|नहीं/i.test(reply);
  const m = /^(?:Morning|Evening) brief: (\d{2}):(\d{2})\.$/.exec(line);
  if (!m || reply.trim() === '') return false;
  const h = String(Number(m[1]));
  const clock = new RegExp(`(?<![\\d:.])0?${h}[:.]${m[2]}(?![\\d])`);
  const round = new RegExp(`(?<![\\d:.])0?${h}\\s*(?:am|a\\.m\\.|baje|बजे|o'clock)`, 'i');
  if (clock.test(reply) || (m[2] === '00' && round.test(reply))) return true;
  // An evening time is said the way people say it: "9 pm", "8:30 pm", "raat 9 baje".
  if (Number(h) <= 12) return false;
  const twelve = Number(h) - 12;
  return new RegExp(`(?<![\\d:.])0?${twelve}${m[2] === '00' ? '(?:[:.]00)?' : `[:.]${m[2]}`}\\s*(?:pm\\b|p\\.m\\.|baje|बजे|o'clock)`, 'i').test(reply);
}

/** What the app lends to speak, beside the parts that tools use. */
export interface SpeakParts extends JigriParts {
  /** The extras that are switched off (src/extras.ts). */
  readonly off: ReadonlySet<Extra>;
  readonly taps: ReminderTaps | undefined;
  /** M11: the cap on bubbles for one reply. */
  readonly maxBubbles: number;
  readonly liveStatus: { holdMs: number };
  /** Live writing: when previews went out in the last 30 seconds, of all his work together; and those on their way. */
  draftCalls: number[];
  readonly previewing: Set<Promise<void>>;
  /** Replies going out in parts, and what ends the pause between two of them. /stop waits for the ones and calls the others. */
  readonly bubblings: Set<Promise<void>>;
  readonly skips: Set<() => void>;
  /** His messages that had to wait, when each of his messages arrived, the lines still being gathered, and which message the last thing sent was for. */
  readonly waited: Set<string>;
  readonly arrivedAt: WeakMap<InboundMessage, number>;
  readonly burst: { readonly lines: readonly InboundMessage[] } | undefined;
  lastOutFor: string | undefined;
  /** The turn of a message; his messages that have no answer yet. */
  of: (m: InboundMessage) => Turn;
  unanswered: (m: InboundMessage) => InboundMessage[];
  /** An answer to it lands right under it. */
  under: (m: InboundMessage) => boolean;
  /** One message to him; the reaction; a card. Commands and cards use these too. */
  send: (m: InboundMessage, text: string) => Promise<void>;
  sayLimit: (m: InboundMessage, limit: Limit) => Promise<void>;
  putReaction: (m: InboundMessage, emoji: string) => Promise<void>;
  answerPicked: (m: InboundMessage) => void;
  propose: (m: InboundMessage, requests: ReminderRequest[], write: WriteRequest | undefined, tainted: boolean, live?: () => boolean, watches?: WatchRequest[], errands?: ErrandRequest[]) => Promise<void>;
  cardWaits: () => boolean;
  tapHintDue: () => boolean;
  between: (m: InboundMessage) => void;
  quoteFor: (m: InboundMessage) => string | undefined;
  /** The text once it is on disk, or with a word that it is not yet. */
  onceKept: (text: string) => Promise<string>;
  /** What he has just had erased for good is still being cleaned out: words go through `unnamed` before the chat keeps them. */
  readonly erasedNow: readonly unknown[];
  unnamed: (text: string) => string;
}

/** One run, as understand, decide and the app hand it over. */
export interface SpeakGiven {
  readonly jigri: SpeakParts;
  readonly m: InboundMessage;
  readonly epoch: number;
  readonly t: Turn;
  readonly job: Job;
  readonly heard: ReturnType<typeof understand>;
  /** What the tools of the run have done: its own lines, the reminders it set, the pages its searches found, what goes on a card. */
  readonly own: { lines: string[]; set: ReminderRequest[]; ids: number[] };
  readonly webTexts: string[];
  readonly cards: ReminderRequest[];
  readonly watchCards: WatchRequest[];
  readonly errandCards: ErrandRequest[];
  /** False once the run is over. Written here, asked by everyone through `stopped`. */
  readonly going: { open: boolean };
  /** For the log: when this run was started, and when its first step or word came back. */
  readonly times: { run: number; first: number };
  readonly stopped: () => boolean;
}

/**
 * M12, module "speak" (docs/feel/M12-modules.md): what does he see, and once? The status line, the typing sign and the reaction while the run goes on, the
 * previews, and then the answer: which words, which of the app's own lines, which links, in how many messages, and the cards after it.
 */
export function speakFor({ jigri, m, epoch, t, job, heard, own, webTexts, cards, watchCards, errandCards, going, times, stopped }: SpeakGiven) {
  const { fwd, ownerText, state, meant, others, shownErrand } = heard;
  // Each line of his is answered on its own (his choice, 15 Dec): a line he sends while this runs gets its own run beside it.
  const latest = m;
  let reactSent: Promise<boolean> | undefined;
  /** "typing" again after something of this run went out while it still works: the chat app takes the sign away with every message that arrives. */
  const stillTyping = (): void => void jigri.channel.typing?.(m.senderId, m.channel).catch(() => undefined);

  // Live status: each step the run takes changes the turn's line. Fixed app words only, picked by the kind of step.
  const started = Date.now();
  /** The job's one status line now says this step, if the step has words. No line while the run is younger than the hold time. */
  const showStep = (step: Step): void => {
    const words = stepWords(step, job.startedAt, jigri.now());
    if (!words) return;
    job.step = step;
    // The line quotes his message when he has written again since, or another run has sent him something (S4-T2),
    // so he can tell which work it is about. The quote is not used up: the answer itself may still carry it,
    // and the line goes on quoting after a picture of this run has carried it.
    const quote = m.messageId && ((t.quoted && !jigri.off.has('thread')) || (jigri.waited.has(m.messageId) && !(jigri.feel.poke && jigri.under(m)))) ? m.messageId : undefined;
    if (m.channel === 'telegram') jigri.lastOutFor = m.messageId ?? '';
    const hold = step.kind === 'tool' && /(^|_)(use|my)_apps?$/.test(step.name) ? Math.min(jigri.liveStatus.holdMs, APP_STATUS_HOLD_MS) : jigri.liveStatus.holdMs;
    t.status?.step(m, words, quote, Math.max(0, hold - (Date.now() - started)));
  };
  /** The brain's one reaction goes on his message: asked for with the react tool, or (feel.lead) as the first line of its reply. */
  const tap = (emoji: string): void => {
    state.reactedIn = state.tries;
    state.reacted = emoji;
    jigri.answerPicked(latest);
    // Not waited for: a slow chat app must not hold the run. Whether it landed is checked when the reaction is the whole answer.
    reactSent =
      latest.messageId && jigri.channel.react
        ? jigri.putReaction(latest, emoji).then(
            () => true,
            () => {
              // M11: the emoji did not land, so the eyes put on arrival would stay for good. They come off.
              if (jigri.feel.eyes && latest.messageId) void jigri.channel.unreact?.(latest.senderId, latest.messageId, latest.channel).catch(() => undefined);
              return false;
            },
          )
        : Promise.resolve(false);
  };

  // 18 Dec (page v10, G5/G6): a reply that opens with one emoji alone on its line has reacted. It is tapped the moment that line
  // is written, in whichever block of the run it comes first, and is never shown as words. One reaction per message, as with the tool.
  const lead = jigri.feel.lead === true;
  /** For the log: whether its words are looked at while it writes, how many previews the chat app took, how many it did not, and when the first one went out. */
  const drafts = { on: false, sent: 0, not: 0, first: 0 };
  /** For the log: when the block being written began, when it last grew, and how long it is. */
  const block = { at: 0, last: 0, chars: 0 };
  /** The preview calls, one after the other, so an older one cannot land on a newer one or on the answer. */
  let drafting: Promise<void> = Promise.resolve();
  /** He asks for an emoji itself: one alone on its line is then the answer. */
  const emojiAsked = /\b(?:emojis?|emoticons?|smileys?)\b/i.test(ownerText);
  /** What the starts of the run ask of this part: the previews, and a reaction line that came late. */
  const says = ({ changed, didSomething }: { changed: () => boolean; didSomething: () => boolean }): Says => {
    // M11, live writing: a longer answer shows in the chat while it is written, also after news, a look-up, a photo or a file (the owner, 26 Dec
    // 2026: "if theirs shows it while it writes, ours should too"). It is a preview; the answer is checked and sent as always. So what those
    // checks could still take out is not shown early: the app's control lines, every link, and words about other work that may just have been
    // stopped. A message he forwarded is still answered without a preview, and so is an ask to erase, whose words are checked against what was erased.
    // One preview bubble per message of his. A block of text that a tool call follows was not the answer: the bubble then shows
    // "..." until the answer is written into it or sent. Telegram takes a preview away by itself after 30 seconds or when a message is sent.
    const draftId = (Date.now() % 2_000_000_000) + 1;
    let drafted = 0;
    let draftAt = 0;
    let shown = false;
    /** How many previews were asked for, and the newest one: an older one still waiting its turn is skipped. */
    let asks = 0;
    const maySayStillGoing = others.length > 0 || shownErrand !== undefined;
    const preview = (text: string): void => {
      job.begun = true;
      const nth = ++asks;
      drafting = drafting
        .then(async () => {
          // One that waited behind another is not sent any more once a newer one is there, the run is over or he said stop.
          // After one the chat app did not take none follows: a refusal for too many calls would hold up the answer itself.
          if (nth !== asks || !going.open || stopped() || drafts.not > 0) return;
          jigri.draftCalls.push(Date.now());
          const took = await jigri.channel.draft!(m.senderId, draftId, text, m.channel);
          if (took === false) return void drafts.not++;
          drafts.first ||= Date.now();
          drafts.sent++;
        })
        .catch(() => void drafts.not++);
      const now = drafting;
      jigri.previewing.add(now);
      void now.then(() => jigri.previewing.delete(now));
    };
    const onDraft =
      jigri.feel.liveWriting && jigri.channel.draft && m.channel === 'telegram' && !fwd && !asksToEraseIt(meant)
        ? (soFar: string): void => {
            if (soFar === '') {
              // A new block begins: the count starts over, and words already shown give way.
              drafted = 0;
              if (shown && going.open && !stopped()) preview('...');
              shown = false;
              return;
            }
            const at = Date.now();
            const quick = asks < DRAFT_QUICK && jigri.jobs.size <= 1;
            if (!going.open || stopped() || drafts.not > 0 || at - draftAt < (quick ? DRAFT_QUICK_MS : DRAFT_EVERY_MS)) return;
            jigri.draftCalls = jigri.draftCalls.filter((t) => at - t < 30_000);
            if (jigri.draftCalls.length >= draftsIn30s(jigri.jobs.size) || jigri.draftCalls.filter((t) => at - t < 5000).length >= DRAFTS_IN_5S) return;
            let text = draftText(soFar);
            // Beside other work only whole sentences are shown, without those that call it still going on: it may be stopped while he reads.
            if (maySayStillGoing) text = withoutStillGoing(text.slice(0, Math.max(text.lastIndexOf('\n'), ...['. ', '! ', '? '].map((end) => text.lastIndexOf(end) + 1), 0)), true);
            if (text.length < DRAFT_MIN_CHARS || text.length <= drafted) return;
            drafted = text.length;
            draftAt = Date.now();
            shown = true;
            preview(text);
          }
        : undefined;
    const onText =
      lead || onDraft
        ? (soFar: string): void => {
            if (times.first === 0 && soFar !== '') times.first = Date.now();
            if (soFar === '') block.at = 0;
            else {
              block.last = Date.now();
              block.at ||= block.last;
              block.chars = soFar.length;
            }
            const first = lead && soFar !== '' ? leadReaction(soFar, false) : undefined;
            if (first && !state.reacted && going.open && !stopped() && m.channel === 'telegram' && TELEGRAM_REACTIONS.has(first.emoji)) tap(first.emoji);
            // Nothing is previewed before it is known where the answer starts: a line written before the emoji line is never shown.
            if (first) onDraft?.(first.rest);
            // '' = a new block starts: the preview is cleared as before.
            else if (!lead || soFar === '' || leadSettled(soFar)) onDraft?.(soFar);
          }
        : undefined;

    /** A complete reply whose reaction line stood after other words: asked for once more, and used as it is when that fails. */
    let strayed: BrainReply | undefined;
    drafts.on = onText !== undefined;
    return {
      begins: () => void (drafted = 0),
      again: () => (strayed ? STRAY_NOTE + (state.outside ? '' : strayWords(wordsOf(strayed.text))) : ''),
      read: (got, attempt) => {
        let reply: BrainReply | undefined = got;
        if (lead && attempt === 1 && !state.reacted && !state.asked && !state.spoken && !didSomething() && !stopped() && (emojiAsked ? strayLead(reply.text) : askAgain(reply.text))) {
          jigri.store.audit('job', strayLead(reply.text) ? 'lead: the reaction line came after other words, the reply is asked for once more' : 'lead: an emoji that cannot be tapped stood alone, the reply is asked for once more');
          // Its emoji is known already, so his message gets it now: the second try can take many seconds (14.7 and 18.9 on 25 Dec).
          // Not with a card waiting: a bare emoji would read as done (law 5).
          const early = emojiAsked || jigri.cardWaits() ? undefined : strayLead(reply.text);
          if (early?.emoji && (m.channel !== 'telegram' || TELEGRAM_REACTIONS.has(early.emoji))) tap(early.emoji);
          strayed = reply;
          reply = undefined;
        }
        // A second try with nothing in it at all is a failed one: the first reply is used.
        else if (strayed && !reply.text.trim() && !state.asked && !state.spoken && !didSomething() && !stopped()) reply = undefined;
        return reply;
      },
      over: (last) => {
        let reply = last;
        // The second try failed: the first reply was complete, so he gets that one. Not when the second did something it could not tell of.
        if (!reply && strayed && !changed()) {
          reply = strayed;
          state.asked = undefined; // the failed try's question and spoken words do not belong to this reply
          state.spoken = undefined;
        }
        // The second try holds an emoji or a dot and no words. What the first one said is an answer when his message asks for one.
        else if (reply && strayed && !state.asked && !state.spoken && !didSomething() && !wordsOf(reply.text) && wordsOf(strayed.text)) {
          const kept = asksForWords(ownerText);
          jigri.store.audit('job', `lead: the second try has no words, the ${wordsOf(strayed.text).length} chars of the first were ${kept ? 'sent' : 'not sent'}`);
          if (kept) reply = strayed;
        }
        // He had this work stopped from another run while it was between two tries.
        if (job.cancelled) return undefined;
        // The run is over. From here a tool call of it that is still on its way is refused, and no further step is shown.
        going.open = false;
        return { reply };
      },
      ...(onText ? { onText } : {}),
    };
  };
  /** The run is over: what he gets of it. `held`: the kept question the note showed. */
  const answer = async ({ reply, limit }: { reply: BrainReply | undefined; limit: Limit | undefined }, held: Waited | undefined, appsApproved: string[]): Promise<void> => {
    // M11: a preview still on its way lands before the answer, never after it. Not waited for long.
    if (drafts.on) await Promise.race([drafting, new Promise<void>((r) => setTimeout(r, 1500).unref())]);
    if (drafts.sent + drafts.not > 0) jigri.store.audit('job', `live writing: ${drafts.sent} preview(s) shown, ${drafts.not} not taken${drafts.first ? `, the first ${Date.now() - drafts.first} ms before the answer was complete` : ''}; ${block.chars} characters written in ${block.last - (block.at || block.last)} ms`);
    // Its own-words check, if nothing asked for it, is ended now and not when the answer has gone out.
    job.check.abort();
    t.status?.settle();
    if (epoch !== jigri.epoch) return;
    if (!reply) {
      // What was done is still said; the rest is one honest line.
      if (own.lines.length > 0) await say(jigri, m, own.lines.join('\n'), state.fromUntrusted);
      if (limit) await jigri.sayLimit(m, limit);
      // A step in his app that he approved is named: without it "try again in a minute" would have it done twice.
      if (appsApproved.length > 0) await jigri.send(m, `${limit ? '' : 'I lost my brain halfway through that. '}${appUnsureText(appsApproved)}`);
      else if (!limit && (state.delivered === 0 || own.lines.length === 0)) await jigri.send(m, TEXT.brainDown);
      if (cards.length > 0 || state.write || watchCards.length > 0 || errandCards.length > 0) await jigri.propose(m, cards, state.write, true, () => epoch === jigri.epoch, watchCards, errandCards);
      return;
    }
    jigri.store.audit('model', `${reply.model} in=${reply.inputTokens} out=${reply.outputTokens}`);
    // Cards that follow the answer are on record before it goes out, so a restart in between still shows them.
    if (cards.length > 0 || state.write || watchCards.length > 0 || errandCards.length > 0) jigri.work.cards(m, JSON.stringify({ requests: cards, ...(state.write ? { write: state.write } : {}), ...(watchCards.length > 0 ? { watches: watchCards } : {}), ...(errandCards.length > 0 ? { errands: errandCards.length } : {}) }));
    jigri.store.audit('job', `hands timing: waited ${times.run - started} ms for its turn and earlier tries, first step after ${times.first ? times.first - times.run : -1} ms, done after ${Date.now() - times.run} ms, ${state.tries} start(s)${state.deep ? (state.hard ? ', thinking hardest' : ', thinking harder') : ''}`);
    // Its own spoken words (his choice, 15 Dec), never from an answer written out of other people's text.
    if (t.speech) t.speech.say = state.fromUntrusted ? undefined : state.spoken;
    // Buttons only under a question that saw his own words only; otherwise it goes out as plain words.
    const question = state.asked;
    const buttons = question !== undefined && !state.outside && !state.fromUntrusted;
    // It goes out after the answer: on record before that, so a restart in between still asks it.
    if (question) jigri.work.question(m, { text: buttons ? `${question.question} (${question.options.join(' / ')})` : question.question, outside: !buttons });

    // feel.lead: the emoji line the answer opens with is its reaction, not words. Tapped here when the stream did not show it.
    const opened: ReturnType<typeof leadReaction> = lead ? (leadReaction(reply.text, true) ?? strayLead(reply.text)) : undefined;
    if (opened && opened.emoji && !state.reacted && (m.channel !== 'telegram' || TELEGRAM_REACTIONS.has(opened.emoji))) tap(opened.emoji);
    if (opened?.dropped) jigri.store.audit('job', `lead: ${opened.dropped.length} chars written before the reaction line were not sent`);
    let text = clean(withoutReact((opened ? opened.rest : reply.text).slice(0, MAX_REPLY))).trim();
    if (lead && !emojiAsked) text = tuckEmoji(text, !!state.reacted);
    // He asked to have something erased, the reply says it is, and this turn erased nothing: the app says so itself.
    if (own.set.length === 0 && own.lines.every((l) => /^Forgot: /.test(l) || l === TEXT.memoryRejected) && asksToEraseIt(meant) && saysErased(text) && !(jigri.now().getTime() - Date.parse(jigri.store.getKv(ERASED_KV) ?? '') < 10 * 60_000)) own.lines.push(TEXT.nothingErased);
    // Looked at now, as the words go out: his other work may have been stopped or sent while this answer was being written.
    // So also when he has asked for a stop in a line that is still being read (his PC, 26 Dec: "still cooking" 3 s after "stop the infographic").
    // Or in one that still waits a moment for more lines (his PC, 26 Dec, 1.1 s after his stop).
    const stopAsked = jigri.unanswered(m).some((x) => (jigri.arrivedAt.get(x) ?? 0) > job.bornAt && looksLikeStop(x.text ?? '')) || (jigri.burst?.lines ?? []).some((x) => looksLikeStop(x.text));
    if (others.length > 0 && (stopAsked || (!others.some((j) => jigri.jobs.has(j)) && !(shownErrand && !shownErrand.e.over)))) {
      const now = withoutStillGoing(text, stopAsked && state.delivered > 0);
      if (now !== text) jigri.store.audit('job', `hands: ${text.length - now.length} chars about work that is over or being stopped were not sent`);
      text = now;
    }
    // M12: the app no longer reads what the brain says of a reminder. The log says in numbers when an hour is missing, so that a week shows if that is missed.
    const hourless = jigri.feel.poke && !fwd && text ? withoutTheirHour(state.asked ? `${text} ${state.asked.question}` : text, own.set, jigri.tz) : 0;
    if (hourless > 0) jigri.store.audit('job', `reminder told without its hour (${hourless} of ${own.set.length})`);
    const tail = own.lines.filter(Boolean);
    /** As shown to him: the look-up line is for the chat the model reads only. */
    const tailShown = tail.filter((l) => !LOOKED_UP.test(l));
    // 25 Dec (real run): a watcher was confirmed in three messages: "done", a remark, the app's line. His own few words go as one.
    if (tailShown.length > 0 && tailShown.every((l) => l.startsWith('Watching: '))) text = oneLine(text);
    // M12 (B4): reminders and nothing else asked, so what it says of them is one message.
    const onlyReminders = own.lines.length > 0 && own.lines.every((l) => l.startsWith('Reminder set') || l.startsWith('Cancelled: '));
    if (jigri.feel.poke && !fwd && state.beside === '' && onlyReminders && !state.lookedUp && state.delivered === 0 && !state.asked && cards.length + watchCards.length + errandCards.length === 0 && !state.write)
      text = oneMessage(text, own.lines.length - state.movedTo.size);
    if (state.webText !== undefined) {
      // A web answer: the app, not the model, decides which links are shown (src/links.ts).
      // From every search of the run, the pages of the facts the answer uses.
      const allowed = jigri.sources ? [...new Set([...state.pricePages, ...sourcesFor(text, webTexts)])] : [];
      const g = jigri.sources ? guardLinks(clean(guardRawReply(text, allowed)), allowed) : { text, cited: [] };
      const block = jigri.sources && (g.text || g.cited.length > 0) ? sourcesBlock(allowed, MOST_SOURCES) : '';
      // A reminder set in the same turn is told by the reply's own words here too when they carry the stored time (real Telegram, 26 Dec:
      // "oven at 11:40 pm, done" and "Reminder set: Sat 26 Dec, 11:40 pm IST: check the oven" under one news answer).
      const shown = jigri.feel.poke && !fwd ? pokeTail(jigri, g.text, own, ownerText) : tail;
      const out = [[g.text, ...shown].filter(Boolean).join('\n'), block].filter(Boolean).join('\n\n');
      text = out;
      if (out) await say(jigri, m, out, true, undefined, block);
      const unseen = jigri.unnamed(tail.filter((l) => !shown.includes(l)).join('\n'));
      if (out && unseen && epoch === jigri.epoch) jigri.store.addMessage(m.channel, { role: 'assistant', text: unseen, tainted: true }, jigri.now());
    }
    // A price he asked the source of, in an answer without a web search: the link goes under it as under a web answer.
    const priceBlock = state.webText === undefined && jigri.sources ? sourcesBlock(state.pricePages, MOST_SOURCES) : '';
    if (priceBlock) text = guardLinks(clean(guardRawReply(text, state.pricePages, true)), state.pricePages, true).text;
    const linked = (s: string): string => (priceBlock ? `${s}\n\n${priceBlock}` : s);
    if (state.webText !== undefined && text) {
      // said above
    } else if (!text && tail.length === 0) {
      if (state.delivered > 0 || cards.length > 0 || watchCards.length > 0 || errandCards.length > 0 || state.write || question) t.answered = true;
      else if (state.reacted) {
        // The reaction it tapped is the whole answer. Law 5: with a card waiting, a bare emoji on "theek hai bhej do" would read as done.
        if (jigri.cardWaits() && jigri.tapHintDue()) await say(jigri, m, m.channel === 'whatsapp' || m.channel === 'imessage' ? WA_COMMAND_TEXT.typedApproval : CARD.typedApproval, state.fromUntrusted);
        else {
          t.answered = true;
          jigri.store.addMessage(m.channel, { role: 'assistant', text: reactedLine(state.reacted), ...(state.fromUntrusted ? { tainted: true } : {}) }, jigri.now());
          // A chat app with no reactions, or one that refused this one, gets the emoji as a message.
          if (!(await (reactSent ?? Promise.resolve(false)))) await jigri.send(m, state.reacted);
          else jigri.store.audit('send', `${m.channel} reaction`);
        }
      } else if (opened && !opened.emoji) {
        // The dot line and nothing after it: it chose to stay silent, with no tap ("ok", "thanks").
        t.answered = true;
        jigri.store.audit('job', 'lead: a dot and no words, nothing sent');
      } else await say(jigri, m, TEXT.noAnswer, state.fromUntrusted);
    } else if (state.fromUntrusted) {
      // 25 Dec: under the Poke look a reminder set from his own caption is told by the reply's words when they carry the stored time,
      // as on a plain turn. The chat the model reads keeps the app's full lines.
      const shown = jigri.feel.poke && !fwd ? pokeTail(jigri, text, own, ownerText) : tailShown;
      await say(jigri, m, linked([text, ...shown].filter(Boolean).join('\n')), true, undefined, priceBlock || undefined);
      const unseen = jigri.unnamed(tail.filter((l) => !shown.includes(l)).join('\n'));
      if (shown.length < tail.length && unseen && epoch === jigri.epoch) jigri.store.addMessage(m.channel, { role: 'assistant', text: unseen, tainted: true }, jigri.now());
    } else if (jigri.feel.poke) {
      // M11: the reply's own words tell a reminder set. The chat the model reads keeps the app's full lines.
      const shown = pokeTail(jigri, text, own, ownerText);
      const full = [text, ...tail].filter(Boolean).join('\n');
      const out = [text, ...shown].filter(Boolean).join('\n');
      await say(jigri, m, linked(out), false, { set: [], ids: [], lines: shown, full: own.lines }, priceBlock || undefined, out === full ? undefined : unblock(linked(full)));
    } else {
      await say(jigri, m, linked([text, ...tailShown].filter(Boolean).join('\n')), false, { ...own, lines: own.lines.filter((l) => !LOOKED_UP.test(l)) }, priceBlock || undefined);
    }
    if (question && epoch === jigri.epoch) {
      if (buttons) {
        t.speech?.said.push(question.question);
        jigri.between(m);
        await jigri.choices!.ask(m, question.question, question.options, jigri.quoteThing(m));
        jigri.work.question(m, undefined);
        t.answered = true;
      } else {
        jigri.work.question(m, undefined); // say() puts its words on record itself
        await say(jigri, m, question.question, true);
      }
    }
    // M5 law 4: no open loop from a forwarded message, or while the chat holds outside text.
    if (jigri.friend && !fwd && !jigri.historyTainted()) jigri.friend.afterReply(ownerText, opened?.dropped ? (opened.emoji ? `${opened.emoji}\n${opened.rest}` : opened.rest) : reply.text, own.set.length);
    // Asked: it is not asked a second time. Until then it stays for his next message (three days at most).
    if (held && epoch === jigri.epoch) offeredWaited(jigri.store, held, question ? `${text}\n${question.question}?` : text, jigri.now());
    if (cards.length === 0 && !state.write && watchCards.length === 0 && errandCards.length === 0) return;
    if (epoch !== jigri.epoch) return void jigri.store.addMessage(m.channel, { role: 'assistant', text: STOPPED_CARD_NOTE }, jigri.now());
    // A watcher or errand card is only ever made with outside text in view of the run, so it is always marked, also when that
    // text has since left the messages a run reads.
    await jigri.propose(m, cards, state.write, state.outside || watchCards.length > 0 || errandCards.length > 0 || jigri.historyTainted(), () => epoch === jigri.epoch, watchCards, errandCards);
    jigri.work.cards(m, undefined);
  };
  return { showStep, stillTyping, tap, says, answer };
}

/** Stores the reply in the chat and sends it. */
export async function say(
  jigri: SpeakParts,
  m: InboundMessage,
  text: string,
  tainted = false,
  undo?: { set: ReminderRequest[]; ids: number[]; lines?: string[]; full?: string[] },
  /** A web answer: its Sources block ('' when it has none). With feel.webBubbles it goes out in bubbles too, the block last. */
  webBlock?: string,
  /** M11: what the chat the model reads keeps for this reply, when it is more than what is sent (the app's full "Reminder set: ..." lines). */
  stored?: string,
): Promise<void> {
  if (jigri.of(m).keeps) {
    jigri.of(m).keeps = false;
    if (jigri.store.unsaved) text = await jigri.onceKept(text);
  }
  const t = jigri.of(m);
  const web = jigri.feel.bubbles === true && jigri.feel.webBubbles === true && webBlock !== undefined;
  // Bubbles: a chat reply written from his own words goes out line by line; the history keeps it as one reply.
  // Splitting a web answer into several messages changes nothing in what it may do: it is still marked as outside text.
  const parts = web
    ? bubbles(text, webBlock ? [webBlock] : [], jigri.maxBubbles, jigri.feel.poke === true)
    : jigri.feel.bubbles && undo && !tainted && !t.status?.showing
      ? bubbles(text, undo.lines, jigri.maxBubbles, jigri.feel.poke === true)
      : [jigri.feel.poke ? unblock(text).split('\n').map(plain).join('\n') : unblock(text)];
  text = web ? unblock(text) : parts.join('\n');
  t.speech?.said.push(text);
  const sent = text;
  if (stored !== undefined) text = stored;
  // A reply that confirms an erase is kept without any line that names the erased thing (run 5, 25 Dec 2026: "your pune secret is gone with it" stayed stored).
  if (jigri.erasedNow.length > 0) {
    text = jigri.unnamed(text) || 'Erased it for good, as he asked.';
  }
  // An answer that takes the place of a "Searching..." line has not reached him until that line is rewritten.
  t.answered = t.status?.showing !== true;
  jigri.store.addMessage(m.channel, { role: 'assistant', text, ...(tainted ? { tainted: true } : {}) }, jigri.now());
  // From here a restart does not write this answer a second time: it sends the parts that had not gone.
  jigri.work.said(m, parts.length > 0 ? parts : [sent]);
  const gone = (): void => jigri.work.partSent(m);
  text = sent;
  // The app's own lines ("Reminder set: ...", "Saved: ..."): what they say is done, so he is told whatever happens to the rest.
  // Under a web answer they are the lines of the reply that asked for the lookup.
  // M11: `full` are those lines when fewer are shown under the reply: if the reply is cut short, he still gets all of them.
  const own = (undo?.full ?? undo?.lines ?? (web ? t.ownDone : [])).filter(Boolean).join('\n');
  t.sourcesNow = web && webBlock ? webBlock : undefined;
  try {
    let first = true;
    if (web && parts.length > 1 && t.status?.showing) {
      // The first bubble is written over the "Searching..." line; the rest follow as new messages.
      const epoch = jigri.epoch;
      const counted = t.answered;
      if (await t.status.replace(m, parts[0]!)) {
        t.answered = true;
        gone();
        parts.shift();
        first = false;
        if (epoch !== jigri.epoch) {
          // /stop came while the first bubble was being written: the rest stays unsent, a reminder already set is still said.
          cutShort(jigri, m, STOPPED_MID_NOTE, own);
          if (own) await jigri.send(m, own);
          return;
        }
      } else if (epoch !== jigri.epoch) {
        // /stop got there first: the line reads "Stopped." and no answer follows it.
        if (counted) jigri.store.addMessage(m.channel, { role: 'assistant', text: STOPPED_NOTE }, jigri.now());
        return;
      }
    }
    if (parts.length < 2) return void (await sayLast(jigri, m, parts[0] ?? text, undo, first), gone());
    await inBubbles(jigri, m, parts.slice(0, -1), gone, async (cut) => {
      if (!cut) return void (await sayLast(jigri, m, parts[parts.length - 1]!, undo), gone());
      // /stop came between two bubbles: the rest of the model's words stay unsent.
      cutShort(jigri, m, STOPPED_MID_NOTE, own);
      if (own) await sayLast(jigri, m, own, undo);
    });
  } catch (e) {
    // A message that did not go out: the chat must not claim he was told. The app's own lines get one more try.
    let told = false;
    if (own && parts.length > 1) {
      try {
        await sayLast(jigri, m, own, undo);
        told = true;
      } catch {
        // counted below
      }
    }
    cutShort(jigri, m, UNSENT_NOTE, told ? own : '');
    throw e;
  } finally {
    t.sourcesNow = undefined;
  }
}

/** Sends the leading bubbles of a reply, then its last message. /stop waits for the whole of it. */
export async function inBubbles(jigri: SpeakParts, m: InboundMessage, lead: string[], gone: () => void, last: (cut: boolean) => Promise<void>): Promise<void> {
  let done = () => {};
  const going = new Promise<void>((r) => (done = r));
  jigri.bubblings.add(going);
  try {
    await last(await sendBubbles(jigri, m, lead, gone));
  } finally {
    jigri.bubblings.delete(going);
    done();
  }
}

/** The last (or only) message of a reply: with its Undo buttons, or over the "Searching..." line, or plainly. */
async function sayLast(jigri: SpeakParts, m: InboundMessage, text: string, undo?: { set: ReminderRequest[]; ids: number[] }, quote = false): Promise<void> {
  // With bubbles the first one carried the quote; the last message never quotes a second time.
  if (undo?.ids.length && jigri.feel.reminderButtons && jigri.taps && m.channel === 'telegram') {
    jigri.between(m);
    return jigri.taps.sendSet(m, text, undo.set, undo.ids, quote ? jigri.quoteFor(m) : undefined);
  }
  // M2-3: the first answer after a "Searching..." line is written over that line instead of sent as a new message.
  const t = jigri.of(m);
  const epoch = jigri.epoch;
  const counted = t.answered;
  if (t.status && (await t.status.replace(m, text))) {
    t.answered = true;
    return;
  }
  // /stop came while the line was still going out: it reads "Stopped." now, and no answer follows it.
  if (t.status && epoch !== jigri.epoch) {
    // The answer is in the chat the model reads but he never saw it. When /stop itself treated the turn as halted, it wrote that line.
    if (counted) jigri.store.addMessage(m.channel, { role: 'assistant', text: STOPPED_NOTE }, jigri.now());
    return;
  }
  t.answered = true;
  if (quote) t.quoting = jigri.quoteFor(m); // with bubbles the first one carried the quote
  await jigri.send(m, text);
}

/**
 * All but the last bubble of a reply, with a short "typing" pause after each. /stop ends the pause
 * and no further bubble goes out. True when /stop cut it short.
 */
async function sendBubbles(jigri: SpeakParts, m: InboundMessage, parts: string[], gone: () => void = () => {}): Promise<boolean> {
  const epoch = jigri.epoch;
  jigri.of(m).quoting = jigri.quoteFor(m);
  for (const part of parts) {
    if (epoch !== jigri.epoch) return true;
    await jigri.send(m, part);
    gone();
    const pause = epoch === jigri.epoch ? Math.min(jigri.feel.bubbleMs ?? 0, 3000) : 0;
    if (pause > 0) {
      void jigri.channel.typing?.(m.senderId, m.channel).catch(() => undefined);
      await new Promise<void>((r) => {
        const over = () => (jigri.skips.delete(skip), r());
        const timer = setTimeout(over, pause);
        const skip = () => (clearTimeout(timer), over());
        jigri.skips.add(skip);
      });
    }
  }
  return epoch !== jigri.epoch;
}

/**
 * M11: the app's own lines that are still shown under a reply when texting like Poke.
 * A reminder set or cancelled is told by the reply's own words alone (M12); only a reply with no words gets a line of the app's.
 * `said`: his own words of this message.
 * Notes kept or dropped ("Saved: ...", "Forgot: ...") are left out when the reply has words, but for one that holds a secret.
 * "Stopped: ..." is left out when the reply's own words say so and one piece of work was stopped.
 * Every other line ("not saved") is shown as it is.
 */
function pokeTail(jigri: SpeakParts, text: string, own: { lines: string[]; set: ReminderRequest[] }, said = ''): string[] {
  const now = jigri.now();
  const byLine = new Map(own.set.map((r) => [confirmation(r, jigri.tz), r] as const));
  const out: string[] = [];
  for (const line of own.lines.filter(Boolean)) {
    const r = byLine.get(line);
    if (LOOKED_UP.test(line)) continue;
    // M12: the brain's words are the only teller of a reminder set or cancelled, and they are not read. With none at all the app
    // says it, so nothing is silent. The chat the model reads keeps the app's full lines.
    if (r || line.startsWith('Cancelled: ')) {
      if (text.trim() === '') out.push(r ? setSays(r, now, jigri.tz, langOf(said)) : line);
      continue;
    }
    // Goal page v10, C1 (18 Dec 2026): no "Saved:" or "Forgot:" line. His memory changes silently and the reply's own
    // words say so when he asked for it. Still shown: a line about a secret (never kept unseen), and any line when the
    // reply has no words at all, so he is never left with nothing.
    if (MEMORY_LINE.test(line) && text.trim() !== '' && !holdsSecret(line)) continue;
    // The tool's answer told the model that part of a memory change did not go through; its own words say so. No form line (C1).
    if (line === TEXT.memoryRejected && text.trim() !== '') continue;
    // 26 Dec (feature 10, one short line): one piece of work he had stopped is told once. The app's line is left out only when the
    // reply's own words plainly say it stopped; "ok" alone, an emoji, no words, or more than one piece of work keeps it.
    if (line.startsWith('Stopped: ') && saysStopped(text) && own.lines.filter((l) => l.startsWith('Stopped: ')).length === 1) continue;
    // 28 Dec (golden chat 215): the same for a watcher he had stopped, "gone" and "Stopped watching: ..." under it.
    if (line.startsWith('Stopped watching: ') && saysWatchOff(text) && own.lines.filter((l) => l.startsWith('Stopped watching: ')).length === 1) continue;
    if (line.startsWith(ALREADY_SENT) && text.trim() !== '') continue;
    // 25 Dec (real run, C1): a brief time he asked for is confirmed once. When the reply's own words carry the new time,
    // the app's "Morning brief: 07:20." under it is a second confirm and is left out. A reply without the time keeps it.
    if (saysBriefTime(text, line)) continue;
    out.push(line);
  }
  return out;
}

/** The chat's note on a reply that was cut short, with what he was told all the same. */
function cutShort(jigri: SpeakParts, m: InboundMessage, note: string, told: string): void {
  const kept = jigri.unnamed(told);
  jigri.store.addMessage(m.channel, { role: 'assistant', text: kept ? `${note} He was told:\n${kept}` : note }, jigri.now());
}
