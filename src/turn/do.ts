import type { Job, Turn } from '../app.js';
import type { decideFor } from './decide.js';
import type { understand } from './understand.js';
import type { BrainReply, InboundMessage } from '../types.js';
import { type ReminderRequest } from '../reminders.js';
import { errText } from '../errors.js';
import { PlanLimit, type Limit } from '../plan-limit.js';
import { type WatchRequest } from '../watchers.js';
import { type ErrandRequest } from '../errand/texts.js';
import { LOST_CALL, LOST_CALL_NOTE, type HandsRunner } from '../agent/agent-brain.js';
import type { Step } from '../agent/steps.js';
import { ToolRefused } from '../agent/hands-host.js';
import { TEXT } from '../app-text.js';
import { TOOLS } from '../hands/tools/index.js';
import type { JigriParts, ToolRun } from '../hands/tool-run.js';

/** The tools whose "done" is about something kept: a reminder, a note, an alert, the brief, a skill. */
export const KEEPS = /^(reminder$|price_alert$|set_|cancel_|save_|stop_watch$|watch$|memory$|brief$|remember$|forget|bring_back$|erase$|follow_up$|work_note$)/;

/** How long such an answer waits for the disk, counted from when the file began to be held. */
export const KEPT_MS = 20_000;

const NOT_SAVED_NOTE = "(His PC is slow to save this: it is done, but not on disk yet. Tell him in a few words that it is noted, and to check it if the PC restarts in the next few minutes.)";

/** Live status: how often the words of a step that is still going are looked at again. */
const STATUS_BEAT_MS = 10_000;

/** Hands: the tools that change a reminder or his memory. Each goes through the own-words check (law 4). */
const OWN_WORDS_TOOLS = new Set(['reminder', 'set_reminder', 'memory', 'remember', 'forget']);

/** Hands: said to a run that was started again because it asked for more thinking time. */
export const DEEP_NOTE = 'You asked for more thinking time for this message, and this run has it. There is no need to ask for it again.';

const DEEP_REACTED_NOTE = 'Your reaction is already on his message.';

/** What the starts of a run ask of the part that shows him its words: the previews, and a reaction line that came late. */
export interface Says {
  /** A start begins: nothing of it has been shown yet. */
  begins: () => void;
  /** What a second start is told of the first reply. */
  again: () => string;
  /** A reply has come. Undefined: it is asked for once more. */
  read: (reply: BrainReply, attempt: number) => BrainReply | undefined;
  /** No further start: which reply counts. The run is over from here on. Undefined: he had it stopped. */
  over: (last: BrainReply | undefined) => { reply: BrainReply | undefined } | undefined;
  /** What it has written so far, while it writes. */
  onText?: (soFar: string) => void;
}

/** What the app lends to do, beside the parts that tools use. */
export interface DoParts extends JigriParts {
  /** Every hands run until its model has stopped or answered. /stop says "Stopped" once these are over. */
  readonly running: Set<Promise<unknown>>;
  /** Waits for a line of his that is still being read: it may be a stop. */
  newerLineRead: (j: Job) => Promise<void>;
  /** S4-T1: the next thing sent quotes his message when something stands between the two. */
  between: (m: InboundMessage) => void;
}

/** One run, as understand, decide and speak hand it over. */
export interface DoGiven {
  readonly jigri: DoParts;
  readonly hands: HandsRunner;
  readonly m: InboundMessage;
  readonly epoch: number;
  readonly t: Turn;
  readonly job: Job;
  readonly heard: ReturnType<typeof understand>;
  readonly decide: ReturnType<typeof decideFor>;
  /** Its own lines and the reminders it set; the pages its searches found; what goes on a card after the answer. Filled by the tools. */
  readonly own: ToolRun['own'];
  readonly webTexts: string[];
  readonly cards: ReminderRequest[];
  readonly watchCards: WatchRequest[];
  readonly errandCards: ErrandRequest[];
  /** For the log: when this run was started, and when its first step or word came back. */
  readonly times: { run: number; first: number };
  /** /stop, a stop from another run, or the end of the run: asked anew each time. */
  readonly stopped: () => boolean;
  /** Speak's: the status line, the typing sign, the reaction. */
  readonly showStep: (step: Step) => void;
  readonly stillTyping: () => void;
  readonly tap: (emoji: string) => void;
}

/**
 * M12, module "do" (docs/feel/M12-modules.md): what happened? The gate every tool call passes, "done" once it is on disk, what is held back once, what
 * other work did meanwhile, and the starts of the run. It sends no words of its own: a picture or file goes out through handOver, by the tool that made it.
 */
export function doFor({ jigri, hands, m, epoch, t, job, heard, decide, own, webTexts, cards, watchCards, errandCards, times, stopped, showStep, stillTyping, tap }: DoGiven) {
  const { fwd, media, ownerText, state, appsRead, shownFacts, diaryBefore, shownJobs, shownTasks, before, sentAt, carriedOn, spansFrom, approvedBefore, shownWatchers, shownTraps, history, meant, hisLines, others, shownErrand, checkable } = heard;
  const { askOwn, cancelledOne, act, keepRepeat, noLeak, lookupGate, wordless, ownYes, afterOutside, hisWords, askAlone, earlyLines, ownAsks, ownSays, ownSkill } = decide;

  /** What each search of this message found, by its words: the same search is not sent twice. */
  const searched = new Map<string, string>();
  /** What this run already started to watch: the own-words check of the next one is told, so one ask cannot become a row of them. */
  const watchStarted: string[] = [];
  /** Lines of the early check that a watcher was already made from. */
  const watchesUsed = new Set<string>();
  /** What each call that started a watcher had asked for: the watcher can carry the early check's words, and the same call again is no second one. */
  const watchAsked = new Set<string>();
  /** A picture or file has started going out. Such a run is never started again. */
  let sending = false;
  /** Those steps, and the ones approved in this run: named to him if the brain fails before it could say how they went. */
  const appsApproved = [...approvedBefore];
  /**
   * Carried on after a restart: what this try was already told about work of the cut-off run ("cancel 12", "brief 08:30"). Each
   * thing is held back once, not each kind: several calls made at the same moment have all not read the answer yet. After three of
   * a kind the model has read it, and says the same thing in other words.
   */
  const toldOnce = new Set<string>();
  const holdOnce = (kind: string, which: string): boolean => {
    const key = `${kind} ${which}`;
    if (toldOnce.has(key) || [...toldOnce].filter((k) => k.startsWith(`${kind} `)).length >= 3) return false;
    toldOnce.add(key);
    return true;
  };
  /** A picture or file asked for again on a carried-on message is held back once: the run is told what he already has. */
  const heldBack = (kind: 'picture' | 'file', label: string): void => {
    const had = before.sent ?? [];
    if (had.length === 0 || !holdOnce(kind, label)) return;
    const list = had.map((x) => `a ${x.kind}${x.label && !before.outside ? ` ("${x.label}")` : ''}${x.sent ? '' : ', which was going out when the app stopped and may not have reached him'}`).join('; ');
    throw new ToolRefused(`Not sent. Before the restart this same message of his already got: ${list}. If this ${kind} is that one again, do not send it: he has it (or ask him in one short line whether it arrived). Only if his message asks for a further, different ${kind} call the tool once more.`);
  };
  /** The price traps a call of this run has already dealt with. */
  const trapsDone = new Set<object>();
  /** More thinking time is only for a run that has done nothing yet: one that sent, set or looked up something is not started again. */
  const tooLate = (): boolean => sending || state.delivered > 0 || state.acted || state.lookedUp || state.wanted || state.noted || cards.length > 0 || watchCards.length > 0 || errandCards.length > 0 || state.write !== undefined || state.asked !== undefined;
  /**
   * A lookup is starting. Its words go on the job's one line, under the same rules as every step, when
   * the step stream has not put any there yet. There is no second line of the lookup's own.
   */
  const lineFor = (tool: string): void => {
    if (!job.step) showStep({ kind: 'tool', name: tool });
  };
  /**
   * The other work this run was told of can end while it works: he stops it in a newer line, or its result goes out. Said with the
   * next tool answer, once for each. Without it a run ended its own csv with "BGP picture's still being drawn", ten seconds after
   * he had been told that the picture was stopped (real Telegram, 26 Dec 2026).
   */
  const overTold = new Set<Job>();
  const sinceShown = (tool: string): string => {
    const over = others.filter((j) => !overTold.has(j) && !jigri.jobs.has(j));
    for (const j of over) overTold.add(j);
    // This run stopped it itself: that tool's own answer says all there is to say.
    if (tool === 'stop_job' || over.length === 0) return '';
    const cut = over.filter((j) => j.cancelled).map((j) => j.what);
    const done = over.filter((j) => !j.cancelled).map((j) => j.what);
    return `\n(${[
      ...(cut.length > 0 ? [`Stopped on his word since this run began, nothing comes from it: ${cut.join('; ')}.`] : []),
      ...(done.length > 0 ? [`No longer running, what it had for him is in the chat: ${done.join('; ')}.`] : []),
    ].join(' ')} He knows. Never say it is still going on; do not bring it up.)`;
  };
  /** For the log: when each tool call of the run arrived and how long the app took to answer it. Tool names are the app's own; numbers only beside them. */
  const timed = async (name: string, a: Record<string, unknown>): Promise<string> => {
    const at = Date.now();
    const safe = /^[a-z_]{1,40}$/.test(name) ? name : 'unknown';
    try {
      const said = await call(name, a);
      const news = sinceShown(name);
      // "Done" is answered once it is on disk (src/aside-db.ts). Only this step waits.
      // An erase that is not on disk has said so already.
      return (!KEEPS.test(name) || said.includes(TEXT.eraseUnsaved) || (await jigri.store.savedSoon(KEPT_MS)) ? said : `${said} ${NOT_SAVED_NOTE}`) + news;
    } finally {
      jigri.store.audit('job', `hands tool ${safe}: asked ${times.run ? at - times.run : -1} ms into the run, answered after ${Date.now() - at} ms`);
    }
  };
  /** Just before a finished picture or file goes out: a "stop that" he wrote meanwhile comes first. From here on a stop is too late for it. */
  const handOver = async (flight: AbortController | undefined, name: string, record: ['picture' | 'file', string], send: () => Promise<unknown>): Promise<void> => {
    await jigri.newerLineRead(job);
    if (stopped() || flight?.signal.aborted) throw new ToolRefused('He stopped this. Do nothing more.');
    sending = true;
    // The drawing is over: its status words are not shown again by the beat, which once put "drawing the picture, 50s in" under the picture itself (run 26).
    job.step = undefined;
    // S4-T1: as the first thing this run sends, it quotes his message when something stands between the two.
    jigri.between(m);
    const mine = [...job.sent, name];
    job.sent = mine;
    // On record before it leaves, so a restart in the middle of the upload knows something was on its way.
    const mark = jigri.work.sending(m, ...record);
    try {
      await send();
      jigri.work.delivered(m, mark, true);
    } catch (e) {
      jigri.work.delivered(m, mark, false);
      // It did not go out after all.
      job.sent = mine.slice(0, -1);
      throw e;
    }
  };
  const tools: ToolRun = { jigri, state, m, epoch, t, job, fwd, media, ownerText, appsRead, webTexts, searched, own, watchCards, watchStarted, watchesUsed, watchAsked, errandCards, shownFacts, diaryBefore, shownJobs, shownTasks, before, sentAt, carriedOn, spansFrom, approvedBefore, appsApproved, holdOnce, heldBack, shownWatchers, shownTraps, trapsDone, stopped, history, meant, hisLines, others, shownErrand, checkable, cancelledOne, act, keepRepeat, noLeak, lookupGate, wordless, ownYes, afterOutside, hisWords, askAlone, earlyLines, ownAsks, ownSays, ownSkill, tooLate, stillTyping, lineFor, tap, handOver };
  const call = async (name: string, a: Record<string, unknown>): Promise<string> => {
    if (stopped()) throw new ToolRefused('He stopped this. Do nothing more.');
    // This run is about to be ended and started again: a call made beside the ask for more thinking time would be made a second time.
    // Not so a reaction: it is his first sign of life in a long answer, and the second start is told that it is on his message.
    if (state.restart && name !== 'react') throw new ToolRefused('Starting again with more thinking time.');
    const tool = TOOLS.get(name);
    if (!tool) throw new ToolRefused('There is no such tool.');
    if (name !== 'react') job.begun = true;
    return tool(tools, a, name);
  };

  const onStep = (step: Step): void => {
    if (times.first === 0) times.first = Date.now();
    if (stopped()) return;
    if (step.kind === 'tool' && !/(^|_)react$/.test(step.name)) job.begun = true;
    // The run has started to write a reminder or memory call: its own-words check is asked for now, not only when the whole call has arrived.
    if (step.kind === 'tool' && OWN_WORDS_TOOLS.has(step.name) && checkable) void askOwn();
    showStep(step);
    // More thinking time (his choice, 15 Dec), taken up the moment the brain starts to ask for it: the run is ended here and started again,
    // without waiting for the rest of that reply to be written and for the tool call to come round. The same rule as in the tool itself.
    if (step.kind === 'tool' && (step.name === 'think_deeper' || step.name === 'think_hard') && !state.deep && !state.restart && !tooLate()) {
      state.restart = true;
      state.hard = step.name === 'think_hard';
      job.flight?.abort();
    }
  };
  /** A run that already sent, set or looked up something is not started again: it would do it twice. */
  const changed = (): boolean => sending || state.delivered > 0 || state.acted || own.lines.length > 0 || cards.length > 0 || watchCards.length > 0 || errandCards.length > 0 || !!state.write || appsApproved.length > approvedBefore.length;
  const didSomething = (): boolean => changed() || state.lookedUp || !!state.wanted || state.noted;
  /** The run, started at most twice, and once more when it asks for more thinking time. Undefined: stopped, nothing more is said. */
  const starts = async (note: string, says: Says): Promise<{ reply: BrainReply | undefined; limit: Limit | undefined } | undefined> => {
    // During one long step the words can still change (how long it has been going): they are looked at again now and then.
    const beat = setInterval(() => (job.step ? onStep(job.step) : undefined), STATUS_BEAT_MS);
    beat.unref();
    job.beat = beat;
    let reply: BrainReply | undefined;
    /** M13: his Claude plan's limit ended the run. */
    let limit: Limit | undefined;
    /** The first try called a tool by a name that does not exist: the second is told the full one. */
    let lostCall = false;
    for (let attempt = 1; attempt <= 2 && !reply; attempt++) {
      if (stopped()) return void clearInterval(beat);
      const ctl = new AbortController();
      job.flight = ctl;
      // An ask for more thinking time that came too late to end the last try (its reply was already there) is not held against this one.
      state.restart = false;
      state.asked = undefined;
      state.spoken = undefined;
      state.tries++;
      says.begins();
      // Carried on after a restart: a try that is started again has not read what the one before it was told, so it is held back once too.
      toldOnce.clear();
      // A run started again for more thinking time is told so: it does not ask for it, or react, a second time.
      const noteNow = [note, state.deep ? `${DEEP_NOTE}${state.reacted ? ` ${DEEP_REACTED_NOTE}` : ''}` : '', says.again(), lostCall ? LOST_CALL_NOTE : ''].filter(Boolean).join('\n\n');
      times.run = Date.now();
      times.first = 0;
      try {
        const running = hands.run(history, { note: noteNow, signal: ctl.signal, ...(media ? { attachments: media } : {}), ...(state.deep ? { deep: true } : {}), ...(state.deep && state.hard ? { hard: true } : {}), ...(attempt === 1 && !media ? { stall: true } : {}), call: timed, onStep, ...(says.onText ? { onText: says.onText } : {}) });
        const over = running.then(() => undefined, () => undefined);
        jigri.running.add(over);
        void over.then(() => jigri.running.delete(over));
        reply = await running;
        reply = says.read(reply, attempt);
      } catch (e) {
        if (stopped()) return; // halted by /stop
        if (state.restart) {
          // Jigri picked more thinking time for this message (his choice, 15 Dec): the same message once more, thinking harder.
          state.restart = false;
          state.deep = true;
          attempt--;
          jigri.store.audit('model', `hands: more thinking time asked for (${state.hard ? 'think_hard' : 'think_deeper'}), run started again`);
          continue;
        }
        jigri.store.audit('error', `hands attempt ${attempt}: ${errText(e)}`);
        lostCall = e instanceof Error && e.message === LOST_CALL;
        ctl.abort(); // whatever that run still had going (a picture being drawn) is ended
        if (e instanceof PlanLimit) limit = e.limit;
        // At the plan's limit a second try is refused like the first.
        if (limit || didSomething()) break;
      } finally {
        if (job.flight === ctl) job.flight = undefined;
        // Any way out of the loop but a further try ends the look at the step.
        if (reply || stopped()) clearInterval(beat);
      }
    }
    clearInterval(beat);
    job.begun = true;
    // Before anything else can run: a tool call of it that is still on its way finds the run over.
    const end = says.over(reply);
    return end && { reply: end.reply, limit };
  };
  return { appsApproved, changed, didSomething, starts };
}
