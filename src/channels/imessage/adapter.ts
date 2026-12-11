import { randomInt, timingSafeEqual } from 'node:crypto';
import type { AuditKind, ChannelAdapter, InboundMessage, OutboundMessage } from '../../types.js';
import type { Store } from '../../store.js';
import { errText } from '../../errors.js';
import type { IMessageBackend, IMessageRaw } from './backend.js';

/** S3-I2: after a failed start or a drop, tried again every 5 minutes. */
export const IM_RETRY_MS = 5 * 60_000;
/** S3-I3: the pairing code works for 10 minutes, and three wrong codes end the try. */
export const IM_PAIR_MINUTES = 10;
export const IM_MAX_WRONG = 3;
/** A card's code answers for this long after it was shown; then it is forgotten (as on WhatsApp). */
const CODE_LIFE_MS = 2 * 60 * 60_000;

export const IM_TEXT = {
  /** S3-I2, exact. */
  notConnected: 'iMessage is not connected. I will keep trying every 5 minutes.',
  /** S3-I3, exact. */
  paired: (masked: string) => `iMessage is paired with ${masked}.`,
  // Spec gaps: the spec gives no words for these; they follow the WhatsApp ones.
  pairCode: (code: string) =>
    `From your iPhone, send this code by iMessage to my iMessage address: ${code}\nIt works for ${IM_PAIR_MINUTES} minutes. The first chat that sends it becomes yours.`,
  alreadyPaired: 'iMessage is already paired. To pair another handle, the owner must unpair it first.',
  wrongCode: (n: number) => `A wrong pairing code came in on iMessage (${n} of ${IM_MAX_WRONG}).`,
  pairEnded: `${IM_MAX_WRONG} wrong pairing codes came in on iMessage, so that try has ended. Send /pair imessage to start again.`,
  off: 'iMessage is off on this computer. It needs a route (a Mac with imsg, or a hosted relay) that is not set up yet.',
  usage: 'Send /pair imessage.',
  hereIMessage: 'Reminders and the morning brief will come here, on iMessage.',
} as const;

/** "ok 1234" or "no 1234": the typed button on a card (S3-I7, as S2-W6). */
const CODE_REPLY = /^\s*(ok|no)\s+(\d{4})\s*$/i;

/** An E.164 phone number or an email address, lower-cased; spaces, dashes and brackets out of a number. */
export function normalHandle(raw: string): string {
  const t = raw.trim().toLowerCase();
  if (/^\+?[\d\s\-().]+$/.test(t)) return t.replace(/[^\d+]/g, '');
  return t;
}

/** All but the last 4 characters hidden (S3-I3). */
export function maskHandle(h: string): string {
  const c = [...h];
  return c.map((ch, i) => (i < c.length - 4 ? '*' : ch)).join('');
}

export interface IMessageOptions {
  backend: IMessageBackend;
  store: Store;
  /** Sends a line to the owner on Telegram. */
  notify: (text: string) => Promise<void>;
  /** For the console: never a handle or message text. */
  log?: (line: string) => void;
  now?: () => Date;
  /** Runs fn after ms; returns a cancel. Tests pass a fake clock. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

const realSchedule = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
};

/**
 * iMessage through a backend (Sprint 3, I1 to I8). Owner only: it reads only direct chats
 * from the paired handle, sends only to that handle (law 11), never sends a read receipt,
 * opens no port, and turns "ok {code}" from the owner into a tap on the card. Pairing is
 * started from Telegram with /pair imessage, never from iMessage itself.
 */
export class IMessageAdapter implements ChannelAdapter {
  readonly channel = 'imessage' as const;
  private handler: ((m: InboundMessage) => Promise<void>) | undefined;
  private isOpen = false;
  private stopped = false;
  private told = false;
  private cancelRetry: (() => void) | undefined;
  private pairing: { code: string; until: number; wrong: number } | undefined;
  private codes = new Map<string, { id: string; until: number }>();
  private taps = 0;
  private readonly now: () => Date;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private readonly log: (line: string) => void;

  constructor(private o: IMessageOptions) {
    this.now = o.now ?? (() => new Date());
    this.schedule = o.schedule ?? realSchedule;
    this.log = o.log ?? (() => {});
  }

  connected(): boolean {
    return this.isOpen;
  }

  /** Never throws: a backend that cannot start leaves Telegram running (S3-I2). */
  async start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    this.handler = onMessage;
    this.stopped = false;
    await this.open();
  }

  stop(): void {
    this.stopped = true;
    this.cancelRetry?.();
    this.cancelRetry = undefined;
    this.isOpen = false;
    try {
      this.o.backend.stop();
    } catch {
      // already stopped
    }
  }

  private async open(): Promise<void> {
    try {
      await this.o.backend.start(
        (raw) => void this.onRaw(raw).catch((e) => this.audit('error', `imessage message: ${errText(e)}`)),
        () => this.down(),
      );
      if (this.stopped) return;
      this.isOpen = true;
      this.told = false; // the next drop is told again
    } catch (e) {
      this.audit('error', `imessage start: ${errText(e)}`);
      this.down();
    }
  }

  /** Down: he hears once on Telegram, and it is tried again every 5 minutes. */
  private down(): void {
    this.isOpen = false;
    if (this.stopped) return;
    if (!this.told) {
      this.told = true;
      void this.o.notify(IM_TEXT.notConnected).catch(() => undefined);
    }
    this.log('imessage is not connected, trying again in 5 minutes');
    this.cancelRetry?.();
    this.cancelRetry = this.schedule(() => {
      this.cancelRetry = undefined;
      if (!this.stopped) void this.open();
    }, IM_RETRY_MS);
  }

  /** Law 11: the one handle this adapter may send to. Throws before anything reaches the backend. */
  private target(to: string): string {
    const owner = this.o.store.getOwner('imessage');
    if (!owner || normalHandle(to) !== owner) throw new Error('imessage: refused, only the paired owner gets messages');
    if (!this.isOpen) throw new Error('imessage: not connected');
    return owner;
  }

  async send(m: OutboundMessage): Promise<string | undefined> {
    const handle = this.target(m.to);
    let text = m.text;
    let code: string | undefined;
    const approve = m.buttons?.find((b) => b.data.startsWith('ap:'));
    if (approve) {
      // No buttons on iMessage: the card's code is the button (S3-I7). It lives only here, never in the store or the chat.
      code = this.newCode(approve.data.slice(3));
      const line = `until you reply ok ${code}.`;
      text = /until you tap Approve\./.test(text) ? text.replace(/until you tap Approve\./, line) : `${text}\nReply ok ${code} to approve.`;
    }
    try {
      return await this.o.backend.sendText(handle, text);
    } catch (e) {
      if (code) this.codes.delete(code);
      throw e;
    }
  }

  /** S3-I8: iMessage edits are not used; the card's outcome (its new last line) comes as a new message. */
  async edit(to: string, _messageId: string, text: string): Promise<void> {
    const handle = this.target(to);
    const last = text.split('\n').at(-1)?.trim();
    if (last) await this.o.backend.sendText(handle, last);
  }

  async ack(_ackId: string, text?: string): Promise<void> {
    const owner = this.o.store.getOwner('imessage');
    if (!text || !owner) return;
    await this.o.backend.sendText(this.target(owner), text);
  }

  private newCode(proposalId: string): string {
    const t = this.now().getTime();
    for (const [c, v] of this.codes) if (v.until <= t) this.codes.delete(c);
    for (;;) {
      const code = String(randomInt(0, 10_000)).padStart(4, '0');
      if (this.codes.has(code)) continue;
      this.codes.set(code, { id: proposalId, until: t + CODE_LIFE_MS });
      return code;
    }
  }

  /** /pair imessage on Telegram: a fresh 6-digit code, 10 minutes. */
  beginPair(): string {
    if (this.o.store.getOwner('imessage')) return IM_TEXT.alreadyPaired;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.pairing = { code, until: this.now().getTime() + IM_PAIR_MINUTES * 60_000, wrong: 0 };
    this.audit('pair', 'imessage pairing code given');
    return IM_TEXT.pairCode(code);
  }

  /** What the app may see. Everything else stops here: no reply, no receipt, no model call, one drop row. */
  private async onRaw(raw: IMessageRaw): Promise<void> {
    if (raw.fromMe) return this.audit('drop', 'imessage message from the agent itself');
    if (raw.chatKind !== 'direct') return this.audit('drop', 'imessage message from a group');
    const handle = normalHandle(raw.handle);
    const owner = this.o.store.getOwner('imessage');
    if (!owner) return this.unpaired(handle, raw);
    if (handle !== owner) return this.audit('drop', 'imessage message from another handle');
    if (raw.text === undefined && !raw.media) return this.audit('drop', 'imessage message with nothing to read');
    if (!this.handler) return;
    const base = { channel: 'imessage' as const, senderId: owner, chatId: owner, at: raw.at };
    const typed = !raw.media ? CODE_REPLY.exec(raw.text ?? '') : null;
    const card = typed ? this.codes.get(typed[2]!) : undefined;
    if (typed && card && card.until > this.now().getTime()) {
      const choice = typed[1]!.toLowerCase() === 'ok' ? ('approve' as const) : ('cancel' as const);
      return this.handler({ ...base, text: '', tap: { proposalId: card.id, choice, ackId: `im-${++this.taps}` } });
    }
    const m: InboundMessage = { ...base, text: raw.text ?? '' };
    // I12 (ROUTE): photos and voice notes from iMessage wait for the route. Nothing is downloaded.
    if (raw.media) m.unsupported = true;
    return this.handler(m);
  }

  /** Before pairing only a 6-digit code from a direct chat inside the window counts. Nothing is ever sent to a stranger. */
  private async unpaired(handle: string, raw: IMessageRaw): Promise<void> {
    const p = this.pairing;
    const text = (raw.text ?? '').trim();
    if (p && this.now().getTime() > p.until) this.pairing = undefined;
    if (!this.pairing || raw.media || !/^\d{6}$/.test(text)) return this.audit('drop', 'imessage message before pairing');
    const live = this.pairing;
    if (!timingSafeEqual(Buffer.from(text), Buffer.from(live.code))) {
      live.wrong++;
      this.audit('pair', 'imessage wrong');
      if (live.wrong >= IM_MAX_WRONG) {
        this.pairing = undefined;
        await this.o.notify(IM_TEXT.pairEnded).catch(() => undefined);
      } else {
        await this.o.notify(IM_TEXT.wrongCode(live.wrong)).catch(() => undefined);
      }
      return;
    }
    this.pairing = undefined;
    this.o.store.setOwner('imessage', handle, this.now());
    this.audit('pair', 'imessage paired');
    const text2 = IM_TEXT.paired(maskHandle(handle));
    try {
      await this.o.backend.sendText(this.target(handle), text2);
      this.audit('send', `imessage ${text2.length} chars`);
    } catch (e) {
      this.audit('error', `imessage: ${errText(e)}`);
    }
    await this.o.notify(text2).catch(() => undefined);
  }

  private audit(kind: AuditKind, detail: string): void {
    this.o.store.audit(kind, detail);
  }
}
