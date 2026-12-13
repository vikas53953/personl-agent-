import { randomInt } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import type { AuditKind, ChannelAdapter, InboundMessage, OutboundMessage } from '../../types.js';
import type { Store } from '../../store.js';
import { errText } from '../../errors.js';
import type { WaBackend, WaClose, WaRawMessage, WaSocket } from './socket.js';

/** Backoff after a dropped link: 5 s, 10 s, 20 s ... up to 5 minutes (S2-W8). */
export const FIRST_RETRY_MS = 5_000;
export const MAX_RETRY_MS = 5 * 60_000;
/**
 * The backoff starts again from 5 s only after the link has stayed open this long. A link
 * that opens and drops at once (a ban, a broken session) keeps backing off to 5 minutes
 * instead of reconnecting every 5 s for ever, which WhatsApp could read as abuse.
 */
export const STABLE_MS = 60_000;
/** How long the adapter waits for WhatsApp to be ready for a pairing code. */
const LINK_WAIT_MS = 60_000;
/** A card's code answers "Already done." for this long after it was shown; then it is forgotten. */
const CODE_LIFE_MS = 2 * 60 * 60_000;
/** The owner's other id (LID or phone id), kept next to the owner row. */
export const OWNER_ALT_KEY = 'whatsapp_owner_alt';

export const WA_TEXT = {
  linkCode: (code: string) =>
    `On the spare phone open WhatsApp, Settings, Linked devices, Link a device, Link with phone number instead, and type ${code}. It works for a few minutes.`,
  linked: 'WhatsApp is linked to the spare number.',
  linkExpired: 'The WhatsApp link code ran out before it was typed. Send /link whatsapp to get a new one.',
  unlinked: 'WhatsApp unlinked the spare number. Send /link whatsapp to link it again.',
  replaced: 'Another copy of me opened the WhatsApp link, so I stopped using it here. Stop the other copy, then restart me.',
} as const;

/** "ok 1234" or "no 1234": the typed button on a WhatsApp card (S2-W6). */
const CODE_REPLY = /^\s*(ok|no)\s+(\d{4})\s*$/i;

export interface WhatsAppOptions {
  backend: WaBackend;
  /** The session folder, `{data}/whatsapp`. Never in the repo. */
  dir: string;
  store: Store;
  /** Sends a line to the owner on Telegram. */
  notify: (text: string) => Promise<void>;
  /** For the console: never a number, JID or message text. */
  log?: (line: string) => void;
  now?: () => Date;
  /** Runs fn after ms; returns a cancel. Tests pass a fake clock. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

type State = 'off' | 'linking' | 'linked';

const realSchedule = (fn: () => void, ms: number) => {
  const t = setTimeout(fn, ms);
  t.unref();
  return () => clearTimeout(t);
};

/** Only a person's own chat is read: a phone id or a LID. */
function chatKind(jid: string): 'person' | string {
  if (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid')) return 'person';
  if (jid.endsWith('@g.us')) return 'a group';
  if (jid === 'status@broadcast') return 'a status update';
  if (jid.endsWith('@broadcast')) return 'a broadcast list';
  if (jid.endsWith('@newsletter')) return 'a channel';
  return 'an unknown kind of chat';
}

/**
 * WhatsApp through a linked device on a spare number (S2 section W). It dials out only.
 * It reads only one-to-one chats, sends only to the paired owner (law 11), never sends a
 * read receipt, and turns "ok {code}" from the owner into a tap on the card.
 */
export class WhatsAppAdapter implements ChannelAdapter {
  readonly channel = 'whatsapp' as const;
  private sock: WaSocket | undefined;
  private isOpen = false;
  private state: State = 'off';
  private stopped = false;
  private leaving = false;
  private attempt = 0;
  private cancelRetry: (() => void) | undefined;
  private cancelStable: (() => void) | undefined;
  private handler: ((m: InboundMessage) => Promise<void>) | undefined;
  private ready: (() => void) | undefined;
  private readyFail: ((e: Error) => void) | undefined;
  private codes = new Map<string, { id: string; until: number }>();
  private alts = new Map<string, string>();
  private taps = 0;
  private readonly now: () => Date;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private readonly log: (line: string) => void;

  constructor(private o: WhatsAppOptions) {
    this.now = o.now ?? (() => new Date());
    this.schedule = o.schedule ?? realSchedule;
    this.log = o.log ?? (() => {});
  }

  /** The session folder holds a finished link. */
  linked(): boolean {
    return this.o.backend.linked(this.o.dir);
  }

  connected(): boolean {
    return this.isOpen;
  }

  async start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    this.handler = onMessage;
    this.stopped = false;
    if (!this.linked()) return;
    this.state = 'linked';
    try {
      await this.open();
    } catch (e) {
      this.audit('error', `whatsapp start: ${errText(e)}`);
      // Without the library there is nothing to retry; anything else is tried again with backoff.
      if (e instanceof Error && e.name === 'WaMissing') {
        this.log('WHATSAPP_ENABLED=1 but the WhatsApp library is not installed. Run npm install, then restart.');
        return;
      }
      this.retry();
    }
  }

  stop(): void {
    this.stopped = true;
    this.cancelRetry?.();
    this.cancelStable?.();
    this.sock?.end();
    this.sock = undefined;
    this.isOpen = false;
  }

  /** The owner's ids: the one stored as owner, and his other id when known. */
  private ownerIds(): string[] {
    const owner = this.o.store.getOwner('whatsapp');
    if (!owner) return [];
    const alt = this.o.store.getKv(OWNER_ALT_KEY);
    return alt ? [owner, alt] : [owner];
  }

  /** The other id WhatsApp gave with this chat, for the pairing step. */
  altOf(jid: string): string | undefined {
    return this.alts.get(jid);
  }

  /** Law 11: the one id this adapter may send to. Throws before anything goes out. */
  private target(to: string): string {
    const owner = this.o.store.getOwner('whatsapp');
    if (!owner || !this.ownerIds().includes(to)) throw new Error('whatsapp: refused, only the paired owner gets messages');
    if (!this.sock || !this.isOpen) throw new Error('whatsapp: not connected');
    return owner;
  }

  async send(m: OutboundMessage): Promise<string | undefined> {
    const jid = this.target(m.to);
    let text = m.text;
    let code: string | undefined;
    const approve = m.buttons?.find((b) => b.data.startsWith('ap:'));
    if (approve) {
      // No buttons on WhatsApp: the card's code is the button (S2-W6). It lives only here, never in the store or the chat.
      code = this.newCode(approve.data.slice(3));
      const line = `until you reply ok ${code}.`;
      text = /until you tap Approve\./.test(text) ? text.replace(/until you tap Approve\./, line) : `${text}\nReply ok ${code} to approve.`;
    }
    try {
      return await this.sock!.sendText(jid, text);
    } catch (e) {
      if (code) this.codes.delete(code);
      throw e;
    }
  }

  /**
   * WhatsApp cards have no buttons to take away, so a card's outcome goes as a new short
   * message: the card's new last line ("Sent at 4:05 pm.", "Cancelled. Nothing was sent.").
   */
  async edit(to: string, _messageId: string, text: string): Promise<void> {
    const jid = this.target(to);
    const last = text.split('\n').at(-1)?.trim();
    if (last) await this.sock!.sendText(jid, last);
  }

  /** The answer to a typed code: the toast text, as a message, when there is one. */
  async ack(_ackId: string, text?: string): Promise<void> {
    const owner = this.o.store.getOwner('whatsapp');
    if (!text || !owner) return;
    await this.sock?.sendText(this.target(owner), text);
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

  /** /link whatsapp: a fresh session and a pairing code for the spare number. */
  async link(digits: string): Promise<string> {
    if (this.linked()) throw new Error('whatsapp: already linked');
    this.cancelRetry?.();
    this.sock?.end();
    this.sock = undefined;
    this.isOpen = false;
    this.wipe(); // an unfinished link from before is thrown away
    this.attempt = 0;
    this.state = 'linking';
    this.stopped = false;
    const ready = new Promise<void>((resolve, reject) => {
      const cancel = this.schedule(() => reject(new Error('whatsapp: not ready to link')), LINK_WAIT_MS);
      this.ready = () => {
        cancel();
        resolve();
      };
      this.readyFail = (e) => {
        cancel();
        reject(e);
      };
    });
    ready.catch(() => undefined);
    try {
      await this.open();
      await ready;
      return await this.sock!.requestPairingCode(digits);
    } catch (e) {
      this.endLink();
      throw e;
    } finally {
      this.ready = undefined;
      this.readyFail = undefined;
    }
  }

  /**
   * /disconnect whatsapp: logs the device out and deletes the session folder (S2-W10).
   * Resolves true only when WhatsApp took the logout. With the link down it is not tried
   * (a fresh connection could not be trusted to log out either): the session is deleted
   * all the same and the caller tells him to remove the device on the spare phone.
   */
  async disconnect(): Promise<boolean> {
    this.leaving = true;
    this.cancelRetry?.();
    this.cancelStable?.();
    let loggedOut = false;
    try {
      if (this.sock && this.isOpen) {
        await this.sock.logout();
        loggedOut = true;
      }
    } catch (e) {
      this.log(`whatsapp logout failed (${errText(e)}), session deleted anyway`);
    } finally {
      this.sock?.end();
      this.sock = undefined;
      this.isOpen = false;
      this.state = 'off';
      this.codes.clear();
      this.wipe();
      this.leaving = false;
    }
    return loggedOut;
  }

  private endLink(): void {
    this.sock?.end();
    this.sock = undefined;
    this.isOpen = false;
    this.state = 'off';
    this.wipe();
  }

  /** The session is the account: folder mode 0700, gone without a trace on unlink. */
  private wipe(): void {
    rmSync(this.o.dir, { recursive: true, force: true });
  }

  private async open(): Promise<void> {
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.o.dir, 0o700);
    const sock = await this.o.backend.connect(this.o.dir, {
      open: () => {
        if (this.sock !== sock) return;
        this.isOpen = true;
        // The wait starts again from 5 s only once this link has held for a minute.
        this.cancelStable?.();
        this.cancelStable = this.schedule(() => {
          this.cancelStable = undefined;
          if (this.sock === sock && this.isOpen) this.attempt = 0;
        }, STABLE_MS);
        if (this.state === 'linking') {
          // A fresh link: the restart WhatsApp asked for right after it is not a failure.
          this.attempt = 0;
          this.state = 'linked';
          this.audit('pair', 'whatsapp linked to the spare number');
          void this.o.notify(WA_TEXT.linked).catch(() => undefined);
        }
      },
      close: (why) => {
        if (this.sock === sock) this.onClose(why);
      },
      message: (raw) => {
        if (this.sock === sock) void this.onRaw(raw).catch((e) => this.audit('error', `whatsapp message: ${errText(e)}`));
      },
      call: () => this.audit('drop', 'whatsapp call, not answered'),
      readyToLink: () => this.ready?.(),
    });
    this.sock = sock;
  }

  private onClose(why: WaClose): void {
    this.isOpen = false;
    this.cancelStable?.();
    this.cancelStable = undefined;
    this.sock = undefined;
    if (this.stopped || this.leaving) return;
    if (this.state === 'linking') {
      // Closed before a code could be asked for: link() fails and says so itself.
      if (this.readyFail) return this.readyFail(new Error(`whatsapp: closed before linking (${why})`));
      // Right after the phone accepts the code WhatsApp asks for a fresh connection.
      if (why === 'restart' || this.linked()) return this.retry();
      this.endLink();
      this.audit('pair', 'whatsapp link code ran out');
      void this.o.notify(WA_TEXT.linkExpired).catch(() => undefined);
      return;
    }
    if (this.state !== 'linked') return;
    if (why === 'loggedOut') {
      // The phone removed the device. The session is dead: no retry, and he hears once, on Telegram.
      this.state = 'off';
      this.codes.clear();
      this.wipe();
      this.audit('pair', 'whatsapp logged out by the phone');
      void this.o.notify(WA_TEXT.unlinked).catch(() => undefined);
      return;
    }
    if (why === 'replaced') {
      this.state = 'off';
      this.audit('error', 'whatsapp session opened elsewhere, not reconnecting');
      void this.o.notify(WA_TEXT.replaced).catch(() => undefined);
      return;
    }
    this.retry();
  }

  /** 5 s, 10 s, 20 s ... 5 minutes, then every 5 minutes. Telegram does not wait for any of it. */
  private retry(): void {
    const ms = Math.min(FIRST_RETRY_MS * 2 ** this.attempt, MAX_RETRY_MS);
    this.attempt++;
    this.log(`whatsapp link dropped, trying again in ${ms / 1000} s`);
    this.cancelRetry = this.schedule(() => {
      this.cancelRetry = undefined;
      if (this.stopped || this.state === 'off') return;
      this.open().catch((e) => {
        this.audit('error', `whatsapp reconnect: ${errText(e)}`);
        this.retry();
      });
    }, ms);
  }

  /** What the app may see. Everything that is not a person's own chat stops here, with no reply and no receipt. */
  private async onRaw(raw: WaRawMessage): Promise<void> {
    if (raw.fromMe) return this.audit('drop', 'whatsapp message from the spare number itself');
    const kind = chatKind(raw.chat);
    if (kind !== 'person') return this.audit('drop', `whatsapp message from ${kind}`);
    if (raw.text === undefined && !raw.media) return this.audit('drop', 'whatsapp message with nothing to read');
    if (!this.handler) return;

    const ids = this.ownerIds();
    const owner = ids.length > 0 && (ids.includes(raw.chat) || (raw.chatAlt !== undefined && ids.includes(raw.chatAlt)));
    const senderId = owner ? ids[0]! : raw.chat;
    if (!owner && raw.chatAlt) {
      if (this.alts.size > 200) this.alts.clear();
      this.alts.set(raw.chat, raw.chatAlt);
    }
    const base = { channel: 'whatsapp' as const, senderId, chatId: senderId, at: raw.at };

    const typed = owner && !raw.media && !raw.forwarded ? CODE_REPLY.exec(raw.text ?? '') : null;
    const card = typed ? this.codes.get(typed[2]!) : undefined;
    if (typed && card && card.until > this.now().getTime()) {
      // The typed code is the button. The app checks owner, expiry and once-only exactly as for a tap.
      const choice = typed[1]!.toLowerCase() === 'ok' ? ('approve' as const) : ('cancel' as const);
      return this.handler({ ...base, text: '', tap: { proposalId: card.id, choice, ackId: `wa-${++this.taps}` } });
    }

    const m: InboundMessage = { ...base, text: raw.text ?? '', ...(raw.forwarded ? { forwarded: true } : {}) };
    // TODO(S2-W9): photos and PDFs from the owner should follow the P rows (limits, image and
    // document blocks) once the media builder's Attachment path lands. Until then they are
    // marked unsupported and nothing is ever downloaded, from the owner or anyone else.
    if (raw.media) m.unsupported = true;
    return this.handler(m);
  }

  private audit(kind: AuditKind, detail: string): void {
    this.o.store.audit(kind, detail);
  }
}
