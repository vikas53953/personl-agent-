import type { Channel, OutboundMessage } from './types.js';
import { VaultError, type Vault } from './vault.js';
import { blockRequest, newRequest, openBlock, type LoginRequest } from './vault-page.js';
import { siteName } from './errand/site.js';

/**
 * Sprint 6, milestone 3 (S6-V2 to S6-V5): the login desk. It asks him for a login (the button of the secure page on
 * Telegram, or the console command at the PC), takes the page's encrypted answer, and saves it in the vault.
 *
 * Law 7: what comes back from the page is opened here and handed straight to the vault. It is never kept in the chat,
 * shown to a brain, written to the audit or put in an error. Each request is good once, for 10 minutes, and its
 * private key is held in memory only and dropped after use or expiry.
 */

export const LOGIN_TEXT = {
  /** The button's own words (S6-V2). */
  button: (site: string) => `Type the login for ${site}`,
  /** The message the button comes with. */
  ask: (site: string) => `To save your login for ${site}, tap "Type the login for ${site}" below. A secure page opens; what you type there goes encrypted to your own PC. Never send a password in this chat.`,
  /** The same, for an errand that waits. */
  askErrand: (site: string) => `The errand needs your login for ${site}, and none is saved. Tap "Type the login for ${site}" below within 10 minutes; it goes encrypted to your own PC. Without it the errand goes on after that and may not get done.`,
  /** Choice 18, S6-V3: no page (AGENT_VAULT_PAGE unset) or not Telegram. */
  atPc: (site: string) => `Logins are typed at the PC, never in the chat: in the agent's folder run npm run agent:login -- add ${site}`,
  atPcErrand: (site: string) => `The errand needs your login for ${site}, and none is saved. Logins are typed at the PC, never in the chat: in the agent's folder run npm run agent:login -- add ${site} within 10 minutes, or the errand goes on without it.`,
  /** S6-V2: saved. */
  saved: (site: string) => `Saved the login for ${site}. I can use it on that site. I cannot show it to you or to anyone.`,
  notOpened: 'Nothing was saved: the login could not be opened. Ask again for a new button.',
  unknown: 'Nothing was saved: that login page was not one I asked for, or it was older than 10 minutes. Ask again for a new button.',
  otherSite: 'Nothing was saved: the page sent a login for another site than the one I asked for.',
  empty: 'Nothing was saved: the user name or the password was empty, or too long.',
  noVault: (why: string) => `Nothing was saved: ${why}.`,
  badSite: 'That is not a site name a login can be saved under. Give the site as it is in the address bar, for example irctc.co.in.',
  /** /logins */
  none: 'No logins are saved. Save one with /logins add and the site, for example /logins add irctc.co.in.',
  head: 'Saved logins (I can use them on that site only, and cannot show a password):',
  foot: 'Remove one with /logins remove and its number.',
  removed: (site: string) => `Removed the saved login for ${site}.`,
  noSuch: 'There is no saved login with that number.',
} as const;

/** At most this many requests open at once; an older one is dropped. */
const OPEN_MAX = 3;

export interface DeskOptions {
  vault: Vault;
  /** AGENT_VAULT_PAGE: the https address of docs/vault/index.html as published. Undefined: the page way is off. */
  page?: string;
  /** Sends one message (to his private chat). */
  send: (m: OutboundMessage) => Promise<unknown>;
  /** Keeps a line in the chat the brain reads (the app's own words only, never what came from the page). */
  keep: (channel: Channel, text: string) => void;
  audit: (detail: string) => void;
  now?: () => number;
}

interface Open {
  req: LoginRequest;
  channel: Channel;
  to: string;
}

export class LoginDesk {
  private readonly open = new Map<string, Open>();
  private readonly now: () => number;

  constructor(private readonly o: DeskOptions) {
    this.now = o.now ?? Date.now;
  }

  get vault(): Vault {
    return this.o.vault;
  }

  /** The way a login is typed from this chat: the page (Telegram with AGENT_VAULT_PAGE set) or the PC. */
  way(channel: Channel): 'page' | 'pc' {
    return this.o.page && channel === 'telegram' ? 'page' : 'pc';
  }

  private sweep(): void {
    const t = this.now();
    for (const [id, x] of this.open) if (x.req.expires <= t) this.open.delete(id);
  }

  /**
   * Asks him for the login of `site` (a checked site name): the message with the page's button, or the line that
   * says to type it at the PC. `forErrand`: the words say an errand waits for it.
   */
  async ask(site: string, channel: Channel, to: string, forErrand = false): Promise<void> {
    const name = siteName(site);
    if (!name) throw new Error('not a site name');
    this.sweep();
    if (this.way(channel) === 'pc') {
      const text = forErrand ? LOGIN_TEXT.atPcErrand(name) : LOGIN_TEXT.atPc(name);
      await this.o.send({ channel, to, text });
      this.o.keep(channel, text);
      this.o.audit(`login asked for ${name} (at the PC)`);
      return;
    }
    // One request per site: a new one replaces the old one. At most three open.
    for (const [id, x] of this.open) if (x.req.site === name) this.open.delete(id);
    while (this.open.size >= OPEN_MAX) this.open.delete(this.open.keys().next().value!);
    const req = await newRequest(this.o.page!, name, this.now());
    this.open.set(req.id, { req, channel, to });
    const text = forErrand ? LOGIN_TEXT.askErrand(name) : LOGIN_TEXT.ask(name);
    try {
      await this.o.send({ channel, to, text, webApp: { label: LOGIN_TEXT.button(name), url: req.url } });
    } catch (e) {
      this.open.delete(req.id);
      throw e;
    }
    this.o.keep(channel, `Login button shown for ${name}.`);
    this.o.audit(`login asked for ${name} (secure page)`);
  }

  /** How many requests are open now (for tests). */
  get openCount(): number {
    this.sweep();
    return this.open.size;
  }

  /**
   * The page's answer (a `web_app_data` service message), already checked to be from the paired owner in his
   * private chat. Opened, checked against its request, saved, and answered with fixed words; the keyboard goes.
   */
  async receive(data: string, channel: Channel, to: string): Promise<void> {
    this.sweep();
    const id = blockRequest(data);
    const x = id ? this.open.get(id) : undefined;
    const answer = async (text: string, keep = false) => {
      await this.o.send({ channel, to, text, removeKeyboard: true });
      if (keep) this.o.keep(channel, text);
    };
    if (!x || x.channel !== channel || x.to !== to) {
      this.o.audit('login page answer for no open request: nothing saved');
      return answer(LOGIN_TEXT.unknown);
    }
    // Good once: the private key is dropped now, whatever the block holds.
    this.open.delete(id!);
    const got = await openBlock(x.req, data);
    if (!got) {
      this.o.audit(`login page answer for ${x.req.site} did not open: nothing saved`);
      return answer(LOGIN_TEXT.notOpened);
    }
    if ('site' in got) {
      this.o.audit(`login page answer for ${x.req.site} named another site: nothing saved`);
      return answer(LOGIN_TEXT.otherSite);
    }
    try {
      await this.o.vault.save(x.req.site, got.user, got.password);
    } catch (e) {
      this.o.audit(`login for ${x.req.site} not saved (${e instanceof VaultError ? e.why : 'error'})`);
      return answer(e instanceof VaultError && e.why === 'empty' ? LOGIN_TEXT.empty : LOGIN_TEXT.noVault(e instanceof VaultError ? e.message : 'the PC could not keep it'));
    }
    this.o.audit(`login saved for ${x.req.site} (secure page)`);
    return answer(LOGIN_TEXT.saved(x.req.site), true);
  }

  /**
   * Waits until a login is saved under `site` (by the page, or by the console command in another process), at most
   * `ms`. True when it was.
   */
  waitFor(site: string, ms: number, signal?: AbortSignal): Promise<boolean> {
    const name = siteName(site);
    if (!name) return Promise.resolve(false);
    if (this.o.vault.has(name)) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (v: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        off();
        signal?.removeEventListener('abort', aborted);
        resolve(v);
      };
      const off = this.o.vault.onSaved((s) => (s === name ? finish(true) : undefined));
      // The console command saves from another process: the store is looked at every 2 seconds.
      const poll = setInterval(() => (this.o.vault.has(name) ? finish(true) : undefined), 2000);
      const timer = setTimeout(() => finish(false), ms);
      const aborted = () => finish(false);
      if (signal?.aborted) return finish(false);
      signal?.addEventListener('abort', aborted, { once: true });
    });
  }

  /** /logins: the saved sites and user names, numbered. Never a password. */
  listText(): string {
    const all = this.o.vault.list();
    if (!all.length) return LOGIN_TEXT.none;
    return [LOGIN_TEXT.head, ...all.map((l) => `${l.n}. ${l.site}, user ${l.user}`), LOGIN_TEXT.foot].join('\n');
  }
}
