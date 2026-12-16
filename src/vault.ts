import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import type { Store } from './store.js';
import { siteName } from './errand/site.js';
import { hideIn } from './errand/hide.js';

/**
 * Sprint 6, milestone 3 (S6-V1, CR-13): the vault of saved logins.
 *
 * A login is a site, a user name and a password. The password is kept encrypted with AES-256-GCM under a random
 * data key, bound to its site and user name (they are the extra data of the encryption, so a row cannot be moved
 * to another site). The data key lives in a key file: on Windows wrapped with DPAPI for the current Windows user
 * (PowerShell started with no shell and no profile; the key goes over stdin and stdout, never on a command line),
 * elsewhere in a file only the bot's own user may read (mode 0600).
 *
 * Law 7: nothing here returns a password. The one function that hands one out is use(), and it hands it only to
 * the callback that types it into a page. Every error is one of a few fixed sentences, with no password, user name,
 * key or path in it.
 */

/** Wraps and unwraps the data key. Injected in tests, so they need no Windows. */
export interface Protector {
  /** Written into the key file: a file made one way is never read the other way. */
  readonly kind: string;
  wrap(key: Buffer): Promise<Buffer>;
  unwrap(blob: Buffer): Promise<Buffer>;
}

/** The fixed sentences of the vault's errors. Nothing else ever comes out of it. */
export const VAULT_ERROR = {
  key: 'the saved logins cannot be unlocked on this PC (the key could not be used)',
  keyFile: 'the key file of the saved logins is damaged or was made another way',
  damaged: 'that saved login is damaged and cannot be used; remove it and save it again',
  site: 'that is not a site name a login can be saved under',
  empty: 'the user name or the password was empty, or too long',
  same: 'the user name holds the password; type the user name in its own box',
} as const;

/**
 * What to do when the saved logins cannot be unlocked (B6): the fixed way to start over. Said with the "cannot be
 * unlocked" line and in docs/SETUP-VAULT.md.
 */
export const VAULT_RESET = 'To start over, run npm run agent:login -- reset at the PC (it deletes the key file vault.key and every saved login after you type yes), then save the logins again (see docs/SETUP-VAULT.md)';

export class VaultError extends Error {
  constructor(readonly why: keyof typeof VAULT_ERROR) {
    super(VAULT_ERROR[why]);
    this.name = 'VaultError';
  }
}

/** The longest user name and password taken (characters). */
export const LOGIN_MAX = 256;

/** Elsewhere than Windows: the key as it is, in a file only this user may read. */
export function fileProtector(): Protector {
  return { kind: 'file', wrap: async (k) => Buffer.from(k), unwrap: async (b) => Buffer.from(b) };
}

/**
 * Windows: DPAPI for the current user, through Windows PowerShell 5.1 (it has ProtectedData built in). Started with
 * no shell, no profile and no window; the script is passed encoded and holds no data; the key goes in on stdin and
 * comes back on stdout, base64. Any failure is VaultError('key'): PowerShell's own words are never handed on.
 */
/** Windows PowerShell 5.1 by its absolute path under System32, never whatever "powershell.exe" the search path finds first. */
export function powershellPath(): string {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export function dpapiProtector(exe = powershellPath()): Protector {
  const run = (op: 'Protect' | 'Unprotect', data: Buffer): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const script = [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.Security',
        '$i = [Console]::In.ReadToEnd().Trim()',
        '$b = [Convert]::FromBase64String($i)',
        "$e = [Text.Encoding]::UTF8.GetBytes('jigri-vault-1')",
        `$o = [Security.Cryptography.ProtectedData]::${op}($b, $e, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
        '[Console]::Out.Write([Convert]::ToBase64String($o))',
      ].join('; ');
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      let child;
      try {
        child = spawn(exe, ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      } catch {
        return reject(new VaultError('key'));
      }
      let out = '';
      const timer = setTimeout(() => child.kill(), 30_000);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d: string) => (out += d));
      child.on('error', () => {
        clearTimeout(timer);
        reject(new VaultError('key'));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const text = out.trim();
        if (code !== 0 || !/^[A-Za-z0-9+/=]+$/.test(text)) return reject(new VaultError('key'));
        resolve(Buffer.from(text, 'base64'));
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(data.toString('base64'));
    });
  return { kind: 'dpapi', wrap: (k) => run('Protect', k), unwrap: (b) => run('Unprotect', b) };
}

/** DPAPI on Windows, the 0600 file elsewhere. */
export function defaultProtector(): Protector {
  return process.platform === 'win32' ? dpapiProtector() : fileProtector();
}

/**
 * Writes a new key file once, whole or not at all: the text goes to a temporary name first, then is linked to its
 * name, which fails when the name is there already (another process made it first). True when this one wrote it.
 */
export function writeOnce(path: string, text: string): boolean {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
  try {
    linkSync(tmp, path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      // gone already
    }
  }
}

/** The long-term signing key of the secure page's requests (S6-V2): ECDSA P-256. */
export interface SigningKey {
  privateKey: CryptoKey;
  /** The raw public key (65 bytes), base64url: what the owner's own copy of the page carries. */
  publicKey: string;
}

const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const AAD = (site: string, user: string) => Buffer.from(`jigri-login-1\u0000${site}\u0000${user}`, 'utf8');

/** One saved login as it may be shown: never its password. */
export interface LoginEntry {
  n: number;
  site: string;
  user: string;
  created: Date;
}

export class Vault {
  /** The data key, once unwrapped. Held in memory only. */
  private key: Buffer | undefined;
  private loading: Promise<Buffer> | undefined;
  private readonly saved = new Set<(site: string) => void>();

  constructor(
    private readonly store: Store,
    /** The key file (the app passes vault.key under its data folder). */
    private readonly keyPath: string,
    private readonly protector: Protector = defaultProtector(),
  ) {}

  /** The data key: read from the key file, or made and written there the first time a login is saved. */
  private dataKey(create: boolean): Promise<Buffer> {
    if (this.key) return Promise.resolve(this.key);
    this.loading ??= this.loadKey(create).finally(() => (this.loading = undefined));
    return this.loading;
  }

  private async loadKey(create: boolean): Promise<Buffer> {
    let raw: string | undefined;
    try {
      raw = readFileSync(this.keyPath, 'utf8');
    } catch {
      raw = undefined;
    }
    if (raw === undefined) {
      if (!create) throw new VaultError('key');
      const key = randomBytes(32);
      let text: string;
      try {
        const blob = await this.protector.wrap(key);
        text = JSON.stringify({ v: 1, kind: this.protector.kind, key: blob.toString('base64') });
      } catch {
        throw new VaultError('key');
      }
      let wrote: boolean;
      try {
        // Made once and whole: another process (the console command, the bot) that made it first wins, and its key is read.
        wrote = writeOnce(this.keyPath, text);
      } catch {
        throw new VaultError('keyFile');
      }
      if (wrote) {
        this.key = key;
        return key;
      }
      try {
        raw = readFileSync(this.keyPath, 'utf8');
      } catch {
        throw new VaultError('keyFile');
      }
    }
    if (process.platform !== 'win32') {
      // Only this user may read it: tightened if someone loosened it.
      try {
        if ((statSync(this.keyPath).mode & 0o077) !== 0) chmodSync(this.keyPath, 0o600);
      } catch {
        throw new VaultError('keyFile');
      }
    }
    let parsed: { v?: unknown; kind?: unknown; key?: unknown };
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      throw new VaultError('keyFile');
    }
    if (parsed.v !== 1 || parsed.kind !== this.protector.kind || typeof parsed.key !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(parsed.key)) throw new VaultError('keyFile');
    let key: Buffer;
    try {
      key = await this.protector.unwrap(Buffer.from(parsed.key, 'base64'));
    } catch {
      throw new VaultError('key');
    }
    if (key.length !== 32) throw new VaultError('keyFile');
    this.key = key;
    return key;
  }

  /**
   * Saves (or replaces) the login for `site`. Resolves to the site name it was saved under. Fails with a VaultError
   * of fixed words: a name that cannot be a site, an empty or too long user name or password, a key that cannot be used.
   */
  async save(site: string, user: string, password: string): Promise<string> {
    const name = siteName(site);
    if (!name) throw new VaultError('site');
    if (typeof user !== 'string' || typeof password !== 'string' || !user.trim() || !password || user.length > LOGIN_MAX || password.length > LOGIN_MAX) throw new VaultError('empty');
    const u = user.trim();
    // A6: the password typed into the user name box too is never kept in clear as a user name.
    if (u === password.trim() || u.includes(password) || (password.trim().length >= 4 && u.includes(password.trim()))) throw new VaultError('same');
    const key = await this.dataKey(true);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(AAD(name, u));
    const ct = Buffer.concat([c.update(password, 'utf8'), c.final()]);
    const sealed = `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
    this.store.putLogin(name, u, sealed, new Date());
    for (const f of this.saved) {
      try {
        f(name);
      } catch {
        // a listener's fault is not the save's
      }
    }
    return name;
  }

  /** The key file of the page's signing key, beside the vault's own key file. */
  get signingPath(): string {
    return this.keyPath.replace(/(\.key)?$/, '-sign.key');
  }

  private signing: Promise<SigningKey> | undefined;

  /**
   * The long-term signing key of the page's requests (S6-V2, A8): an ECDSA P-256 key pair made once and kept in its
   * own key file beside the vault's, its private half wrapped by the same protector (DPAPI on Windows). `create`:
   * made when there is none. Fails with VaultError('key') or ('keyFile') in fixed words.
   */
  signingKey(create = true): Promise<SigningKey> {
    this.signing ??= this.loadSigning(create).catch((e) => {
      this.signing = undefined;
      throw e;
    });
    return this.signing;
  }

  private async loadSigning(create: boolean): Promise<SigningKey> {
    const subtle = globalThis.crypto.subtle;
    const path = this.signingPath;
    let raw: string | undefined;
    try {
      raw = readFileSync(path, 'utf8');
    } catch {
      raw = undefined;
    }
    if (raw === undefined) {
      if (!create) throw new VaultError('key');
      let text: string;
      let made: SigningKey;
      try {
        const pair = (await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
        const pkcs8 = Buffer.from(await subtle.exportKey('pkcs8', pair.privateKey));
        const pub = b64url(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)));
        // Held from here as a key that cannot be taken out of memory again.
        made = { privateKey: await subtle.importKey('pkcs8', new Uint8Array(pkcs8), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']), publicKey: pub };
        const blob = await this.protector.wrap(pkcs8);
        pkcs8.fill(0);
        text = JSON.stringify({ v: 1, kind: this.protector.kind, use: 'sign', key: blob.toString('base64'), pub });
      } catch {
        throw new VaultError('key');
      }
      let wrote = false;
      try {
        wrote = writeOnce(path, text);
      } catch {
        throw new VaultError('keyFile');
      }
      if (wrote) return made;
      try {
        raw = readFileSync(path, 'utf8');
      } catch {
        throw new VaultError('keyFile');
      }
    }
    if (process.platform !== 'win32') {
      try {
        if ((statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600);
      } catch {
        throw new VaultError('keyFile');
      }
    }
    let parsed: { v?: unknown; kind?: unknown; use?: unknown; key?: unknown; pub?: unknown };
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      throw new VaultError('keyFile');
    }
    if (parsed.v !== 1 || parsed.use !== 'sign' || parsed.kind !== this.protector.kind || typeof parsed.key !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(parsed.key) || typeof parsed.pub !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(parsed.pub)) throw new VaultError('keyFile');
    let pkcs8: Buffer;
    try {
      pkcs8 = await this.protector.unwrap(Buffer.from(parsed.key, 'base64'));
    } catch {
      throw new VaultError('key');
    }
    try {
      const privateKey = await subtle.importKey('pkcs8', new Uint8Array(pkcs8), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      return { privateKey, publicKey: parsed.pub };
    } catch {
      throw new VaultError('keyFile');
    } finally {
      pkcs8.fill(0);
    }
  }

  /**
   * Starts over (B6, `agent:login -- reset`): every saved login is deleted, then the key file and the signing key
   * file. Nothing can be opened after it; the next save makes a new key. The page must be made again after it.
   */
  reset(): number {
    const all = this.store.logins();
    for (const l of all) this.store.deleteLogin(l.site);
    for (const p of [this.keyPath, this.signingPath]) {
      try {
        unlinkSync(p);
      } catch {
        // not there
      }
    }
    this.key = undefined;
    this.signing = undefined;
    return all.length;
  }

  /** Called with the site name each time a login is saved in this process. */
  onSaved(f: (site: string) => void): () => void {
    this.saved.add(f);
    return () => this.saved.delete(f);
  }

  /** The saved logins, numbered as /logins shows them: sites and user names, never a password. */
  list(): LoginEntry[] {
    return this.store.logins().map((l, i) => ({ n: i + 1, ...l }));
  }

  /** The site names that have a saved login (what the brain's context may show). */
  sites(): string[] {
    return this.store.logins().map((l) => l.site);
  }

  /** True when a login is saved under exactly this site name. */
  has(site: string): boolean {
    const name = siteName(site);
    return !!name && this.store.loginRow(name) !== undefined;
  }

  /** Removes the login saved under this site name. True when there was one. */
  remove(site: string): boolean {
    const name = siteName(site);
    return !!name && this.store.deleteLogin(name);
  }

  /**
   * The one function that hands a password out (law 7): to `type`, the callback that types it into a page, and to
   * nothing else. Resolves to false when no login is saved under that site name. Fails with a VaultError of fixed
   * words when it cannot be opened. What the callback throws is passed on as it is (the caller's own error).
   */
  async use(site: string, type: (user: string, secret: string) => Promise<void>): Promise<boolean> {
    const name = siteName(site);
    const row = name ? this.store.loginRow(name) : undefined;
    if (!name || !row) return false;
    const secret = await this.open(name, row);
    await type(row.user, secret);
    return true;
  }

  /**
   * Sprint 6, milestone 4 (S6-A3, law 7): `texts` with every saved password hidden ("[hidden]"), by the session's
   * hiding rules (src/errand/hide.ts). It hands no password out: it takes text and gives back hidden text. With no
   * login saved, the texts as given. Fails with a VaultError of fixed words when a saved login cannot be opened, so a
   * caller shows nothing rather than text it could not check.
   */
  async hide(texts: readonly string[]): Promise<string[]> {
    const rows = this.store.logins().map((l) => ({ site: l.site, row: this.store.loginRow(l.site) }));
    if (rows.length === 0) return [...texts];
    const secrets: string[] = [];
    for (const r of rows) if (r.row) secrets.push(await this.open(r.site, r.row));
    try {
      return texts.map((t) => hideIn(t, secrets));
    } finally {
      secrets.length = 0;
    }
  }

  /** The password of one saved row, opened. Private: only use() and hide() call it. */
  private async open(name: string, row: { user: string; secret: string }): Promise<string> {
    const key = await this.dataKey(false);
    const m = /^v1:([A-Za-z0-9+/=]+)$/.exec(row.secret);
    if (!m) throw new VaultError('damaged');
    const all = Buffer.from(m[1]!, 'base64');
    if (all.length < 29) throw new VaultError('damaged');
    let secret: string;
    try {
      const d = createDecipheriv('aes-256-gcm', key, all.subarray(0, 12));
      d.setAAD(AAD(name, row.user));
      d.setAuthTag(all.subarray(12, 28));
      secret = Buffer.concat([d.update(all.subarray(28)), d.final()]).toString('utf8');
    } catch {
      throw new VaultError('damaged');
    }
    return secret;
  }
}
