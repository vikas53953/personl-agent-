import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataPaths, loadEnv } from '../config.js';
import { Store } from '../store.js';
import { Vault, VaultError, VAULT_ERROR } from '../vault.js';
import { siteName } from '../errand/site.js';
import { buildPage } from '../vault-page.js';
import { holdsPassword } from '../logins.js';

/**
 * Sprint 6, milestone 3 (S6-V3): saved logins typed at the PC, with no page published.
 *
 *   npm run agent:login -- add irctc.co.in    asks for the user name and the password (the password is not shown)
 *   npm run agent:login -- list               the saved sites and user names, numbered; never a password
 *   npm run agent:login -- remove 2           removes one (by its number, or by its site)
 *   npm run agent:login -- page [out-file]    writes his own copy of the secure page (S6-V2), with the public half
 *                                             of the signing key in it, for him to publish
 *   npm run agent:login -- reset              after a typed yes: deletes the key files and every saved login (B6)
 *
 * The password is read only from a console that can hide it; piped input only with --stdin.
 * It runs the built file and never builds (the bot may be running from the same dist): run npm run build first.
 *
 * Works while the bot runs: both use the same database file (SQLite waits for the other writer) and the same key
 * file. Never prints a password; its errors are fixed words.
 */

export interface Io {
  input: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown };
  output: NodeJS.WritableStream;
}

/**
 * Reads lines one by one from the console (or piped input), keeping what came beyond the line asked for.
 * `hidden`: nothing typed is echoed (the console in raw mode; piped input is never echoed anyway).
 * A line is undefined on Ctrl+C or at the end of the input.
 */
export function lineReader(io: Io): (prompt: string, hidden: boolean) => Promise<string | undefined> {
  let rest = '';
  let ended = false;
  return (prompt, hidden) =>
    new Promise((resolve) => {
      io.output.write(prompt);
      const raw = hidden && io.input.isTTY === true && typeof io.input.setRawMode === 'function';
      if (raw) io.input.setRawMode!(true);
      let line = '';
      const done = (v: string | undefined) => {
        io.input.removeListener('data', onData);
        io.input.removeListener('end', onEnd);
        if (raw) io.input.setRawMode!(false);
        io.input.pause();
        if (hidden) io.output.write('\n');
        resolve(v);
      };
      const take = (text: string): boolean => {
        const chars = [...text];
        for (let i = 0; i < chars.length; i++) {
          const ch = chars[i]!;
          if (raw && ch === '\u001b') {
            // B11: an arrow key, Delete, Home and the like come as escape sequences in raw mode: taken as nothing.
            const next = chars[i + 1];
            if (next === '[' || next === 'O') {
              i += 2;
              while (i < chars.length && !/[@-~]/.test(chars[i]!)) i++;
            } else if (next !== undefined) i++;
            continue;
          }
          if (raw && ch < ' ' && ch !== '\r' && ch !== '\n' && ch !== '\u0003' && ch !== '\b') continue;
          if (ch === '\u0003') {
            rest = '';
            done(undefined);
            return true;
          }
          if (ch === '\r' || ch === '\n') {
            if (ch === '\r' && chars[i + 1] === '\n') i++;
            rest = chars.slice(i + 1).join('');
            done(line);
            return true;
          }
          if (ch === '\u007f' || ch === '\b') line = [...line].slice(0, -1).join('');
          else line += ch;
        }
        return false;
      };
      const onData = (chunk: Buffer | string) => void take(String(chunk));
      const onEnd = () => {
        ended = true;
        done(line.length ? line : undefined);
      };
      const before = rest;
      rest = '';
      if (take(before)) return;
      if (ended) return done(line.length ? line : undefined);
      io.input.on('data', onData);
      io.input.on('end', onEnd);
      io.input.resume();
    });
}

const USAGE = [
  'Saved logins, typed at this PC (run npm run build once first):',
  '  npm run agent:login -- add irctc.co.in',
  '  npm run agent:login -- list',
  '  npm run agent:login -- remove 2',
  '  npm run agent:login -- page [out-file]',
  '  npm run agent:login -- reset',
].join('\n');

/** The template of the secure page, from the built file's place (dist/src/tools) or the sources' (src/tools). */
export function templatePath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const up of ['../../../docs/vault/index.html', '../../docs/vault/index.html']) {
    const p = resolve(here, up);
    try {
      readFileSync(p, 'utf8');
      return p;
    } catch {
      // the next
    }
  }
  return resolve(here, '../../../docs/vault/index.html');
}

/** The file `page` writes when none is given. */
export const PAGE_OUT = join('jigri-vault-page', 'index.html');

/** Runs one command. Returns the exit code. */
export async function run(args: string[], vault: Vault, io: Io, opts: { template?: string } = {}): Promise<number> {
  const say = (t: string) => io.output.write(`${t}\n`);
  const stdin = args.includes('--stdin');
  const [cmd = '', ...rest] = args.filter((a) => a !== '--stdin');
  if (cmd === 'page') {
    // S6-V2 (A8): his own copy of the page, carrying the public half of the signing key that stays on this PC.
    let key;
    try {
      key = await vault.signingKey(true);
    } catch (e) {
      say(`No page was written: ${e instanceof VaultError ? e.message : 'the signing key could not be made'}.`);
      return 1;
    }
    let html: string;
    try {
      html = buildPage(readFileSync(opts.template ?? templatePath(), 'utf8'), key.publicKey);
    } catch {
      say('No page was written: the template docs/vault/index.html could not be read.');
      return 1;
    }
    const out = resolve(rest.join(' ').trim() || PAGE_OUT);
    try {
      mkdirSync(dirname(out), { recursive: true });
      // Bytes as built (LF only), never text a platform could change on the way.
      writeFileSync(out, Buffer.from(html, 'utf8'));
    } catch {
      say('No page was written: that file could not be written.');
      return 1;
    }
    say(`Wrote your own copy of the secure page: ${out}`);
    say('Publish it as index.html of your page repository (docs/SETUP-VAULT.md), then set AGENT_VAULT_PAGE to its address and restart the agent.');
    return 0;
  }
  if (cmd === 'reset') {
    say('This deletes every saved login and the key files on this PC. The page must be made and published again after it.');
    const yes = await lineReader(io)('Type yes to go on: ', false);
    if ((yes ?? '').trim().toLowerCase() !== 'yes') {
      say('Nothing was deleted.');
      return 1;
    }
    const n = vault.reset();
    say(`Deleted ${n} saved login${n === 1 ? '' : 's'} and the key files. Save the logins again, and run npm run agent:login -- page again.`);
    return 0;
  }
  if (cmd === 'list') {
    const all = vault.list();
    if (!all.length) say('No logins are saved.');
    for (const l of all) say(`${l.n}. ${l.site}, user ${l.user}`);
    return 0;
  }
  if (cmd === 'remove') {
    const key = rest.join(' ').trim();
    const n = Number(key);
    const entry = Number.isInteger(n) && n > 0 ? vault.list()[n - 1] : vault.list().find((l) => l.site === siteName(key));
    if (!entry) {
      say('There is no saved login with that number or site. See: npm run agent:login -- list');
      return 1;
    }
    vault.remove(entry.site);
    say(`Removed the saved login for ${entry.site}.`);
    return 0;
  }
  if (cmd === 'add') {
    const site = siteName(rest.join(' ').trim());
    if (!site) {
      say('Give the site as in its address, for example: npm run agent:login -- add irctc.co.in');
      return 1;
    }
    // The password is read only where it cannot be seen: a console that can hide it, or input piped on purpose.
    const canHide = io.input.isTTY === true && typeof io.input.setRawMode === 'function';
    if (!canHide && !stdin) {
      say('Nothing was saved: this is not a console that can hide the password. Run it in a console window, or pipe the user name and the password (twice) with --stdin.');
      return 1;
    }
    if (vault.has(site)) say(`A login is saved for ${site}; the new one replaces it.`);
    say(`Login for ${site}. The password is not shown while you type.`);
    const readLine = lineReader(io);
    const user = await readLine('User name or email: ', false);
    if (user === undefined || !user.trim()) {
      say('Nothing was saved.');
      return 1;
    }
    const pass = await readLine('Password: ', true);
    if (pass === undefined || !pass) {
      say('Nothing was saved.');
      return 1;
    }
    const again = await readLine('The password again: ', true);
    if (again !== pass) {
      say('The two passwords differ. Nothing was saved.');
      return 1;
    }
    if (holdsPassword(user, pass)) {
      say(`Nothing was saved: ${VAULT_ERROR.same}.`);
      return 1;
    }
    try {
      const name = await vault.save(site, user.trim(), pass);
      say(`Saved the login for ${name}. Jigri can use it on that site. It cannot show it to you or to anyone.`);
      return 0;
    } catch (e) {
      say(`Nothing was saved: ${e instanceof VaultError ? e.message : 'the login could not be kept'}.`);
      return 1;
    }
  }
  say(USAGE);
  return cmd ? 1 : 0;
}

// Only when run as a program, never when a test imports it.
if (process.argv[1]?.replace(/\\/g, '/').endsWith('/tools/login.js')) {
  loadEnv();
  const paths = dataPaths();
  const store = new Store(paths.dbPath);
  try {
    process.exitCode = await run(process.argv.slice(2), new Vault(store, join(paths.dataDir, 'vault.key')), { input: process.stdin, output: process.stdout });
  } finally {
    store.close();
  }
}
