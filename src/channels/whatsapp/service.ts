import { randomInt, timingSafeEqual } from 'node:crypto';
import type { Channel, InboundMessage } from '../../types.js';
import type { Store } from '../../store.js';
import { errText } from '../../errors.js';
import { OWNER_ALT_KEY, WA_TEXT, type WhatsAppAdapter } from './adapter.js';

/**
 * S2-W3: the owner's code works for 10 minutes. Wrong codes are counted per chat, so a
 * stranger cannot end the owner's try: each chat gets MAX_WRONG tries, after which its codes
 * are ignored without a word. MAX_WRONG_TOTAL wrong codes from all chats together end the
 * try, so many chats cannot guess their way in.
 */
export const PAIR_MINUTES = 10;
export const MAX_WRONG = 3;
export const MAX_WRONG_TOTAL = 10;
/** Where reminders and the brief go (S2-W11). Absent means Telegram. */
export const HERE_KEY = 'deliver_to';

export const WA_COMMAND_TEXT = {
  off: 'WhatsApp is off on this computer. To turn it on, put WHATSAPP_ENABLED=1 and WHATSAPP_NUMBER in the .env file, restart me, then send /link whatsapp. See docs/SETUP-WHATSAPP.md.',
  missing: 'WhatsApp support is not installed on this computer. Run npm install in my folder, restart me, then send /link whatsapp again.',
  noNumber: 'WHATSAPP_NUMBER in the .env file is missing or is not a phone number. Put the spare number there with its country code, like 919876543210, restart me, then send /link whatsapp.',
  usage: 'Send /link whatsapp, /pair whatsapp or /disconnect whatsapp.',
  alreadyLinked: 'WhatsApp is already linked to the spare number. To link it again, send /disconnect whatsapp first.',
  linkFailed: 'I could not get a link code from WhatsApp just now. Send /link whatsapp again in a few minutes.',
  linkFirst: 'Link the spare number first: send /link whatsapp.',
  pairCode: (code: string) =>
    `From your own WhatsApp, send this code to the spare number: ${code}\nIt works for ${PAIR_MINUTES} minutes. The first chat that sends it becomes yours.`,
  alreadyPaired:
    'WhatsApp is already paired with your number. To pair another number, send /disconnect whatsapp, then /link whatsapp and /pair whatsapp again.',
  pairedHere: 'Paired. Only you can talk to me here now.',
  pairedTelegram: 'WhatsApp is paired with your number. You can talk to me there too. Reminders and the brief still come here; send /here on WhatsApp to move them.',
  /** Sent at most once per pairing try. */
  wrongCode: `A wrong pairing code came in on WhatsApp. If it was you, check the digits: each chat gets ${MAX_WRONG} tries, and after ${MAX_WRONG_TOTAL} wrong codes in all the code stops working. Send /pair whatsapp for a fresh code.`,
  disconnected:
    'WhatsApp is disconnected. The spare number is logged out, its session is deleted from this computer, and your WhatsApp pairing is removed.',
  disconnectedLinkDown:
    'WhatsApp is disconnected here, but the link was down, so I could not log the spare number out. Its session is deleted from this computer and your WhatsApp pairing is removed. On the spare phone open WhatsApp, Settings, Linked devices, tap this device and Log out.',
  notLinked: 'WhatsApp is not linked, so there was nothing to disconnect.',
  disconnectOnTelegram: 'Send /disconnect whatsapp on Telegram. From here it would cut off its own answer.',
  hereTelegram: 'Reminders and the morning brief will come here, on Telegram.',
  hereWhatsApp: 'Reminders and the morning brief will come here, on WhatsApp.',
  /** S3 section I (spec gap: no words given). */
  hereIMessage: 'Reminders and the morning brief will come here, on iMessage.',
  typedApproval: 'Reply ok and the code from the card, like ok 1234.',
  noSuchCode: 'That code does not match an open card, so nothing was done.',
} as const;

/** "ok 1234" or "no 1234" that the adapter did not match to a live card (S2-W6). */
export function isCodeReply(text: string): boolean {
  return /^\s*(ok|no)\s+\d{1,8}\s*$/i.test(text);
}

/** Digits only, country code first, as the library wants it. "+91 98765 43210" is read as 919876543210. */
export function spareNumber(raw: string | undefined): string | undefined {
  const t = raw?.trim() ?? '';
  if (!/^\+?[\d\s-]+$/.test(t)) return undefined;
  const digits = t.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : undefined;
}

/** S2-W11: the channel reminders and the brief go to. Telegram unless /here moved them and that channel is paired. */
export function deliveryChannel(store: Store): Channel {
  const here = store.getKv(HERE_KEY);
  return (here === 'whatsapp' || here === 'imessage') && store.getOwner(here) ? here : 'telegram';
}

/** /here on a channel without WhatsApp turned on: only Telegram is possible. */
export function hereCommand(store: Store, m: InboundMessage): string {
  if (m.channel === 'whatsapp') {
    store.setKv(HERE_KEY, 'whatsapp');
    return WA_COMMAND_TEXT.hereWhatsApp;
  }
  if (m.channel === 'imessage') {
    store.setKv(HERE_KEY, 'imessage');
    return WA_COMMAND_TEXT.hereIMessage;
  }
  store.deleteKv(HERE_KEY);
  return WA_COMMAND_TEXT.hereTelegram;
}

/**
 * The owner's side of WhatsApp: linking the spare number, pairing his own WhatsApp, and
 * unlinking. Pairing needs no console: the code is given on Telegram, where he is already
 * the owner (S2-W3).
 */
export class WhatsAppService {
  private pairing: { code: string; until: number; wrong: number; bySender: Map<string, number>; told: boolean } | undefined;

  constructor(
    readonly adapter: WhatsAppAdapter,
    private store: Store,
    /** WHATSAPP_NUMBER, digits only, or undefined when it is missing or wrong. */
    private number: string | undefined,
    private notify: (text: string) => Promise<void>,
    private now: () => Date = () => new Date(),
  ) {}

  linked(): boolean {
    return this.adapter.linked();
  }

  /** /link, /pair, /disconnect with "whatsapp", and /here. Returns the reply. */
  async command(name: string, args: string[], m: InboundMessage): Promise<string> {
    if (name === '/here') return hereCommand(this.store, m);
    if (args[0] !== 'whatsapp') return WA_COMMAND_TEXT.usage;
    if (name === '/link') return this.link();
    if (name === '/pair') return this.beginPair();
    // Unlinking from WhatsApp itself would cut off its own answer; it is done from Telegram.
    if (name === '/disconnect') return m.channel === 'whatsapp' ? WA_COMMAND_TEXT.disconnectOnTelegram : this.disconnect();
    return WA_COMMAND_TEXT.usage;
  }

  private async link(): Promise<string> {
    if (!this.number) return WA_COMMAND_TEXT.noNumber;
    if (this.adapter.linked()) return WA_COMMAND_TEXT.alreadyLinked;
    let code: string;
    try {
      code = await this.adapter.link(this.number);
    } catch (e) {
      this.store.audit('error', `whatsapp link: ${errText(e)}`);
      return e instanceof Error && e.name === 'WaMissing' ? WA_COMMAND_TEXT.missing : WA_COMMAND_TEXT.linkFailed;
    }
    // The code is the key to the account for a few minutes: it goes to him, never to the log.
    this.store.audit('pair', 'whatsapp link code given');
    return WA_TEXT.linkCode(code);
  }

  private beginPair(): string {
    if (!this.adapter.linked()) return WA_COMMAND_TEXT.linkFirst;
    if (this.store.getOwner('whatsapp')) return WA_COMMAND_TEXT.alreadyPaired;
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.pairing = { code, until: this.now().getTime() + PAIR_MINUTES * 60_000, wrong: 0, bySender: new Map(), told: false };
    this.store.audit('pair', 'whatsapp pairing code given');
    return WA_COMMAND_TEXT.pairCode(code);
  }

  private async disconnect(): Promise<string> {
    const was = this.adapter.linked() || this.store.getOwner('whatsapp') !== undefined;
    const loggedOut = await this.adapter.disconnect();
    this.store.deleteOwner('whatsapp');
    this.store.deleteKv(OWNER_ALT_KEY);
    this.store.deleteKv(HERE_KEY);
    this.pairing = undefined;
    this.store.audit('pair', 'whatsapp disconnected, session deleted');
    if (!was) return WA_COMMAND_TEXT.notLinked;
    return loggedOut ? WA_COMMAND_TEXT.disconnected : WA_COMMAND_TEXT.disconnectedLinkDown;
  }

  /**
   * A WhatsApp message while no owner is paired there. Only a 6-digit code inside the
   * window counts. Nothing is ever sent back to the sender unless the code was right:
   * until then they are a stranger (law 11). He hears about wrong codes on Telegram.
   */
  async unpaired(m: InboundMessage): Promise<void> {
    const p = this.pairing;
    const text = m.text.trim();
    if (!p || this.now().getTime() > p.until || m.tap || m.unsupported || !/^\d{6}$/.test(text)) {
      if (p && this.now().getTime() > p.until) this.pairing = undefined;
      this.store.audit('drop', 'whatsapp message before pairing');
      return;
    }
    const tries = p.bySender.get(m.senderId) ?? 0;
    if (tries >= MAX_WRONG) {
      // This chat has used its tries: ignored, not counted, nobody told.
      this.store.audit('drop', 'whatsapp pairing code from a chat out of tries');
      return;
    }
    const ok = timingSafeEqual(Buffer.from(text), Buffer.from(p.code));
    if (!ok) {
      p.bySender.set(m.senderId, tries + 1);
      p.wrong++;
      this.store.audit('pair', 'whatsapp wrong');
      if (p.wrong >= MAX_WRONG_TOTAL) {
        this.pairing = undefined;
        this.store.audit('pair', 'whatsapp pairing try ended, too many wrong codes');
      }
      if (!p.told) {
        p.told = true;
        await this.notify(WA_COMMAND_TEXT.wrongCode);
      }
      return;
    }
    this.pairing = undefined;
    // Both ids are kept: the phone id as the owner row, the LID beside it (or the other way round when only a LID came).
    const ids = [m.senderId, this.adapter.altOf(m.senderId)].filter((x): x is string => x !== undefined);
    const phone = ids.find((j) => j.endsWith('@s.whatsapp.net'));
    const primary = phone ?? m.senderId;
    const alt = ids.find((j) => j !== primary);
    this.store.setOwner('whatsapp', primary, this.now());
    if (alt) this.store.setKv(OWNER_ALT_KEY, alt);
    this.store.audit('pair', 'whatsapp paired');
    try {
      await this.adapter.send({ channel: 'whatsapp', to: primary, text: WA_COMMAND_TEXT.pairedHere });
      this.store.audit('send', `whatsapp ${WA_COMMAND_TEXT.pairedHere.length} chars`);
    } catch (e) {
      this.store.audit('error', `whatsapp: ${errText(e)}`);
    }
    await this.notify(WA_COMMAND_TEXT.pairedTelegram);
  }
}
