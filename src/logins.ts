import type { Channel, OutboundMessage } from './types.js';
import { VAULT_ERROR, VAULT_RESET, VaultError, type Vault } from './vault.js';
import { blockRequest, newRequest, openBlock, type LoginRequest } from './vault-page.js';
import { baseSite, siteName } from './errand/site.js';

/**
 * Sprint 6, milestone 3 (S6-V2 to S6-V5): the login desk. It asks him for a login (the button of the secure page on
 * Telegram, or the console command at the PC), takes the page's encrypted answer, and saves it in the vault.
 *
 * Law 7: what comes back from the page is opened here and handed straight to the vault. It is never kept in the chat,
 * shown to a brain, written to the audit or put in an error. Each request is good once, for 10 minutes, and its
 * private key is held in memory only and dropped after use or expiry.
 */

/** The most a reply-keyboard button shows (Telegram cuts the rest). */
export const BUTTON_MAX = 64;

/** A6 on the page's side too: the user name holds the password. */
export function holdsPassword(user: string, password: string): boolean {
  const u = user.trim();
  return u === password.trim() || u.includes(password) || (password.trim().length >= 4 && u.includes(password.trim()));
}

export const LOGIN_TEXT = {
  /** The button's own words (S6-V2). Never a cut of the site (A9): too long, and the button names no site at all. */
  button: (site: string) => (`Type the login for ${site}`.length <= BUTTON_MAX ? `Type the login for ${site}` : 'Type the login'),
  /** The message the button comes with: it always carries the whole site name. */
  ask: (site: string) => `To save your login for ${site}, tap "${LOGIN_TEXT.button(site)}" below. A secure page opens; what you type there goes encrypted to your own PC. Never send a password in this chat.`,
  /** The same, for a site that has a saved login already: the new one replaces it. */
  askReplace: (site: string) => `You have a saved login for ${site}; a new one replaces it. To type it, tap "${LOGIN_TEXT.button(site)}" below. A secure page opens; what you type there goes encrypted to your own PC. Never send a password in this chat.`,
  /** The same, for an errand that waits (the runner is told to finish without it). `sister`: a saved login of the same base site. */
  askErrand: (site: string, sister?: string) =>
    `${sister ? `The errand needs your login for ${site}. You have one saved for ${sister}, but a login is used only on the exact site it was saved for.` : `The errand needs your login for ${site}, and none is saved.`} Tap "${LOGIN_TEXT.button(site)}" below within 10 minutes; it goes encrypted to your own PC. Without it the errand stops there.`,
  /** Choice 18, S6-V3: no page (AGENT_VAULT_PAGE unset) or not Telegram. */
  atPc: (site: string) => `Logins are typed at the PC, never in the chat: in the agent's folder run npm run agent:login -- add ${site}`,
  atPcErrand: (site: string, sister?: string) =>
    `${sister ? `The errand needs your login for ${site}. You have one saved for ${sister}, but a login is used only on the exact site it was saved for.` : `The errand needs your login for ${site}, and none is saved.`} Logins are typed at the PC, never in the chat: in the agent's folder run npm run agent:login -- add ${site} within 10 minutes, or the errand stops there.`,
  /** S6-V2: saved. */
  saved: (site: string) => `Saved the login for ${site}. I can use it on that site. I cannot show it to you or to anyone.`,
  /** B8: the request ran out or its errand ended: the button goes. */
  closed: (site: string) => `The button for ${site} is closed. Nothing was saved.`,
  notOpened: 'Nothing was saved: the login could not be opened. Ask again for a new button.',
  unknown: 'Nothing was saved: that login page was not one I asked for, or it was older than 10 minutes. Ask again for a new button.',
  otherSite: 'Nothing was saved: the page sent a login for another site than the one I asked for.',
  empty: 'Nothing was saved: the user name or the password was empty, or too long.',
  noVault: (why: string) => `Nothing was saved: ${why}.`,
  /** B6: the saved logins cannot be unlocked: the way to start over. */
  locked: `Nothing was saved: ${VAULT_ERROR.key}. ${VAULT_RESET}.`,
  /** The button could not be made: the key that signs it cannot be used. */
  lockedAsk: `I could not make the button: ${VAULT_ERROR.key}. ${VAULT_RESET}.`,
  badSite: 'That is not a site name a login can be saved under. Give the site as it is in the address bar, for example irctc.co.in.',
  /** /logins */
  none: 'No logins are saved. Save one with /logins add and the site, for example /logins add irctc.co.in.',
  head: 'Saved logins (I can use them on that site only, and cannot show a password):',
  foot: 'Remove one with /logins remove and its number or its site.',
  removed: (site: string) => `Removed the saved login for ${site}.`,
  noSuch: 'There is no saved login with that number or site.',
} as const;

/** At most this many requests open at once; an older one is dropped. */
const OPEN_MAX = 3;

export interface DeskOptions {
  vault: Vault;
  /** Resolves true once what was saved is on disk, false when not within 20 s. Left out: it always is. */
  kept?: () => Promise<boolean>;
  /** AGENT_VAULT_PAGE: the https address of docs/vault/index.html as published. Undefined: the page way is off. */
  page?: string;
  /** Sends one message (to his private chat). */
  send: (m: OutboundMessage) => Promise<unknown>;
  /**
   * Keeps a line in the chat the brain reads (the app's own words only, never what came from the page). `outside`:
   * the line names a site a page chose (a login asked for from inside an errand, A7): kept marked as outside text.
   */
  keep: (channel: Channel, text: string, outside?: boolean) => void;
  audit: (detail: string) => void;
  now?: () => number;
}

interface Open {
  req: LoginRequest;
  channel: Channel;
  to: string;
  /** Asked for from inside an errand: its lines are kept marked (A7). */
  errand: boolean;
  /** Takes the button away when the request runs out (B8). */
  timer?: ReturnType<typeof setTimeout>;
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
    for (const [id, x] of this.open) if (x.req.expires <= t) this.drop(id);
  }

  private drop(id: string): void {
    const x = this.open.get(id);
    if (x?.timer) clearTimeout(x.timer);
    this.open.delete(id);
  }

  /** A saved login of the same base site under another name ("shop.example" for "accounts.shop.example", B5). */
  sister(site: string): string | undefined {
    const base = baseSite(site);
    return this.o.vault.sites().find((s) => s !== site && baseSite(s) === base);
  }

  /** The newest request still open in this chat, but `except`: its button is shown again (B7). */
  private another(channel: Channel, to: string, except?: string): Open | undefined {
    this.sweep();
    return [...this.open.values()].filter((x) => x.channel === channel && x.to === to && x.req.id !== except).at(-1);
  }

  /** A message that takes the keyboard away, or shows the button of another open request again in its place (B7). */
  private closing(channel: Channel, to: string, text: string, except?: string): OutboundMessage {
    const other = this.another(channel, to, except);
    return other ? { channel, to, text, webApp: { label: LOGIN_TEXT.button(other.req.site), url: other.req.url } } : { channel, to, text, removeKeyboard: true };
  }

  /**
   * Asks him for the login of `site` (a checked site name): the message with the page's button, or the line that
   * says to type it at the PC. `forErrand`: the words say an errand waits for it, and the lines kept are marked as
   * outside text (the site came from a page, A7). False when no way to type it could be offered (the key that signs
   * the page's requests cannot be used: he was told why and how to start over).
   */
  async ask(site: string, channel: Channel, to: string, forErrand = false): Promise<boolean> {
    const name = siteName(site);
    if (!name) throw new Error('not a site name');
    this.sweep();
    const sister = forErrand ? this.sister(name) : undefined;
    if (this.way(channel) === 'pc') {
      const text = forErrand ? LOGIN_TEXT.atPcErrand(name, sister) : LOGIN_TEXT.atPc(name);
      await this.o.send({ channel, to, text });
      this.o.keep(channel, text, forErrand);
      this.o.audit(`login asked for ${name} (at the PC)`);
      return true;
    }
    // The request is signed with the long-term key whose public half his own copy of the page carries (A8).
    let signKey: CryptoKey;
    try {
      signKey = (await this.o.vault.signingKey(true)).privateKey;
    } catch (e) {
      this.o.audit(`login not asked for ${name}: the signing key could not be used (${e instanceof VaultError ? e.why : 'error'})`);
      await this.o.send({ channel, to, text: LOGIN_TEXT.lockedAsk });
      return false;
    }
    // One request per site: a new one replaces the old one. At most three open.
    for (const [id, x] of this.open) if (x.req.site === name) this.drop(id);
    while (this.open.size >= OPEN_MAX) this.drop(this.open.keys().next().value!);
    const req = await newRequest(this.o.page!, name, this.now(), signKey);
    const x: Open = { req, channel, to, errand: forErrand };
    this.open.set(req.id, x);
    const text = forErrand ? LOGIN_TEXT.askErrand(name, sister) : this.o.vault.has(name) ? LOGIN_TEXT.askReplace(name) : LOGIN_TEXT.ask(name);
    try {
      await this.o.send({ channel, to, text, webApp: { label: LOGIN_TEXT.button(name), url: req.url } });
    } catch (e) {
      this.drop(req.id);
      throw e;
    }
    // B8: when the request runs out (not taken), the button goes with it.
    x.timer = setTimeout(() => void this.close(req.id).catch(() => undefined), Math.max(0, req.expires - this.now()));
    x.timer.unref?.();
    this.o.keep(channel, `Login button shown for ${name}.`, forErrand);
    this.o.audit(`login asked for ${name} (secure page)`);
    return true;
  }

  /** Closes an open request (it ran out, or its errand stopped waiting): the button goes, or another open one shows again. */
  private async close(id: string): Promise<void> {
    const x = this.open.get(id);
    if (!x) return;
    this.drop(id);
    await this.o.send(this.closing(x.channel, x.to, LOGIN_TEXT.closed(x.req.site), id));
    this.o.audit(`login request for ${x.req.site} closed, nothing saved`);
  }

  /** B8: the errand that asked for `site` stopped waiting (it ran out or ended): its request and button go. */
  async cancel(site: string, channel: Channel, to: string): Promise<void> {
    const name = siteName(site);
    for (const [id, x] of [...this.open]) if (x.req.site === name && x.channel === channel && x.to === to) await this.close(id);
  }

  /** How many requests are open now (for tests). */
  get openCount(): number {
    this.sweep();
    return this.open.size;
  }

  /**
   * The page's answer (a `web_app_data` service message), already checked to be from the paired owner in his
   * private chat. Opened, checked against its request, saved, and answered with fixed words; the keyboard goes,
   * or the button of another request still open shows again (B7).
   */
  async receive(data: string, channel: Channel, to: string): Promise<void> {
    this.sweep();
    const id = blockRequest(data);
    const x = id ? this.open.get(id) : undefined;
    const answer = async (text: string, keep = false) => {
      await this.o.send(this.closing(channel, to, text, id));
      if (keep) this.o.keep(channel, text, x?.errand ?? false);
    };
    if (!x || x.channel !== channel || x.to !== to) {
      this.o.audit('login page answer for no open request: nothing saved');
      return answer(LOGIN_TEXT.unknown);
    }
    // Good once: the private key is dropped now, whatever the block holds.
    this.drop(id!);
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
      if (e instanceof VaultError && e.why === 'empty') return answer(LOGIN_TEXT.empty);
      if (e instanceof VaultError && e.why === 'key') return answer(LOGIN_TEXT.locked);
      return answer(LOGIN_TEXT.noVault(e instanceof VaultError ? e.message : 'the PC could not keep it'));
    }
    this.o.audit(`login saved for ${x.req.site} (secure page)`);
    // The page's key works once: after a restart he could not send it again. So "saved" is said once it is on disk.
    const kept = (await this.o.kept?.()) ?? true;
    return answer(`${LOGIN_TEXT.saved(x.req.site)}${kept ? '' : ' My PC is slow to write it down, so check /logins if it restarts in the next few minutes.'}`, true);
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

  /** A saved login by its number in /logins or by its site (B9). */
  entry(key: string): { site: string } | undefined {
    const k = String(key ?? '').trim();
    const n = Number(k);
    const all = this.o.vault.list();
    if (/^\d+$/.test(k)) return Number.isInteger(n) && n > 0 ? all[n - 1] : undefined;
    const name = siteName(k);
    return name ? all.find((l) => l.site === name) : undefined;
  }

  /** /logins: the saved sites and user names, numbered. Never a password. */
  listText(): string {
    const all = this.o.vault.list();
    if (!all.length) return LOGIN_TEXT.none;
    return [LOGIN_TEXT.head, ...all.map((l) => `${l.n}. ${l.site}, user ${l.user}`), LOGIN_TEXT.foot].join('\n');
  }
}
