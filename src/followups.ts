import type { Brain, ChatTurn } from './types.js';
import type { Followup, Store } from './store.js';
import { clean, cut, findDirectives } from './agent/directives.js';
import { escapeTags } from './agent/claude-code-brain.js';
import { memoryNote } from './memory.js';
import { dayKey, formatWhen, inQuietHours, localIso, parseLocal, wall, wallToUtc } from './time.js';
import { NUDGE_ASK, NUDGE_KEY, NUDGE_NOTE, WELCOME_TEXT, nudgeState, nudgeText, readNudge, type NudgeRow } from './welcome.js';

/**
 * M5, "talks like a friend": what the agent says on its own.
 *
 * A follow-up is a short question the model planned from the owner's own words
 * ("Drive kaisi rahi?"), sent later by the scheduler as a normal message. The daily
 * check-in is one line the model writes when the owner has been quiet. An open loop is
 * a reminder request he never gave a time for, offered to the model once.
 *
 * Law 4: a FOLLOWUP line is acted on in one place only, `Friend.take`, and the app calls
 * that only for a reply written from the owner's own words. Every other reply goes
 * through `clean()`, which removes the line and plans nothing. And `take` only acts when
 * the app says so: not while any of the messages the model read holds outside text, and
 * not for a forwarded message. What goes out on the agent's own is checked once more
 * here: no link in any form, nothing that reads like a line of the app's, no word for a secret.
 *
 * It never talks over him: nothing is sent while a message of his is being answered or
 * within two minutes of anything he sent, and two lines of its own are half an hour apart.
 */

export const FOLLOWUP_LIMITS = {
  /** Planned and not yet sent. */
  pending: 3,
  /** Sent in one day of the owner's zone. */
  sentPerDay: 3,
  maxText: 200,
  minAheadMs: 10 * 60_000,
  maxAheadDays: 14,
  /** A follow-up this late is dropped, not sent. */
  lateDropMs: 12 * 3_600_000,
};

/** The app's own answers to /followups. */
export const FOLLOWUP_TEXT = {
  none: 'No follow-ups planned. I may check in once a day when you have been quiet. To switch that off: /followups off',
  listTail: 'To cancel one: /followups cancel 1. To switch all off: /followups off',
  isOff: 'Follow-ups and check-ins are off. To switch them on: /followups on',
  off: 'Follow-ups and check-ins are off. I will only write when you write, plus your reminders and the brief.',
  on: 'Follow-ups and check-ins are on.',
  cancelled: (text: string) => `Cancelled: ${text}`,
  noSuch: 'There is no follow-up with that number.',
  /** /followups when the app was built without a Friend. */
  notOn: 'Follow-ups are not switched on in this setup.',
  /** The store could not be read or written. */
  failed: 'I could not read the follow-ups just now. Please try again.',
} as const;

/** What the model reads in <context> on an own-words turn. */
export const FOLLOWUP_NOTE = {
  planned: 'Follow-ups you have planned (the app sends them; cancel one that is no longer needed with [[FOLLOWUP {"cancel":N}]]):',
  full: 'That is the most allowed: write no FOLLOWUP line.',
  off: 'Follow-ups and check-ins: switched off by the owner. Write no FOLLOWUP line.',
  loop: (text: string) =>
    `Open loop: earlier he asked "${text}" and you asked him for the time; he has not given one. If the chat shows he called it off or it is done, drop it. Otherwise, if this message does not answer it, you may bring it up once, in a few words, after your answer. Do not bring it up again later.`,
  /** After the one offer is used, while his request is still in the chat the model reads: the app's count, in words. */
  // His words are not repeated here: putting the topic in front of the model on every turn is what keeps it alive.
  loopUsed: () =>
    'Nudge used: you have brought up, once, the request he left without a time. That one chance is used. Do not bring it up again, as a tease either, unless he does. If he said it is done or off, it is closed.',
  loopForCheckin: (text: string) => `Open loop: earlier he asked "${text}" and you asked him for the time; he has not given one. If the chat shows he called it off or it is done, do not bring it up.`,
} as const;

/** Stands in the check-in's view of the chat for an answer written from outside text. */
export const CHECKIN_HIDDEN_LINE = '(An answer written from a web page, mail, photo or file. Its text is hidden here.)';
/** The last line of the chat the check-in call sees, in the owner's place. He wrote nothing. */
export const CHECKIN_ASK = '(No new message from the owner. Write the check-in line now.)';

/** The task of the check-in call. The last check-in line follows it in the note, so it is not repeated. */
export const CHECKIN_NOTE = `Your task now is a check-in, sent on your own: the owner has not written for a while. The chat above is shown so you know what was said and which language and script he uses. Do not answer or continue it.
Write ONE short line, under 140 characters, the way his sharp friend Jigri, who knows him, would text first (a light tease is fine when nothing in the chat says he is low or it is serious): in the language and script he uses in the chat (English if unsure), about something specific from the memory list, the open loop or the recent chat ("Bijli bill ka kya hua?"). Only when nothing specific is there, ask how his day is going, in a few fresh words. Never "just checking in", "hope you are well" or "how can I help". Silence is better than a pointless ping: if you have nothing real to ask, reply SKIP. One question at most. Plain text, no links, no directive lines. Do not mention reminders unless one is the open loop. Do not repeat or closely rephrase your last check-in line, which is given below. If nothing at all fits, reply with exactly SKIP.`;

const KV = {
  off: 'followups_off',
  checkinDay: 'checkin_last',
  checkinAt: 'checkin_last_at',
  checkinText: 'checkin_last_text',
  loop: 'open_loop',
  /** When a follow-up or a check-in last went out (ISO). */
  lastSent: 'friend_last_sent',
} as const;

const HISTORY_TURNS = 20;
/** The check-in goes out from 9:00 to 20:59 in the owner's zone. */
const CHECKIN_FROM_H = 9;
const CHECKIN_TO_H = 20;
/** How long the owner must have been quiet, and how long after a follow-up, before a check-in. */
const QUIET_FOR_MS = 6 * 3_600_000;
/** No check-in when a follow-up is about to go out anyway. */
const FOLLOWUP_SOON_MS = 3_600_000;
/** A follow-up does not talk over a chat that is going on. */
const LIVE_CHAT_MS = 2 * 60_000;
/** After anything sent on its own, the next follow-up waits this long. */
const GAP_MS = 30 * 60_000;
/** An answer this close after a line written from outside text saw that text, and may quote it. */
const TAINT_REACH = 6;
/** Sent and dropped follow-ups are deleted after a week. */
const KEEP_MS = 7 * 86_400_000;
const LOOP_MS = 48 * 3_600_000;
const LOOP_TEXT = 200;
const CHECKIN_MS = 90_000;
const CHECKIN_MAX = 200;
const MAX_REPLY = 4000;

/** The owner asks for a reminder (close to the rule in src/feel.ts, but a request only). */
const ASKS_REMINDER =
  /\b(remind me|remind us|set (a |an )?(reminder|alarm)|yaad (dila|kara|karva)(?!y[aei]\b)\w*|alarm laga\w*|reminder laga\w*|chete kara\w*)/i;
/** He is listing, cancelling or thanking, not asking for a new one. */
const NOT_A_REQUEST = /\b(what|which|show|list|delete|cancel|remove|thanks|thank you|shukriya|dikha\w*|hata\w*)\b/i;

function asksReminder(ownerText: string): boolean {
  const text = ownerText.replace(/\s+/g, ' ');
  return ASKS_REMINDER.test(text) && !NOT_A_REQUEST.test(text);
}

/** Characters that show nothing or turn the reading direction (every format character, the tag block, variation selectors): removed. */
const INVISIBLE = /[\p{Cf}\u{E0000}-\u{E007F}\u180B-\u180D\u180F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
/** Characters that show as a blank or sit unseen between two letters (fillers, the grapheme joiner): a space. */
const BLANK = /[\u3164\u115F\u1160\uFFA0\u2800\u034F]/g;
/** Control characters, U+0085 among them. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** One line as it may be sent or quoted: nothing invisible, no control characters, single spaces. */
function plain(raw: string): string {
  return raw.replace(INVISIBLE, '').replace(BLANK, ' ').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
}

/** Any link: a scheme, a bare www address, or a mail link. */
const LINK = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\bmailto:/i;
/** `label.tld`: Telegram makes a bare domain tappable, with or without a scheme. */
const DOTTED = /[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/** A decimal or a time (2.5, 7.30, 5.30pm) or single letters with dots (a.m, e.g): never a domain. */
const NUMBER = /^(\d+\.\d+(am|pm)?|\p{L}(\.\p{L})+)$/iu;
/** `@handle` and `/command` are tappable too. */
const HANDLE = /@[\p{L}\p{N}_]/u;
const COMMAND = /(^|\s)\/[a-z]/i;
/** How the app's own lines start. A line sent on the agent's own must never pass for one. */
const APP_LINE = /^[^\p{L}\p{N}]*(reminder(\s+set)?|saved|forgot|card\s+(shown|result)|stopped|cancelled)\b/iu;
/** Never asked about on the agent's own. */
const SENSITIVE = /\b(pins?|otps?|passwords?|passcodes?|cvv|upi|account\s+number|aadhaa?r|pan\s+card)\b/i;

/** True when a line may not go out on the agent's own: it holds a link or a handle, reads like an app line, or asks about a secret. */
function notPlain(text: string): boolean {
  if (LINK.test(text) || HANDLE.test(text) || COMMAND.test(text)) return true;
  if ((text.match(DOTTED) ?? []).some((token) => !NUMBER.test(token))) return true;
  return APP_LINE.test(text) || SENSITIVE.test(text);
}

/**
 * The text of a follow-up as it will be sent, or undefined when it may not be planned:
 * one line of 1 to 200 characters, no directive brackets, no link, bare domain or handle,
 * not the start of an app-written line, and nothing about a PIN, an OTP or the like.
 */
export function followupText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (/[\r\n\u2028\u2029]/.test(raw.trim())) return undefined;
  const text = plain(raw);
  if (!text || text.length > FOLLOWUP_LIMITS.maxText) return undefined;
  if (text.includes('[[') || notPlain(text)) return undefined;
  return text;
}

interface OpenLoop {
  text: string;
  at: string;
  offered: boolean;
  /** The highest reminder id when the loop was opened. A higher one later means a reminder got set: closed. */
  job?: number;
}

export interface FriendOptions {
  /** How long the check-in's model call may take. */
  modelMs?: number;
}

const errName = (e: unknown) => (e instanceof Error ? e.name : 'error');
/** Two check-in lines are the same when only case, spaces, punctuation or emoji differ. */
const bare = (s: string) => s.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
const quoted = (s: string) => escapeTags(plain(s)).replace(/["\u201c\u201d]/g, "'");
const loopKey = (l: OpenLoop) => `${l.at}|${l.text}`;

function object(json: string): Record<string, unknown> | undefined {
  try {
    const raw: unknown = JSON.parse(json);
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export class Friend {
  /**
   * Set by the app: true while a message of the owner's is being answered or waits its turn.
   * Nothing is sent on the agent's own while it is.
   */
  busy: (() => boolean) | undefined;
  /** The check-in being written or sent now, so two never run at once. */
  private checking: Promise<void> | undefined;
  /** Sprint 4 (S4-W2): the one nudge after pairing, while it is written and sent. */
  private nudging: Promise<void> | undefined;
  private inFlight: AbortController | undefined;
  /** Follow-ups that went out but whose store update failed, so they are not sent twice. */
  private delivered = new Set<number>();
  private lastFailureAt = -Infinity;
  private modelMs: number;
  /** When the owner last sent anything at all: text, a command, a file, a voice note or a tap. In memory only. */
  private lastHeard: Date | undefined;
  /** Goes up each time he is heard, so a check-in being written can tell that he turned up meanwhile. */
  private heardCount = 0;
  /** When a follow-up or check-in last went out, kept here too in case the store could not take it. */
  private lastSent: Date | undefined;
  /** The open loop note() put in front of the model this turn. Its one offer is used up only when that reply goes out. */
  private loopShown: string | undefined;
  /** The rows behind the numbers of the planned list note() showed this turn, for a cancel line. */
  private listed: number[] | undefined;

  constructor(
    private store: Store,
    private tz: string,
    private now: () => Date = () => new Date(),
    /** Writes the daily check-in. Without one there is no check-in; follow-ups still work. */
    private brain?: Brain,
    opts: FriendOptions = {},
  ) {
    this.modelMs = opts.modelMs ?? CHECKIN_MS;
  }

  /** False after /followups off. */
  enabled(): boolean {
    return this.store.getKv(KV.off) !== '1';
  }

  /** The app calls this for everything that arrives from the owner. */
  heard(at: Date): void {
    this.lastHeard = at;
    this.heardCount++;
  }

  /**
   * Own-words reply only. Cuts out every whole FOLLOWUP line and acts on at most two: the first
   * cancel line (`{"cancel":N}`, N from the list in note()) and the first line that plans one.
   * With `act` false (the chat holds outside text, or the message was forwarded) the lines are
   * only cut out. A line too broken to read is left for `clean()`, which the app runs on every
   * reply. Nothing is ever said to the owner about a follow-up, planned, cancelled or refused.
   * Never throws.
   */
  take(replyText: string, act = true): { text: string; saved: number } {
    const listed = this.listed;
    this.listed = undefined;
    try {
      const found = findDirectives(replyText, ['FOLLOWUP']);
      if (found.length === 0) return { text: replyText, saved: 0 };
      const text = cut(replyText, found).replace(/\n{3,}/g, '\n\n').trim();
      let saved = 0;
      if (!act) return { text, saved };
      try {
        const lines = found.map((d) => object(d.json));
        const isCancel = (o: Record<string, unknown> | undefined) => o !== undefined && 'cancel' in o;
        // The cancel goes first: its number is from the list the model was shown, and it makes room.
        const cancel = lines.find(isCancel);
        if (cancel) this.cancel(cancel.cancel, listed);
        const at = lines.findIndex((o) => !isCancel(o));
        if (at >= 0) saved = this.plan(lines[at]) ? 1 : 0;
      } catch (e) {
        this.store.audit('error', `follow-up not planned (${errName(e)})`);
      }
      return { text, saved };
    } catch {
      return { text: replyText, saved: 0 };
    }
  }

  private plan(o: Record<string, unknown> | undefined): boolean {
    if (!o || !this.enabled()) return false;
    const local = typeof o.at === 'string' ? parseLocal(o.at) : undefined;
    const text = followupText(o.text);
    if (!local || !text) return false;
    const now = this.now();
    const due = wallToUtc(local, this.tz);
    const ahead = due.getTime() - now.getTime();
    if (ahead < FOLLOWUP_LIMITS.minAheadMs || ahead > FOLLOWUP_LIMITS.maxAheadDays * 86_400_000) return false;
    const pending = this.store.pendingFollowups();
    if (pending.length >= FOLLOWUP_LIMITS.pending) return false;
    if (pending.some((p) => p.text.toLowerCase() === text.toLowerCase())) return false;
    this.store.addFollowup(due, text, now);
    this.store.audit('job', 'follow-up planned'); // never its text
    return true;
  }

  /** The model cancels a planned follow-up by its number in the list it was shown. A wrong number does nothing. */
  private cancel(n: unknown, listed: number[] | undefined): void {
    if (!this.enabled()) return;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return;
    const pending = this.store.pendingFollowups();
    const id = listed ? listed[n - 1] : pending[n - 1]?.id;
    // A row that went out or was cancelled since the list was shown is not there to cancel.
    if (id === undefined || !pending.some((f) => f.id === id)) return;
    this.store.deleteFollowup(id);
    this.store.audit('job', 'follow-up cancelled by the model');
  }

  /**
   * Lines for the model's <context> on an own-words turn: what is planned, so it is not planned
   * twice, and an open loop. '' when there is nothing. The loop's one offer is used up in
   * afterReply, when that reply really went out; after that the model is told it is used, for
   * as long as it can still see his request in the chat. Never throws.
   */
  note(): string {
    this.loopShown = undefined;
    this.listed = undefined;
    try {
      // Switched off: nothing is planned and no open loop is brought up.
      if (!this.enabled()) return FOLLOWUP_NOTE.off;
      const lines: string[] = [];
      const pending = this.store.pendingFollowups();
      this.listed = pending.map((f) => f.id);
      if (pending.length > 0) lines.push(`${FOLLOWUP_NOTE.planned}\n${this.numbered(pending, true)}`);
      if (pending.length >= FOLLOWUP_LIMITS.pending) lines.push(FOLLOWUP_NOTE.full);
      const loop = this.openLoop();
      if (loop && !loop.offered) {
        // Law 4: while the chat the model reads holds outside text, the loop waits.
        if (!this.outsideTextInChat()) {
          lines.push(FOLLOWUP_NOTE.loop(quoted(loop.text)));
          this.loopShown = loopKey(loop);
        }
      } else if (loop && this.inChat(loop) && !this.outsideTextInChat()) {
        // The offer is used, but the model still sees his request and its own question in the chat
        // and would chase it on its own. The app keeps the count; this line only tells the model it is used.
        lines.push(FOLLOWUP_NOTE.loopUsed());
      }
      return lines.join('\n');
    } catch {
      return '';
    }
  }

  /** His request that opened the loop is still among the messages the model reads. Once it has scrolled out, nothing needs saying. */
  private inChat(loop: OpenLoop): boolean {
    const same = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, LOOP_TEXT) === loop.text;
    return this.store.recentMessages(HISTORY_TURNS).some((t) => t.role === 'user' && !t.tainted && same(t.text));
  }

  /** The chat the model reads holds a line written from text the owner did not type. */
  private outsideTextInChat(): boolean {
    return this.store.recentMessages(HISTORY_TURNS).some((t) => t.tainted);
  }

  /**
   * Called after an own-words reply went out (never when the chat holds outside text or the
   * message was forwarded). A reminder that got set closes the loop. A reminder request answered
   * with a question (the model asked him for the time) opens one. A loop the model was shown
   * for this reply has now had its one offer.
   */
  afterReply(ownerText: string, replyText: string, remindersSet: number): void {
    const shown = this.loopShown;
    this.loopShown = undefined;
    try {
      if (remindersSet > 0) return this.store.deleteKv(KV.loop);
      if (!this.enabled()) return;
      if (asksReminder(ownerText) && clean(replyText).includes('?')) {
        const text = ownerText.replace(/\s+/g, ' ').trim().slice(0, LOOP_TEXT);
        const loop: OpenLoop = { text, at: this.now().toISOString(), offered: false, job: this.store.lastJobId() };
        return this.store.setKv(KV.loop, JSON.stringify(loop));
      }
      if (shown === undefined) return;
      const loop = this.openLoop();
      if (loop && !loop.offered && loopKey(loop) === shown) this.store.setKv(KV.loop, JSON.stringify({ ...loop, offered: true }));
    } catch {
      // an open loop is a nicety; the turn it follows is already answered
    }
  }

  /**
   * The open loop, when there is one younger than 48 hours and no reminder was set since it was
   * opened, by whatever path (a reply, an approved card). An older, closed or unreadable one is deleted.
   */
  private openLoop(): OpenLoop | undefined {
    const raw = this.store.getKv(KV.loop);
    if (raw === undefined) return undefined;
    let loop: OpenLoop | undefined;
    try {
      const o = JSON.parse(raw) as Partial<OpenLoop> | null;
      if (o && typeof o.text === 'string' && typeof o.at === 'string') {
        loop = { text: o.text, at: o.at, offered: o.offered === true, ...(typeof o.job === 'number' ? { job: o.job } : {}) };
      }
    } catch {
      // deleted below
    }
    const age = loop ? this.now().getTime() - new Date(loop.at).getTime() : NaN;
    const closed = loop?.job !== undefined && this.store.lastJobId() > loop.job;
    if (!loop || !(age < LOOP_MS) || closed) {
      this.store.deleteKv(KV.loop);
      return undefined;
    }
    return loop;
  }

  private numbered(rows: Followup[], forModel = false): string {
    return rows.map((f, i) => `${i + 1}. ${formatWhen(f.dueAt, this.tz)}: ${forModel ? escapeTags(f.text) : f.text}`).join('\n');
  }

  private listText(pending: Followup[]): string {
    if (!this.enabled()) return FOLLOWUP_TEXT.isOff;
    if (pending.length === 0) return FOLLOWUP_TEXT.none;
    return `${this.numbered(pending)}\n${FOLLOWUP_TEXT.listTail}`;
  }

  /** /followups, /followups off, /followups on, /followups cancel N. Never throws. */
  command(args: string[]): string {
    try {
      return this.run(args);
    } catch (e) {
      try {
        this.store.audit('error', `follow-ups command: ${errName(e)}`);
      } catch {
        // the store is what failed
      }
      return FOLLOWUP_TEXT.failed;
    }
  }

  private run(args: string[]): string {
    const verb = args[0];
    if (verb === 'off') {
      this.store.setKv(KV.off, '1');
      // Everything planned goes, and so does what was sent, dropped or left open: off leaves no text of his behind.
      this.store.clearFollowups();
      this.store.deleteKv(KV.loop);
      this.loopShown = undefined;
      this.listed = undefined;
      this.stop(); // a check-in being written now is not sent
      this.store.audit('job', 'follow-ups and check-ins switched off');
      return FOLLOWUP_TEXT.off;
    }
    if (verb === 'on') {
      this.store.deleteKv(KV.off);
      this.store.audit('job', 'follow-ups and check-ins switched on');
      return FOLLOWUP_TEXT.on;
    }
    const pending = this.store.pendingFollowups();
    if (verb !== 'cancel') return this.listText(pending);
    const n = Number(args[1]);
    const row = Number.isInteger(n) ? pending[n - 1] : undefined;
    if (!row) return `${FOLLOWUP_TEXT.noSuch}\n${this.listText(pending)}`;
    this.store.deleteFollowup(row.id);
    return FOLLOWUP_TEXT.cancelled(row.text);
  }

  /**
   * Scheduler tick: sends at most one follow-up that is due, then may start the daily check-in.
   * `send` is the scheduler's own, which also puts the line in the chat history, so the owner's
   * answer has its question in front of the model. Never throws.
   */
  async tick(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    try {
      this.store.pruneFollowups(new Date(now.getTime() - KEEP_MS));
      await this.deliver(now, send);
      this.maybeNudge(now, send);
      this.maybeCheckin(now, send);
    } catch (e) {
      this.store.audit('error', `follow-ups: ${errName(e)}`);
    }
  }

  private async deliver(now: Date, send: (text: string) => Promise<void>): Promise<void> {
    const t = now.getTime();
    const due = this.store.pendingFollowups().filter((f) => f.dueAt.getTime() <= t);
    if (due.length === 0) return;
    const on = this.enabled();
    const night = inQuietHours(now, this.tz);
    const capped = this.store.followupsSentSince(this.dayStart(now)) >= FOLLOWUP_LIMITS.sentPerDay;
    // One follow-up a tick at most, none over a chat that is going on, and none within half an hour of the last line sent on its own.
    let open = on && !night && !this.live(now) && !this.sentWithin(now, GAP_MS);
    for (const f of due) {
      if (this.delivered.has(f.id)) {
        // It went out on an earlier tick; only the store update is left.
        this.store.setFollowupStatus(f.id, 'sent', now);
        this.delivered.delete(f.id);
        continue;
      }
      if (t - f.dueAt.getTime() > FOLLOWUP_LIMITS.lateDropMs) {
        this.store.setFollowupStatus(f.id, 'dropped', now);
        this.store.audit('job', 'follow-up dropped: more than 12 hours late');
        continue;
      }
      // Switched off or night: it stays. In the morning it is a new day with a new count.
      if (!on || night) continue;
      if (capped) {
        // Dropped at once: left waiting it would hold one of the three places and keep the check-in away, and go out stale.
        this.store.setFollowupStatus(f.id, 'dropped', now);
        this.store.audit('job', 'follow-up dropped: daily limit');
        continue;
      }
      if (!open) continue;
      open = false;
      try {
        await send(f.text); // exactly as planned, no prefix
      } catch (e) {
        this.noteFailure(e, now); // it stays pending and is tried again next tick
        continue;
      }
      this.delivered.add(f.id);
      this.sentNow(now);
      this.store.setFollowupStatus(f.id, 'sent', now);
      this.delivered.delete(f.id);
    }
  }

  /** At most one log line every ten minutes, so a long outage cannot flood the log. */
  private noteFailure(e: unknown, now: Date): void {
    const t = now.getTime();
    if (t - this.lastFailureAt < 600_000) return;
    this.lastFailureAt = t;
    this.store.audit('error', `follow-up not sent (${errName(e)}), trying again each tick`);
  }

  /** Midnight of the owner's today. */
  private dayStart(now: Date): Date {
    const w = wall(now, this.tz);
    return wallToUtc({ y: w.y, mo: w.mo, d: w.d, h: 0, mi: 0 }, this.tz);
  }

  private isBusy(): boolean {
    try {
      return this.busy?.() === true;
    } catch {
      return false;
    }
  }

  /** He is here now: a message of his is being worked on or waits, or he sent something in the last two minutes. */
  private live(now: Date): boolean {
    if (this.isBusy()) return true;
    const near = (at: Date | undefined) => at !== undefined && Math.abs(now.getTime() - at.getTime()) < LIVE_CHAT_MS;
    return near(this.lastHeard) || near(this.store.lastOwnerMessageAt());
  }

  /** A follow-up or check-in just went out. Never throws: it did go out, whatever the store says. */
  private sentNow(at: Date): void {
    this.lastSent = at;
    try {
      this.store.setKv(KV.lastSent, at.toISOString());
    } catch {
      // kept in memory above
    }
  }

  /** A follow-up or check-in went out less than `ms` ago. */
  private sentWithin(now: Date, ms: number): boolean {
    const kept = new Date(this.store.getKv(KV.lastSent) ?? '').getTime();
    const last = Math.max(Number.isNaN(kept) ? -Infinity : kept, this.lastSent?.getTime() ?? -Infinity);
    return Math.abs(now.getTime() - last) < ms;
  }

  private checkinHour(at: Date): boolean {
    const h = wall(at, this.tz).h;
    return h >= CHECKIN_FROM_H && h <= CHECKIN_TO_H;
  }

  /** Starts the daily check-in when every condition holds. Not waited for: the model can take a minute. */
  private maybeCheckin(now: Date, send: (text: string) => Promise<void>): void {
    const brain = this.brain;
    if (!brain || this.checking || !this.enabled() || !this.checkinHour(now)) return;
    const today = dayKey(now, this.tz);
    if (this.store.getKv(KV.checkinDay) === today) return;
    const t = now.getTime();
    const last = this.store.lastOwnerMessageAt();
    if (!last) return;
    // Not while he is here. The day is not marked, so a later tick starts it.
    if (this.live(now)) return;
    // Six quiet hours counted inside the day (from 9:00), so it never lands at 9:00 sharp on top of the morning brief.
    const w = wall(now, this.tz);
    const dayOpens = wallToUtc({ y: w.y, mo: w.mo, d: w.d, h: CHECKIN_FROM_H, mi: 0 }, this.tz).getTime();
    if (t - Math.max(last.getTime(), dayOpens) < QUIET_FOR_MS) return;
    // And six hours after anything sent on its own: a follow-up, or the last check-in.
    if (this.store.followupsSentSince(new Date(t - QUIET_FOR_MS)) > 0 || this.sentWithin(now, QUIET_FOR_MS)) return;
    if (this.store.pendingFollowups().some((f) => f.dueAt.getTime() <= t + FOLLOWUP_SOON_MS)) return;
    // Never nag: after a check-in he did not answer, there is no next one until he writes.
    const prev = new Date(this.store.getKv(KV.checkinAt) ?? '').getTime();
    if (!Number.isNaN(prev) && last.getTime() <= prev) return;
    // Marked before the model is asked, so it is one model call a day whatever happens.
    this.store.setKv(KV.checkinDay, today);
    this.checking = this.checkin(brain, now, last, send).finally(() => (this.checking = undefined));
  }

  /**
   * The chat as the check-in call sees it. Only the owner's own words and the agent's own answers:
   * a line written from outside text is hidden, and so is every answer of the agent's in the six
   * messages after one, which was written with that text in view and may quote it.
   */
  private checkinHistory(): ChatTurn[] {
    let lastTainted = -Infinity;
    const shown = this.store.recentMessages(HISTORY_TURNS + TAINT_REACH).map((m, i): ChatTurn => {
      if (m.tainted) lastTainted = i;
      const hide = m.tainted === true || (m.role === 'assistant' && i - lastTainted <= TAINT_REACH);
      return hide ? { role: m.role, text: CHECKIN_HIDDEN_LINE } : m;
    });
    return [...shown.slice(-HISTORY_TURNS), { role: 'user', text: CHECKIN_ASK }];
  }

  private async checkin(brain: Brain, started: Date, lastWrote: Date, send: (text: string) => Promise<void>): Promise<void> {
    const ctl = new AbortController();
    this.inFlight = ctl;
    const heardBefore = this.heardCount;
    try {
      const loop = this.openLoop();
      const offer = loop && !loop.offered ? loop : undefined;
      const lastLine = this.store.getKv(KV.checkinText);
      const history = this.checkinHistory();
      const note = [
        clockNote(started, this.tz),
        memoryNote(this.store.facts()),
        `Reminders pending: ${this.store.pendingJobs().length}.`,
        ...(offer ? [FOLLOWUP_NOTE.loopForCheckin(quoted(offer.text))] : []),
        `${CHECKIN_NOTE}\nYour last check-in line was: ${lastLine ? `"${quoted(lastLine)}"` : 'none'}`,
      ].join('\n\n');
      const reply = await within(this.modelMs, ctl.signal, (signal) => brain.reply(history, { note, signal }));
      this.store.audit('model', `${reply.model} in=${reply.inputTokens} out=${reply.outputTokens}`);

      // Cleaned and delivered, never acted on: no directive in a check-in is applied.
      // Its lines are joined, so a greeting on a line of its own does not push the question out.
      const lines = clean(reply.text.slice(0, MAX_REPLY)).split('\n').map((l) => plain(l)).filter(Boolean);
      const line = lines.join(' ').slice(0, CHECKIN_MAX).trim();
      const why = this.heldBack(line, lastLine, started, lastWrote, heardBefore, ctl.signal);
      if (why) return this.store.audit('job', `check-in: not sent, ${why}`);
      await send(line);
      const at = this.later(started);
      this.sentNow(at);
      this.store.setKv(KV.checkinAt, at.toISOString());
      this.store.setKv(KV.checkinText, line);
      // The open loop went to the model once now; it is not offered again in a reply.
      if (offer && this.store.getKv(KV.loop) !== undefined) this.store.setKv(KV.loop, JSON.stringify({ ...offer, offered: true }));
      this.store.audit('job', 'check-in sent');
    } catch (e) {
      if (ctl.signal.aborted) this.store.audit('job', 'check-in: not sent, stopped');
      else this.store.audit('error', `check-in: ${errName(e)}`);
    } finally {
      if (this.inFlight === ctl) this.inFlight = undefined;
    }
  }

  /** Why a written check-in line is not sent, or undefined when it may go. Fixed words only, for the log. */
  private heldBack(
    line: string,
    lastLine: string | undefined,
    started: Date,
    lastWrote: Date,
    heardBefore: number,
    signal: AbortSignal,
  ): string | undefined {
    if (signal.aborted) return 'stopped';
    if (!bare(line)) return 'empty reply';
    if (bare(line) === 'skip' || /^SKIP\b/.test(line)) return 'the model had nothing to ask';
    if (line.includes('[') || notPlain(line)) return 'not a plain line';
    if (lastLine !== undefined && bare(lastLine) === bare(line)) return 'same line as last time';
    if (!this.enabled()) return 'switched off meanwhile';
    if (this.store.lastOwnerMessageAt()?.getTime() !== lastWrote.getTime()) return 'the owner wrote meanwhile';
    // A command, a tap or a voice note still being heard is not in the chat yet, but he is here.
    if (this.heardCount !== heardBefore) return 'the owner wrote meanwhile';
    if (this.isBusy()) return 'the owner is being answered';
    const at = this.later(started);
    if (inQuietHours(at, this.tz) || !this.checkinHour(at)) return 'too late in the day';
    return undefined;
  }

  /** The time now, never earlier than the tick that started the work (a test clock may stand still). */
  private later(started: Date): Date {
    return new Date(Math.max(this.now().getTime(), started.getTime()));
  }

  /**
   * S4-W2: the one nudge the day after pairing, when he has sent nothing since. Outside the follow-up
   * limits: it is its own kv row (src/welcome.ts), not a follow-up. Not waited for, as the check-in.
   */
  private maybeNudge(now: Date, send: (text: string) => Promise<void>): void {
    if (this.nudging) return;
    const row = readNudge(this.store);
    if (!row) return;
    const state = nudgeState(row, now, this.tz, this.store.lastOwnerMessageAt());
    if (state === 'wait') return;
    if (state !== 'go') {
      this.store.deleteKv(NUDGE_KEY);
      return this.store.audit('job', `welcome nudge: dropped, ${state.drop}`);
    }
    // Marked before the model is asked: found marked after a restart, it is dropped, never sent twice.
    this.store.setKv(NUDGE_KEY, JSON.stringify({ ...row, writing: true } satisfies NudgeRow));
    this.nudging = this.nudge(now, send).finally(() => (this.nudging = undefined));
  }

  private async nudge(started: Date, send: (text: string) => Promise<void>): Promise<void> {
    let line = '';
    const brain = this.brain;
    if (brain) {
      const ctl = new AbortController();
      try {
        const history = [...this.store.recentMessages(HISTORY_TURNS), { role: 'user' as const, text: NUDGE_ASK }];
        const note = [clockNote(started, this.tz), memoryNote(this.store.facts()), NUDGE_NOTE].join('\n\n');
        const reply = await within(this.modelMs, ctl.signal, (signal) => brain.reply(history, { note, signal }));
        this.store.audit('model', `${reply.model} in=${reply.inputTokens} out=${reply.outputTokens}`);
        // Cleaned and delivered, never acted on.
        line = nudgeText(reply.text);
        // As every line sent on its own: no link, handle, command, app-like line or secret. Otherwise the fixed line goes.
        if (line.includes('[') || notPlain(line)) line = '';
      } catch (e) {
        this.store.audit('error', `welcome nudge: not written (${errName(e)}), fixed line sent`);
      }
    }
    // He wrote while it was being written: his message took the row away.
    if (this.store.getKv(NUDGE_KEY) === undefined) return this.store.audit('job', 'welcome nudge: not sent, the owner wrote meanwhile');
    // Gone before it goes out, so it is sent at most once whatever happens next.
    this.store.deleteKv(NUDGE_KEY);
    try {
      await send(line || WELCOME_TEXT.nudge);
    } catch (e) {
      return this.store.audit('error', `welcome nudge: not sent (${errName(e)})`);
    }
    this.sentNow(this.later(started));
    this.store.audit('job', 'welcome nudge sent');
  }

  /** Resolves when no nudge is being written or sent. For tests and shutdown. */
  async nudgeDone(): Promise<void> {
    await this.nudging;
  }

  /** Resolves when no check-in is being written. For tests and shutdown. */
  async checkinDone(): Promise<void> {
    await this.checking;
  }

  /** /stop: an in-flight check-in model call is aborted and nothing is sent. */
  stop(): void {
    this.inFlight?.abort();
  }
}

/**
 * The clock for the check-in call: the first sentence of the app's own time note, word for word.
 * Built here because importing it from app.ts would make the two files import each other.
 */
function clockNote(now: Date, tz: string): string {
  const [date = '', hm = ''] = localIso(now, tz).split('T');
  const [day = '', h12 = ''] = formatWhen(now, tz).split(', ');
  return `Now: ${day.split(' ')[0] ?? ''} ${date} ${hm} (${h12}), time zone ${tz}.`;
}

/**
 * Runs fn with a signal that aborts after ms, or when `outer` does. It gives up at that
 * time even if fn ignores its signal, so a stuck model call cannot block later check-ins.
 */
export async function within<T>(ms: number, outer: AbortSignal, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<never>((_, reject) => {
    const fail = (why: string) => {
      ctl.abort();
      reject(new Error(why));
    };
    timer = setTimeout(() => fail('timed out'), ms);
    onAbort = () => fail('stopped');
    if (outer.aborted) onAbort();
    else outer.addEventListener('abort', onAbort);
  });
  const work = (async () => fn(ctl.signal))(); // a brain that throws at once is a failed call like any other
  work.catch(() => undefined); // a late failure after the timeout is not an unhandled rejection
  try {
    return await Promise.race([work, stop]);
  } finally {
    clearTimeout(timer);
    if (onAbort) outer.removeEventListener('abort', onAbort);
  }
}
