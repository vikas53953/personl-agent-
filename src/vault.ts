import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawn } from 'node:child_process';
import type { Store } from './store.js';
import { siteName } from './errand/site.js';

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
} as const;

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
export function dpapiProtector(exe = 'powershell.exe'): Protector {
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
        mkdirSync(dirname(this.keyPath), { recursive: true });
      } catch {
        throw new VaultError('key');
      }
      try {
        // Made once: another process (the console command, the bot) that made it first wins, and its key is read.
        writeFileSync(this.keyPath, text, { flag: 'wx', mode: 0o600 });
        this.key = key;
        return key;
      } catch {
        try {
          raw = readFileSync(this.keyPath, 'utf8');
        } catch {
          throw new VaultError('keyFile');
        }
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
    await type(row.user, secret);
    return true;
  }
}
