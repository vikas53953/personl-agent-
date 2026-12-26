import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WaBackend, WaClose, WaEvents, WaRawMessage, WaSocket } from '../../src/channels/whatsapp/socket.js';

/**
 * FakeWhatsApp (test contract, "Fakes this sprint adds"): a stand-in for the Baileys
 * socket that emits messages, logouts and pairing-code requests. The real library is
 * never loaded in unit tests.
 */
export class FakeWaSocket implements WaSocket {
  sent: { jid: string; text: string }[] = [];
  pairingRequests: string[] = [];
  loggedOut = false;
  ended = false;
  constructor(
    private events: WaEvents,
    private backend: FakeWaBackend,
    private dir: string,
  ) {}
  async requestPairingCode(digits: string): Promise<string> {
    this.pairingRequests.push(digits);
    if (this.backend.pairingFails) throw new Error('rate-overlimit');
    return 'ABCD2345';
  }
  async sendText(jid: string, text: string): Promise<string | undefined> {
    this.sent.push({ jid, text });
    return `m${this.backend.allSent().length}`;
  }
  async logout(): Promise<void> {
    this.loggedOut = true;
    this.events.close('loggedOut');
  }
  end(): void {
    this.ended = true;
  }
  open(): void {
    this.events.open();
  }
  close(why: WaClose): void {
    this.events.close(why);
  }
  receive(m: Partial<WaRawMessage> & { chat: string }): void {
    this.events.message({ fromMe: false, at: new Date(), ...m });
  }
  call(): void {
    this.events.call();
  }
  /** The spare phone accepted the code: the session is written, then WhatsApp asks for a restart. */
  phoneAcceptsCode(): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, 'creds.json'), JSON.stringify({ registered: true }));
    this.events.close('restart');
  }
}

export class FakeWaBackend implements WaBackend {
  sockets: FakeWaSocket[] = [];
  connectFails = 0;
  pairingFails = false;
  /** Open a linked session by itself, a tick after connecting, as WhatsApp would. */
  autoOpen = true;
  linked(dir: string): boolean {
    return existsSync(join(dir, 'creds.json'));
  }
  async connect(dir: string, events: WaEvents): Promise<WaSocket> {
    if (this.connectFails > 0) {
      this.connectFails--;
      throw new Error('network down');
    }
    const s = new FakeWaSocket(events, this, dir);
    this.sockets.push(s);
    const linked = this.linked(dir);
    setImmediate(() => {
      if (linked && this.autoOpen) events.open();
      if (!linked) events.readyToLink();
    });
    return s;
  }
  get last(): FakeWaSocket {
    const s = this.sockets.at(-1);
    if (!s) throw new Error('no socket yet');
    return s;
  }
  allSent(): { jid: string; text: string }[] {
    return this.sockets.flatMap((s) => s.sent);
  }
}
