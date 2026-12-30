import type { WriteRequest } from '../actions/google-write.js';
import type { Joined } from '../agent/joined-tools.js';
import type { Job, Turn } from '../app.js';
import type { AppCards } from '../apps/app-cards.js';
import type { AppRunner } from '../apps/app-runner.js';
import type { Choices } from '../choices.js';
import type { ErrandMail } from '../errand-mail.js';
import type { Errand } from '../errand/errand.js';
import type { ErrandRequest } from '../errand/texts.js';
import type { Feel } from '../feel.js';
import type { Friend } from '../followups.js';
import type { Gate } from '../gate.js';
import type { GoogleAuth } from '../google/oauth.js';
import type { LoginDesk } from '../logins.js';
import type { Printer } from '../pdf.js';
import type { Renderer } from '../picture.js';
import type { ReminderRequest } from '../reminders.js';
import type { StatusLine } from '../status-line.js';
import type { Fact, Repeat, Store, Task, Watcher } from '../store.js';
import type { PriceFeed, Traps } from '../traps.js';
import type { Steps } from '../work.js';
import type { Attachment, BrainReply, Channel, ChannelAdapter, ChatTurn, InboundMessage, WebReader } from '../types.js';
import type { WatchRequest, Watchers } from '../watchers.js';
import type { WorkLog } from '../work.js';
import type { RunState } from './run-state.js';

/** The parts of the app that tools use. App has them all; a tool sees no more of it than this. */
export interface JigriParts {
  readonly gate: Gate;
  readonly tz: string;
  readonly reader: WebReader | undefined;
  readonly google: GoogleAuth | undefined;
  /** Goes up on /stop. Work that started under an older number is dropped. */
  readonly epoch: number;
  /** M4: source links under web answers, and the link guard on replies written from outside text. */
  readonly sources: boolean;
  /** M5. Undefined unless feel.friend is on: then nothing here changes. */
  readonly friend: Friend | undefined;
  readonly feel: Feel;
  /** The groups of tools offered as one: a text that names a tool asks toolName with it. */
  readonly joined: readonly Joined[];
  readonly choices: Choices | undefined;
  readonly apps: AppRunner | undefined;
  readonly appCards: AppCards | undefined;
  readonly appsLookOnly: boolean;
  readonly appRefusedMs: number;
  readonly skillsOn: boolean;
  readonly picture: Renderer | undefined;
  readonly pdf: Printer | undefined;
  readonly traps: Traps | undefined;
  readonly feed: PriceFeed | undefined;
  readonly poll: boolean;
  /** Hands: the runs in flight, oldest first, at most HANDS_AT_ONCE. /stop ends them all. */
  readonly jobs: Set<Job>;
  /** S5-W1 to W10: watchers. Undefined: none in this setup. */
  readonly watchers: Watchers | undefined;
  /** S6-A1 to A5: its own mail address. Undefined: none in this setup. */
  readonly errandMail: ErrandMail | undefined;
  /** S6-V2 to V5: the login desk (the secure page's requests, the vault). Undefined: no logins in this setup. */
  readonly logins: LoginDesk | undefined;
  /** The errand running now (one at a time): where it was asked, and whether it was asked with outside text in view. */
  readonly errand: { e: Errand; channel: Channel; to: string; outside: boolean; done: Promise<void>; status: StatusLine | undefined } | undefined;
  /** The chat app with every new message noted (see watched). Everything in the app sends through it. */
  readonly channel: ChannelAdapter;
  /** Persistence (src/work.ts): each message of his from arrival to the end of its turn, kept in the store across a restart. */
  readonly work: WorkLog;
  readonly store: Store;
  readonly now: () => Date;
  /** S4-T1: the quote for a picture, a file or a question with buttons. Before Sprint 4 only words quoted. */
  quoteThing: (m: InboundMessage) => string | undefined;
  /** One lookup, download or model call that /stop must be able to end. landed() takes it off the list again. */
  fly: () => AbortController;
  landed: (ctl: AbortController) => void;
  /** S2 law 4: the chat the model saw holds text the owner did not type. Used for the card's warning line. */
  historyTainted: () => boolean;
  /**
   * The SEND_MAIL or ADD_EVENT line in a reply, checked (spec M). Only the first one counts.
   * Returns the card to make, or the app's own line saying why there is none.
   */
  prepareWrite: (replyText: string) => { write?: WriteRequest; lines: string[]; };
  /** The quarantined reader gets the search words only. Undefined means the search failed. */
  lookUp: (query: string, epoch: number, run?: AbortSignal) => Promise<string | undefined>;
  /** Law 7 (S6-A3): mail text with every saved password of the vault hidden. Throws when it cannot be checked. */
  vaultHidden: (text: string) => Promise<string>;
  /** S6-E10: why an errand cannot run from this message, or undefined when it can. */
  errandCannot: (m: InboundMessage) => string | undefined;
  /**
   * S6-E3: starts an errand beside everything else (it holds no lane of the brain's). Gives the app's start line,
   * or undefined when one is running (one at a time). `outside`: asked for with text he did not write in view.
   */
  beginErrand: (r: ErrandRequest, channel: Channel, to: string, outside: boolean) => string | undefined;
  /** Hands: he had one run stopped from another (stop_job). It sends nothing more; what it already sent stays. */
  endJob: (j: Job) => void;
  /** One model call with one retry. The owner hears within slowMs if it is slow or failing. */
  ask: (m: InboundMessage, epoch: number, extra: string, withMemory?: boolean, attachments?: Attachment[], history?: ChatTurn[], quiet?: boolean, signal?: AbortSignal) => Promise<BrainReply | undefined>;
  dropReminder: (id: number) => void;
  /** Where /brief and set_brief keep the brief setting. `at` is a checked "HH:MM" or "off"; `city` a checked city or "off". */
  storeBrief: (at?: string, city?: string) => void;
  /** After a change to one brief: how the other one stands. */
  otherBrief: (evening: boolean) => string;
}

/** What a tool is given besides its own arguments: one object for the whole run. Only `state` changes while the run works. */
export interface ToolRun {
  readonly jigri: JigriParts;
  readonly state: RunState;
  readonly m: InboundMessage;
  readonly epoch: number;
  readonly t: Turn;
  readonly job: Job;
  readonly fwd: boolean;
  readonly media: Attachment[] | undefined;
  readonly ownerText: string;
  /** Apps: the apps this message has read from, and the seconds its app tasks have used (the brain waits only so long for one message). */
  readonly appsRead: Set<string>;
  /** Every search result of this run, each on its own: the Sources block is picked from all of them. */
  readonly webTexts: string[];
  /** What each search of this message found, by its words: the same search is not sent twice. */
  readonly searched: Map<string, string>;
  /** Its own lines and the reminders it set are also the job's, so /stop and a run beside it can see them. */
  readonly own: { lines: string[]; set: ReminderRequest[]; ids: number[] };
  /** S5-W3: a watcher asked for with outside text in view and no clear yes from his own words. It becomes a card. */
  readonly watchCards: WatchRequest[];
  /** What this run already started to watch: the own-words check of the next one is told, so one ask cannot become a row of them. */
  readonly watchStarted: string[];
  /** Lines of the early check that a watcher was already made from. */
  readonly watchesUsed: Set<string>;
  /** What each call that started a watcher had asked for: the watcher can carry the early check's words, and the same call again is no second one. */
  readonly watchAsked: Set<string>;
  /** S6-E2: an errand asked for with outside text in view and no clear yes from his own words. It becomes a card. */
  readonly errandCards: ErrandRequest[];
  /** The facts as the model was shown them: a number it gives means that list, whatever was dropped since. */
  readonly shownFacts: Fact[];
  /** The diary look-up reads what he wrote before this message. */
  readonly diaryBefore: number;
  /** The same for his reminders (S4-P2): cancel_reminder's number means the list this run was shown, whatever was set or cancelled since. */
  readonly shownJobs: ReturnType<Store['pendingJobs']>;
  /** The same for open work (src/work.ts): work_note's number means the list this run was shown. */
  readonly shownTasks: Task[];
  /** Carried on after a restart: what the run that was cut off had already done for this same message. */
  readonly before: Steps;
  /** "In 10 minutes" counts from when he asked, not from when the app was back. */
  readonly sentAt: Date | undefined;
  readonly carriedOn: boolean;
  /** The moment a span counts from: when he asked, for a message carried on; else the start of this run. */
  readonly spansFrom: Date;
  /** Steps in his apps he approved before the restart: how they ended is not known. */
  readonly approvedBefore: string[];
  /** The same, with those of this run: named to him if the brain fails before it could say how they went. */
  readonly appsApproved: string[];
  readonly holdOnce: (kind: string, which: string) => boolean;
  /** A picture or file asked for again on a carried-on message is held back once: the run is told what he already has. */
  readonly heldBack: (kind: "picture" | "file", label: string) => void;
  /**
   * And for his watchers (S5-W7): stop_watch's number means this list. Beside a forwarded message, photo or file no list is shown, so there is none to pick from.
   * The same while he has watchers switched off (WA4): the run is shown no numbers, so none of them means anything.
   */
  readonly shownWatchers: Watcher[];
  /** And for his price traps: cancel_trap's number means the list this run was shown. */
  readonly shownTraps: ReturnType<Traps['armed']>;
  /** The ones of those a call of this run has already dealt with. */
  readonly trapsDone: Set<object>;
  /** cancel_reminder's last step: the reminder goes, and what a new one in this message needs of it is kept. */
  readonly cancelledOne: (job: { id: number; text: string; dueAt: Date }) => void;
  readonly stopped: () => boolean;
  /**
   * The chat as of his message. Every try of this run, and its own-words check, read this and nothing newer:
   * a line he sends later, or an answer another run writes meanwhile, belongs to that other run.
   */
  readonly history: ChatTurn[];
  readonly meant: string | undefined;
  readonly hisLines: ChatTurn[];
  /** The runs in flight when this one starts, in the order the model is shown them. */
  readonly others: Job[];
  /** The errand running when this one starts (S6-E3): the last number of that list. */
  readonly shownErrand: { e: Errand; channel: Channel; to: string; outside: boolean; done: Promise<void>; status: StatusLine | undefined; } | undefined;
  /** Law 4: a forwarded message, or a photo or file with no words typed with it, holds no words of his own to go by. */
  readonly checkable: boolean;
  /** One reminder, memory change or follow-up, as the line the app's own checks already read. `noCard`: refused, not put on a card, when his own words do not ask for it. */
  readonly act: (kind: "REMIND" | "REMEMBER" | "FORGET", json: object, noCard?: boolean) => Promise<string>;
  /** A reminder of this run goes on repeating as the one it stands for: in the store, and in every line that tells of it. */
  readonly keepRepeat: (id: number, repeat: Repeat) => Promise<void>;
  /**
   * As many lookups as the answer needs (his choice, 15 Dec). A web search also works beside a photo or file he sent himself;
   * never with a forwarded message in view, and his mail and calendar are not read beside a photo or file.
   */
  readonly noLeak: (what: string) => void;
  readonly lookupGate: (what: string, besideMedia?: boolean) => void;
  /**
   * S5-W3: why this message holds no words of his to go by for a watcher, or undefined when it does. A forwarded
   * message is someone else's, a photo or file alone says nothing, and "Something else" is the app's own button.
   */
  readonly wordless: () => string | undefined;
  /** The question itself: his own typed lines alone, every answer hidden, and one word back. True only for a plain yes. */
  readonly ownYes: (what: string, lastOnly?: boolean) => Promise<boolean>;
  /** Looked at anew for each change: the run itself can bring such text into view. */
  readonly afterOutside: () => boolean;
  readonly hisWords: (command: string) => void;
  /** One of the checks that see his own typed lines and nothing else: no notes, no answers. '' when it failed. */
  readonly askAlone: (check: string) => Promise<string>;
  readonly earlyLines: () => Promise<string>;
  readonly ownAsks: (what: string, command: string, inView?: boolean, beside?: string[]) => Promise<void>;
  /**
   * The same one-word check without the rule about outside text in view, for a change whose every value the
   * app itself checked or holds (a trap's stored name and level, plain topic words): the text-only brain reads
   * his own typed lines alone and only a plain yes carries the change out. Never on a forwarded message or one
   * with no words of his.
   */
  readonly ownSays: (what: string) => Promise<void>;
  /**
   * A skill written from his own typed lines alone, every answer and every forwarded text hidden, for a chat in which
   * text he did not write is in view. Refused when his last lines teach nothing ("ok do that" to a web page's wish).
   */
  readonly ownSkill: () => Promise<{ name?: unknown; when?: unknown; steps?: unknown; }>;
  /** More thinking time is only for a run that has done nothing yet: one that sent, set or looked up something is not started again. */
  readonly tooLate: () => boolean;
  /** "typing" again after something of this run went out while it still works: the chat app takes the sign away with every message that arrives. */
  readonly stillTyping: () => void;
  /**
   * A lookup is starting. Its words go on the job's one line, under the same rules as every step, when
   * the step stream has not put any there yet. There is no second line of the lookup's own.
   */
  readonly lineFor: (tool: string) => void;
  /** The brain's one reaction goes on his message: asked for with the react tool, or (feel.lead) as the first line of its reply. */
  readonly tap: (emoji: string) => void;
  /** Just before a finished picture or file goes out: a "stop that" he wrote meanwhile comes first. From here on a stop is too late for it. */
  readonly handOver: (flight: AbortController | undefined, name: string, record: ["picture" | "file", string], send: () => Promise<unknown>) => Promise<void>;
}

/** One tool. What it returns is told to the brain; a ToolRefused is told to it as a refusal. `name` is for the files that serve two tools. */
export type Tool = (run: ToolRun, a: Record<string, unknown>, name: string) => Promise<string>;
