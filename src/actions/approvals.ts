import type { ChannelAdapter, Channel, InboundMessage } from '../types.js';
import type { Proposal, ProposalKind, Store } from '../store.js';
import type { ReminderRequest } from '../reminders.js';
import { formatTime, formatWhen } from '../time.js';
import { errText } from '../errors.js';
import { Executors } from './execute.js';
import { eventCard, eventShort, firstTimeAddresses, mailCard, writeShown, type EventPayload, type MailPayload, type WriteRequest } from './google-write.js';
import { WATCH_CARD, watchCard, watchShown, type WatchRequest } from '../watchers.js';
import { ERRAND_CARD, errandCard, errandShown, type ErrandRequest } from '../errand/texts.js';
import {
  APPROVAL_TTL_MS,
  CARD,
  ID_RE,
  canonical,
  hashOf,
  newProposalId,
  reminderCard,
  reminderSetLine,
  reminderShown,
  withLastLine,
  type ReminderPayload,
} from './proposal.js';

/**
 * Words that, typed alone, read as "go ahead". They never execute anything (S2 law 5):
 * while a card is open the app answers them itself and the model is not asked.
 * Only a message made of nothing but these words counts, so a real request
 * ("theek hai, jo mail mein likha hai woh kar do") still reaches the model.
 */
const APPROVAL_WORDS = new Set([
  'yes', 'y', 'yeah', 'yep', 'yup', 'ya', 'haan', 'haa', 'han', 'ha', 'hanji', 'haanji', 'ji', 'ok', 'okay', 'okk', 'k',
  'send', 'it', 'approve', 'approved', 'bhej', 'bhejo', 'bhejdo', 'do', 'de', 'dena', 'kar', 'karo', 'kardo', 'done',
  'go', 'ahead', 'confirm', 'confirmed', 'sure', 'please', 'pls', 'now', 'abhi', 'theek', 'thik', 'hai', 'set',
]);
const MAX_APPROVAL_WORDS = 4;

export function isTypedApproval(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.length > 0 && words.length <= MAX_APPROVAL_WORDS && words.every((w) => APPROVAL_WORDS.has(w));
}

/** What the model sees once a card is finished: one word, never a way to approve. */
type Result = 'sent' | 'added' | 'set' | 'started' | 'cancelled' | 'expired' | 'replaced' | 'stopped' | 'failed' | 'unknown';

const DONE_RESULT: Record<ProposalKind, Result> = { mail: 'sent', event: 'added', reminder: 'set', watch: 'set', errand: 'started' };

/** What he is told when it is not known whether an approved card was carried out. */
function unknownLine(kind: ProposalKind): string {
  return kind === 'mail' ? CARD.unknownMail : kind === 'event' ? CARD.unknownEvent : kind === 'watch' ? WATCH_CARD.unknown : kind === 'errand' ? ERRAND_CARD.unknown : CARD.unknownReminder;
}

/**
 * The approval engine (S2 laws 5 and 5a). The model writes a directive; this stores it as a
 * proposal, renders the card itself, and runs the stored payload only on a tap on Approve,
 * once, within the card's life, and only while its hash still matches.
 */
/** How long a card waits with its "set" for the disk. */
const KEPT_MS = 20_000;
/** How long an approved action waits for its tap to be on disk. */
const NOTED_MS = 60_000;
/** An approved action that waited longer than this for the disk is not done any more: he may have done it himself by now. */
const TOO_LATE_MS = 10 * 60_000;

export class Approvals {
  /** Approved, but his tap is not on disk yet: nothing has been done, so /stop still stops it. */
  private noting = new Set<string>();
  /** The waits for the disk; shorter only in tests. */
  waits = { noted: NOTED_MS, kept: KEPT_MS, tooLate: TOO_LATE_MS };
  /**
   * For each turn with a card still waiting: the place of the owner's message it answers, in the order
   * he sent them. In memory only. A card from before a restart has no place and counts as older than any.
   */
  private places = new Map<string, number>();
  /** S5-F1: told of each card that reached him and still waits for his tap. Set by the app; never throws back here. */
  onCard: ((p: Proposal) => void) | undefined;

  constructor(
    private store: Store,
    private channel: ChannelAdapter,
    private now: () => Date,
    private tz: string,
    private executors: Executors,
  ) {}

  /**
   * After a restart: a card for exactly this reached the chat at or after `since`, so it is not made again. A copy that was
   * stored but never reached the chat is withdrawn first: only cards he can see wait.
   */
  seen(kind: ProposalKind, payload: unknown, since: Date): boolean {
    const json = canonical(payload);
    for (const p of this.store.proposalsWith('pending')) {
      if (p.kind === kind && p.payload === json && p.created.getTime() >= since.getTime() && !p.messageId && this.store.moveProposal(p.id, 'pending', 'expired')) {
        this.store.audit('approval', `expired ${p.kind} ${p.id} at restart: it never reached the chat`);
      }
    }
    return this.shown(kind, payload, since);
  }

  /** A card for exactly this reached the chat at or after `since`. */
  shown(kind: ProposalKind, payload: unknown, since: Date): boolean {
    const json = canonical(payload);
    return (['pending', 'executing', 'sent', 'cancelled', 'expired', 'replaced', 'failed', 'unknown'] as const).some((st) =>
      this.store.proposalsWith(st).some((p) => p.kind === kind && p.payload === json && p.created.getTime() >= since.getTime() && p.messageId !== undefined),
    );
  }

  /**
   * After a restart, for a kind of card that is never shown late (an errand): one stored at or after `since` that never
   * reached the chat is withdrawn, so it can never be approved. True when one of that kind did reach him since then.
   */
  withdrawUnseen(kind: ProposalKind, since: Date): boolean {
    let shown = false;
    for (const st of ['pending', 'executing', 'sent', 'cancelled', 'expired', 'replaced', 'failed', 'unknown'] as const) {
      for (const p of this.store.proposalsWith(st)) {
        if (p.kind !== kind || p.created.getTime() < since.getTime()) continue;
        if (p.messageId) shown = true;
        else if (st === 'pending' && this.store.moveProposal(p.id, 'pending', 'expired')) this.store.audit('approval', `expired ${p.kind} ${p.id} at restart: it never reached the chat`);
      }
    }
    return shown;
  }

  /** Cards waiting for a tap whose time has not run out. */
  open(): Proposal[] {
    const t = this.now().getTime();
    return this.store.proposalsWith('pending').filter((p) => p.expires.getTime() > t);
  }

  /**
   * One card per reminder, from a tainted turn (S2 law 4). Proposals from the same reply
   * share a turn key and do not replace each other; every older pending card is replaced.
   * Given no place, the reply counts as the newest.
   */
  async proposeReminders(channel: Channel, to: string, requests: ReminderRequest[], tainted: boolean): Promise<void> {
    return this.proposeTurn(channel, to, requests, undefined, tainted);
  }

  /**
   * Every card from one reply: at most one mail or event card (S2-M), then reminder cards.
   * A mail or event card is made in any turn, tainted or not (S2 law 5).
   *
   * These cards replace the waiting cards of every reply to an older message of his. With runs side
   * by side a reply can come late: the long job he asked for first ends after the line he sent while
   * it ran. Such a late reply replaces nothing of the newer one. Its cards are shown and wait for his
   * tap beside the newer ones: each card is its own stored proposal with its own buttons, and only a
   * tap on a card ever runs that card (law 5), so two turns' cards can wait together as the several
   * cards of one turn already do.
   */
  async proposeTurn(
    channel: Channel,
    to: string,
    requests: ReminderRequest[],
    write: WriteRequest | undefined,
    tainted: boolean,
    /** False once /stop has come: then no further card is made. */
    live: () => boolean = () => true,
    /** The place of the message this reply answers, among his messages in the order he sent them. Without one the reply counts as the newest. */
    place?: number,
    /** Sprint 5 (S5-W3): watchers asked for while text he did not write was in view. One card each, after the others. */
    watches: WatchRequest[] = [],
    /** Sprint 6 (S6-E2): an errand asked for while text he did not write was in view, with no clear yes from his own words. */
    errands: ErrandRequest[] = [],
    /** After a restart: these cards are shown beside whatever waits. The order of his messages is not known any more, so nothing he can see is replaced. */
    beside = false,
  ): Promise<void> {
    if (requests.length === 0 && !write && watches.length === 0 && errands.length === 0) return;
    const turn = newProposalId();
    const replaced = beside ? [] : this.replaceOlder(turn, place);
    // Its place is known all the same, so a reply to an older message of his does not take these cards away.
    if (beside && place !== undefined) this.places.set(turn, place);
    if (beside && !live()) write = undefined;
    if (write?.kind === 'mail') {
      const first = firstTimeAddresses(this.store, write.payload.to);
      await this.propose(channel, to, 'mail', write.payload, turn, tainted, (expires) => mailCard(write.payload, expires, this.tz, tainted, first), writeShown(write));
    } else if (write?.kind === 'event') {
      await this.propose(channel, to, 'event', write.payload, turn, tainted, (expires) => eventCard(write.payload, expires, this.tz, tainted), writeShown(write));
    }
    for (const r of requests) {
      if (!live()) break;
      const payload: ReminderPayload = { at: r.at.toISOString(), repeat: r.repeat, text: r.text, urgent: r.urgent };
      await this.propose(channel, to, 'reminder', payload, turn, tainted, (expires) => reminderCard(payload, expires, this.tz, tainted), reminderShown(payload, this.tz));
    }
    for (const w of watches) {
      if (!live()) break;
      await this.propose(channel, to, 'watch', w, turn, tainted, (expires) => watchCard(w, expires, this.tz, tainted), watchShown(w));
    }
    for (const e of errands) {
      if (!live()) break;
      await this.propose(channel, to, 'errand', e, turn, tainted, (expires) => errandCard(e, expires, this.tz, tainted), errandShown(e));
    }
    for (const r of replaced) await this.finish(r.p, r.result, r.line);
  }

  private async propose(
    channel: Channel,
    to: string,
    kind: ProposalKind,
    payload: unknown,
    turn: string,
    tainted: boolean,
    render: (expires: Date) => string,
    shown: string,
  ): Promise<void> {
    const created = this.now();
    const expires = new Date(created.getTime() + APPROVAL_TTL_MS);
    const json = canonical(payload);
    const id = newProposalId();
    const card = render(expires);
    this.store.addProposal({ id, kind, payload: json, hash: hashOf(json), tainted, created, expires, status: 'pending', channel, chat: to, turn, card });
    let messageId: string | undefined;
    try {
      messageId = await this.channel.send({
        channel,
        to,
        text: card,
        buttons: [
          { label: CARD.approve, data: `ap:${id}` },
          { label: CARD.cancel, data: `cx:${id}` },
        ],
      });
    } catch (e) {
      // A card the owner never saw must not be approvable.
      this.store.moveProposal(id, 'pending', 'cancelled');
      this.store.audit('error', `card not sent: ${errText(e)}`);
      return;
    }
    if (messageId) this.store.setProposalMessage(id, messageId);
    // /stop or a newer card may have ended this one while it was on its way. Then its buttons go.
    const nowP = this.store.getProposal(id);
    if (nowP && nowP.status !== 'pending') {
      await this.editCard(nowP, nowP.status === 'replaced' ? CARD.replaced : CARD.stopped).catch(() => undefined);
      return;
    }
    this.store.audit('approval', `card ${kind} ${id}${tainted ? ' tainted' : ''}`);
    this.store.audit('send', `${channel} card ${id}`);
    this.store.addMessage(channel, { role: 'assistant', text: shown, ...(tainted ? { tainted: true } : {}) }, this.now());
    if (nowP) {
      try {
        this.onCard?.(nowP);
      } catch {
        // a nicety: the card is out and works whatever this did
      }
    }
  }

  /**
   * Marks every pending card from a reply to an older message replaced, or expired if its time is up.
   * A card whose reply answers a newer message than this one stays as it is. Returns those to finish.
   */
  private replaceOlder(turn: string, place?: number): { p: Proposal; result: Result; line: string }[] {
    const out: { p: Proposal; result: Result; line: string }[] = [];
    const t = this.now().getTime();
    const waiting = new Set<string>([turn]);
    for (const p of this.store.proposalsWith('pending')) {
      if (p.turn === turn) continue;
      const late = p.expires.getTime() <= t;
      const theirs = this.places.get(p.turn);
      // Both places known, and theirs is the later message: this reply came late, and the newer card stays.
      if (!late && place !== undefined && theirs !== undefined && theirs > place) {
        waiting.add(p.turn);
        continue;
      }
      if (this.store.moveProposal(p.id, 'pending', late ? 'expired' : 'replaced')) {
        out.push(late ? { p, result: 'expired', line: CARD.expired } : { p, result: 'replaced', line: CARD.replaced });
      }
    }
    // Only turns with a card still waiting are kept track of.
    for (const k of [...this.places.keys()]) if (!waiting.has(k)) this.places.delete(k);
    // A reply given no place is the newest there is: nothing waiting is newer, and every later reply replaces it.
    if (place !== undefined) this.places.set(turn, place);
    return out;
  }

  /**
   * A tap on Approve or Cancel. `isOwner` comes from the gate. A stranger's tap is dropped
   * with no answer at all (law 1); a bad tap from the owner gets an empty answer so the
   * button stops spinning. Everything up to the guarded status move runs without a pause,
   * so two taps in the same moment cannot both pass it.
   */
  async tap(m: InboundMessage, isOwner: boolean): Promise<void> {
    const tap = m.tap;
    if (!tap) return;
    if (!isOwner) {
      this.store.audit('drop', `${m.channel} button press from a non-owner`);
      return;
    }
    const ack = (text?: string) => this.ack(tap.ackId, text);
    const drop = (why: string) => {
      this.store.audit('drop', `${m.channel} button press ${why}`);
      return ack();
    };
    if (m.chatId !== m.senderId) return drop('from a chat that is not his private chat');
    if (!ID_RE.test(tap.proposalId)) return drop('with a malformed id');
    const p = this.store.getProposal(tap.proposalId);
    if (!p || p.channel !== m.channel || p.chat !== m.senderId) return drop('for an unknown card');

    if (p.status !== 'pending') return ack(p.status === 'expired' ? CARD.toastExpired : CARD.toastDone);
    if (this.now().getTime() >= p.expires.getTime()) {
      if (!this.store.moveProposal(p.id, 'pending', 'expired')) return ack(CARD.toastDone);
      await ack(CARD.toastExpired);
      return this.finish(p, 'expired', CARD.expired);
    }
    if (tap.choice === 'cancel') {
      if (!this.store.moveProposal(p.id, 'pending', 'cancelled')) return ack(CARD.toastDone);
      await ack();
      return this.finish(p, 'cancelled', CARD.cancelled);
    }
    if (!this.store.moveProposal(p.id, 'pending', 'executing')) return ack(CARD.toastDone);
    // From this very moment /stop still reaches it: also while Telegram answers the tap, and when both came in one go after a restart.
    this.noting.add(p.id);
    try {
      this.store.audit('approval', `approved ${p.kind} ${p.id}`);
      await ack();
      return await this.execute(p);
    } finally {
      this.noting.delete(p.id);
    }
  }

  /** Runs the stored payload once. The model is not asked anything from here to the end. */
  private async execute(p: Proposal): Promise<void> {
    let payload: unknown;
    try {
      payload = JSON.parse(p.payload);
    } catch {
      payload = undefined;
    }
    // Binding (law 5a): the payload must be the very one hashed when the card was made.
    if (payload === undefined || hashOf(p.payload) !== p.hash || canonical(payload) !== p.payload) {
      this.store.moveProposal(p.id, 'executing', 'failed');
      return this.finish(p, 'failed', CARD.changed);
    }
    const executor = this.executors.get(p.kind);
    if (!executor) {
      this.store.moveProposal(p.id, 'executing', 'failed');
      return this.finish(p, 'failed', CARD.failed);
    }
    // His tap is on disk before anything is done with it, so a stop in between can never have the card ask, and act, a second time.
    const tapped = Date.now();
    if (this.store.getProposal(p.id)?.status !== 'executing') return; // his /stop came while the tap was answered
    if (!(await this.store.saved(this.waits.noted))) {
      // Never "not sent" here: that would be in memory only too, and after a restart the tap comes again and is acted on.
      this.store.audit('error', `${p.kind} ${p.id}: his tap is not on disk yet, so it waits`);
      await this.editCard(p, CARD.notSavedYet);
      await this.store.saved();
    }
    if (this.store.getProposal(p.id)?.status !== 'executing') return; // his /stop came meanwhile, and the card says so
    if (Date.now() - tapped > this.waits.tooLate) {
      this.store.moveProposal(p.id, 'executing', 'failed');
      await this.store.saved(); // the disk is back
      return this.finish(p, 'failed', CARD.savedTooLate);
    }
    this.noting.delete(p.id); // from here on it is being done
    let res;
    try {
      res = await executor.run(p, payload, this.now());
    } catch (e) {
      this.store.audit('error', `${p.kind} ${p.id}: ${errText(e)}`);
      // Something broke around the send, on this side: for a mail or an event it may already have gone.
      res = { ok: false as const, why: p.kind === 'mail' || p.kind === 'event' ? ('unknown' as const) : ('google' as const) };
    }
    if (!res.ok && res.why === 'unknown') {
      this.store.moveProposal(p.id, 'executing', 'unknown');
      return this.finish(p, 'unknown', unknownLine(p.kind));
    }
    if (!res.ok) {
      this.store.moveProposal(p.id, 'executing', 'failed');
      if (p.kind === 'watch') return this.finish(p, 'failed', res.why === 'not-connected' ? WATCH_CARD.notConnected : WATCH_CARD.failed);
      if (p.kind === 'errand') return this.finish(p, 'failed', res.why === 'cap' ? ERRAND_CARD.busy : ERRAND_CARD.failed);
      const line =
        res.why === 'not-connected' ? CARD.notConnected : CARD.failed;
      return this.finish(p, 'failed', line);
    }
    this.store.moveProposal(p.id, 'executing', 'sent');
    // "Set" is said once it is on disk.
    const kept = (p.kind !== 'reminder' && p.kind !== 'watch') || (await this.store.savedSoon(this.waits.kept)) ? '' : ` ${CARD.notKeptYet}`;
    this.store.audit('send', `${p.kind} ${p.id} done`);
    const time = formatTime(res.at, this.tz);
    if (p.kind === 'reminder') {
      // The question and the warning go: an approved reminder card reads as one plain line.
      return this.finish(p, 'set', CARD.reminderDone, reminderSetLine(payload as ReminderPayload, this.tz) + kept);
    }
    // A watcher's card becomes the app's own "Watching: ..." line (S5-W2), as an approved reminder card becomes "Reminder set: ...".
    if (p.kind === 'watch') return this.finish(p, 'set', WATCH_CARD.done + kept, res.line === undefined ? undefined : res.line + kept);
    // S6-E3: an errand's card becomes the app's own "On it: ..." line.
    if (p.kind === 'errand') return this.finish(p, 'started', ERRAND_CARD.done, res.line);
    // S5-R1: the receipt says what is known and no more: a mail names its addresses and that its arrival is not known.
    let done: string;
    try {
      done = p.kind === 'mail' ? CARD.mailDone(time, (payload as MailPayload).to) : CARD.eventDone(time, eventShort(payload as EventPayload), res.link);
    } catch {
      done = p.kind === 'mail' ? CARD.mailDone(time) : CARD.eventDone(time);
    }
    await this.finish(p, DONE_RESULT[p.kind], done);
  }

  /** /stop: every pending card is cancelled and says so. */
  async stopAll(): Promise<number> {
    const stopped: Proposal[] = [];
    for (const p of this.store.proposalsWith('pending')) {
      if (this.store.moveProposal(p.id, 'pending', 'cancelled')) stopped.push(p);
    }
    for (const p of this.store.proposalsWith('executing')) {
      if (this.noting.has(p.id) && this.store.moveProposal(p.id, 'executing', 'cancelled')) stopped.push(p);
    }
    for (const p of stopped) await this.finish(p, 'stopped', CARD.stopped);
    return stopped.length;
  }

  /**
   * At start: a proposal left `executing` by a crash may or may not have gone out.
   * It is never retried; it is marked `unknown` and the owner is told to check. A card from
   * another channel (WhatsApp) is told on the main channel (Telegram), where he is sure to see it.
   * Open WhatsApp cards expire: their typed codes lived only in memory and are gone. He hears
   * that once, on the main channel, in one line.
   */
  async recover(): Promise<void> {
    const main = this.channel.channel;
    const tell = async (p: Proposal, text: string): Promise<void> => {
      const to = p.channel === main ? p.chat : this.store.getOwner(main);
      if (!to) return;
      try {
        await this.channel.send({ channel: main, to, text });
        this.store.audit('send', `${main} ${text.length} chars`);
      } catch (e) {
        this.store.audit('error', `recover: ${errText(e)}`);
      }
    };
    for (const p of this.store.proposalsWith('executing')) {
      if (!this.store.moveProposal(p.id, 'executing', 'unknown')) continue;
      this.store.audit('approval', `unknown ${p.kind} ${p.id}`);
      this.result(p, 'unknown');
      await tell(p, unknownLine(p.kind));
    }
    let gone: Proposal | undefined;
    for (const p of this.store.proposalsWith('pending')) {
      if (p.channel === main || !this.store.moveProposal(p.id, 'pending', 'expired')) continue;
      this.store.audit('approval', `expired ${p.kind} ${p.id} at restart`);
      this.result(p, 'expired');
      gone ??= p;
    }
    if (gone) await tell(gone, CARD.waExpiredOnRestart);
  }

  /** /pending */
  pendingText(): string {
    const open = this.open();
    if (open.length === 0) return 'No cards are waiting for your tap.';
    return open.map((p, i) => `${i + 1}. ${this.summary(p)}. Expires at ${formatTime(p.expires, this.tz)}.`).join('\n');
  }

  private summary(p: Proposal): string {
    try {
      const o = JSON.parse(p.payload) as Record<string, unknown>;
      if (p.kind === 'reminder') return `Reminder ${formatWhen(new Date(String(o.at)), this.tz)}: ${String(o.text)}`;
      if (p.kind === 'mail') return `Email to ${(o.to as string[]).join(', ')}, subject ${String(o.subject)}`;
      if (p.kind === 'watch') return `Watcher: ${String(o.tellIf)}`;
      if (p.kind === 'errand') return `Errand: ${String(o.task).slice(0, 120)}`;
      return `Event ${String(o.title)}`;
    } catch {
      return `A ${p.kind} card`;
    }
  }

  private async finish(p: Proposal, result: Result, line: string, whole?: string): Promise<void> {
    this.store.audit('approval', `${result} ${p.kind} ${p.id}`);
    this.result(p, result);
    await this.editCard(p, line, whole);
  }

  /**
   * The chat keeps the outcome as an app line, so the model can say what happened, never how to approve.
   * S5-R1: a sent mail's line says, as his receipt does, that whether it arrived is not known.
   */
  private result(p: Proposal, result: Result): void {
    const known =
      p.kind === 'mail' && result === 'sent'
        ? ' (Gmail took it; whether it arrived is not known)'
        : result === 'unknown' && p.kind === 'mail'
          ? ' (it may have been sent: he was told to check his Sent folder first; prepare it again only if he asks)'
          : result === 'unknown' && p.kind === 'event'
            ? ' (it may have been added: he was told to check his calendar first; prepare it again only if he asks)'
            : '';
    this.store.addMessage(p.channel, { role: 'assistant', text: `Card result: ${result}${known}` }, this.now());
  }

  /** `whole`, when given, replaces the entire card instead of only its last line. */
  private async editCard(p: Proposal, line: string, whole?: string): Promise<void> {
    if (!p.messageId || !this.channel.edit) return;
    try {
      await this.channel.edit(p.chat, p.messageId, whole ?? withLastLine(p.card, line));
    } catch (e) {
      this.store.audit('error', `card edit: ${errText(e)}`);
    }
  }

  private async ack(ackId: string | undefined, text?: string): Promise<void> {
    if (!ackId || !this.channel.ack) return;
    try {
      await this.channel.ack(ackId, text);
    } catch (e) {
      this.store.audit('error', `ack: ${errText(e)}`);
    }
  }
}
