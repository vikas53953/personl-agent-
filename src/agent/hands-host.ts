import { timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { back, removeDir, workDir } from '../temp-sweep.js';
import { join } from 'node:path';

/**
 * Hands: where the brain's tool calls arrive inside the app.
 *
 * No port is opened (spec law S-3: nothing in this program listens on the network). The tool
 * server that Claude Code starts beside the brain (hands-mcp.ts) and the app pass each call
 * through a private folder: the server writes `<id>.req`, the app answers with `<id>.res`.
 * The folder is made new at every start, readable by the owner's own account only.
 *
 * A call is carried out only while a turn is open, and only from the one process that serves
 * that turn: each process is started with a token of its own (in its settings file, never on a
 * command line), and the turn is opened with the token of the process that took it. A call with
 * any other token, or none, is dropped unanswered. So a process left over from a stopped turn
 * (one that has not ended yet, or its tool server) can do nothing in the next turn, even on the
 * same folder. Anything written before the turn began is thrown away too.
 */

export type ToolCall = (name: string, args: Record<string, unknown>) => Promise<string>;

/**
 * Sprint 6 (the errand's runner): an answer that also carries a picture, given to the model as an image tool
 * result (`see`). The brain's tools answer with words only, as before.
 */
export interface ToolAnswer {
  text: string;
  image?: { data: string; mimeType: 'image/png' | 'image/jpeg' };
}

/** What a turn's handler may answer: words, or words with a picture. A ToolCall is one. */
export type HostCall = (name: string, args: Record<string, unknown>) => Promise<string | ToolAnswer>;

/** A tool answer that says the call was refused or failed. The model reads it and tells him. */
export class ToolRefused extends Error {}

export const POLL_MS = 30;
const REQ_MAX = 8_000_000;
const NAME = /^[a-z0-9]{8,40}\.req$/;

/** Writes a file so that a reader never sees half of it. */
export function writeWhole(path: string, text: string): void {
  writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export class HandsHost {
  readonly dir = workDir('agent-hands-calls-');
  private handler: HostCall | undefined;
  /** The token of the process serving the open turn. */
  private token: Buffer | undefined;
  private timer: NodeJS.Timeout | undefined;
  private busy = new Set<string>();

  /** One tool call, answered in words for the model. Never throws. */
  async call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean; image?: ToolAnswer['image'] }> {
    const handler = this.handler;
    if (!handler) return { text: 'No message is being answered right now, so nothing was done.', isError: true };
    try {
      const r = await handler(name, args);
      if (typeof r === 'string') return { text: r, isError: false };
      return { text: r.text, isError: false, ...(r.image ? { image: r.image } : {}) };
    } catch (e) {
      // Only a refusal written for the model is passed on. Any other failure is one fixed phrase: no path, no key.
      return { text: e instanceof ToolRefused ? e.message : 'That did not work (an error inside the app). Tell him plainly; do not pretend it worked.', isError: true };
    }
  }

  /**
   * Opens a turn: until end(), tool calls that carry `token` go to this handler. Calls left from
   * before are dropped unanswered, and so is every call with another token. No token: no call is taken.
   */
  begin(handler: HostCall, token: string | undefined): void {
    this.end();
    back(this.dir);
    for (const f of this.list()) this.remove(f);
    this.handler = handler;
    this.token = token ? Buffer.from(token) : undefined;
    this.timer = setInterval(() => this.sweep(), POLL_MS);
    this.timer.unref();
  }

  /** Closes the turn. From here no call is taken, from that process or any other, until the next begin(). */
  end(): void {
    this.handler = undefined;
    this.token = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  stop(): void {
    this.end();
    removeDir(this.dir);
  }

  /** A call from a process served inside this program (sdk-child.ts), with its token: the same rule as for one from the folder. */
  async callFrom(token: string, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean; image?: ToolAnswer['image'] }> {
    if (!this.ours(token)) return { text: 'No message is being answered right now, so nothing was done.', isError: true };
    if (JSON.stringify(args).length > REQ_MAX) return { text: 'That call could not be read.', isError: true };
    return this.call(name, args);
  }

  private list(): string[] {
    try {
      return readdirSync(this.dir);
    } catch {
      back(this.dir); // gone in the middle of a turn: the next call gets through again
      return [];
    }
  }

  private remove(file: string): void {
    try {
      rmSync(join(this.dir, file), { force: true });
    } catch {
      // gone already
    }
  }

  private ours(token: unknown): boolean {
    if (typeof token !== 'string' || !this.token) return false;
    const given = Buffer.from(token);
    return given.length === this.token.length && timingSafeEqual(given, this.token);
  }

  /** Takes every call waiting in the folder. Each is read once, answered once and removed. A call that is not ours is removed unanswered. */
  private sweep(): void {
    for (const f of this.list()) {
      if (!NAME.test(f) || this.busy.has(f)) continue;
      this.busy.add(f);
      const id = f.slice(0, -4);
      let name = '';
      let args: Record<string, unknown> = {};
      let ours = false;
      try {
        const raw = readFileSync(join(this.dir, f), 'utf8');
        const o = JSON.parse(raw) as { name?: unknown; args?: unknown; token?: unknown };
        ours = this.ours(o.token);
        if (raw.length > REQ_MAX) throw new Error('too big');
        name = typeof o.name === 'string' ? o.name : '';
        if (o.args && typeof o.args === 'object' && !Array.isArray(o.args)) args = o.args as Record<string, unknown>;
      } catch {
        name = '';
      }
      this.remove(f);
      if (!ours) {
        // From a process that does not serve this turn (or unreadable, so not shown to be ours): never carried out, never answered.
        this.busy.delete(f);
        continue;
      }
      const done = name ? this.call(name, args) : Promise.resolve({ text: 'That call could not be read.', isError: true });
      void done.then((r) => {
        try {
          writeWhole(join(this.dir, `${id}.res`), JSON.stringify(r));
        } catch {
          // the folder is gone: the agent is stopping
        }
        this.busy.delete(f);
      });
    }
  }
}
