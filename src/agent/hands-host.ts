import { timingSafeEqual } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { removeDir } from '../temp-sweep.js';
import { tmpdir } from 'node:os';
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
/**
 * A file older than the turn by more than this is left from an earlier one. Never closer: the time on a file runs some milliseconds
 * behind the clock, and a ready process can call within that. What is closer is told apart by its token: a process serves one turn.
 */
const LEFT_MS = 1000;
const NAME = /^[a-z0-9]{8,40}\.req$/;

export class HandsHost {
  readonly dir = mkdtempSync(join(tmpdir(), 'agent-hands-calls-'));
  private handler: HostCall | undefined;
  /** The token of the process serving the open turn. */
  private token: Buffer | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** Counts the turns: what was begun for one turn is never carried out in another. */
  private turn = 0;
  /** When the open turn began. A file written before it is left from an earlier one. */
  private began = 0;
  /** The look into the folder that is going on, if any: never two at once. */
  private looking = false;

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
    this.began = Date.now();
    this.handler = handler;
    this.token = token ? Buffer.from(token) : undefined;
    this.timer = setInterval(() => void this.sweep(), POLL_MS);
    this.timer.unref();
  }

  /** Closes the turn. From here no call is taken, from that process or any other, until the next begin(). */
  end(): void {
    this.turn++;
    this.handler = undefined;
    this.token = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  stop(): void {
    this.end();
    removeDir(this.dir);
  }

  private ours(token: unknown): boolean {
    if (typeof token !== 'string' || !this.token) return false;
    const given = Buffer.from(token);
    return given.length === this.token.length && timingSafeEqual(given, this.token);
  }

  /**
   * Takes every call waiting in the folder. Each is read once, answered once and removed. A call that is not ours is removed unanswered.
   * Off the bot's own thread (JIG-117): on 25 Dec the PC held a small file for 44 s, and a read here would hold the whole bot with it.
   */
  private async sweep(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    const turn = this.turn;
    try {
      for (const f of await readdir(this.dir)) {
        if (turn !== this.turn) return; // the next turn looks for itself
        try {
          await this.take(f, turn);
        } catch {
          // gone already, or it cannot be read now: the next look tries again
        }
      }
    } catch {
      // the folder is gone: the agent is stopping
    } finally {
      this.looking = false;
    }
  }

  private async take(f: string, turn: number): Promise<void> {
    const path = join(this.dir, f);
    if ((await stat(path)).mtimeMs < this.began - LEFT_MS) {
      if (turn === this.turn) await rm(path, { force: true });
      return;
    }
    if (!NAME.test(f)) return;
    const raw = await readFile(path, 'utf8');
    let name = '';
    let args: Record<string, unknown> = {};
    let ours = false;
    try {
      const o = JSON.parse(raw) as { name?: unknown; args?: unknown; token?: unknown };
      ours = this.ours(o.token);
      if (raw.length > REQ_MAX) throw new Error('too big');
      name = typeof o.name === 'string' ? o.name : '';
      if (o.args && typeof o.args === 'object' && !Array.isArray(o.args)) args = o.args as Record<string, unknown>;
    } catch {
      name = '';
    }
    await rm(path, { force: true }); // before it is carried out: a call still in the folder would be carried out again
    // From a process that does not serve this turn (or unreadable, so not shown to be ours), or the turn ended meanwhile: never carried out, never answered.
    if (!ours || turn !== this.turn) return;
    const done = name ? this.call(name, args) : Promise.resolve({ text: 'That call could not be read.', isError: true });
    void done.then(async (r) => {
      const res = join(this.dir, `${f.slice(0, -4)}.res`);
      try {
        // Never half an answer under the name the tool server looks for.
        await writeFile(`${res}.tmp`, JSON.stringify(r), { mode: 0o600 });
        await rename(`${res}.tmp`, res);
      } catch {
        // the folder is gone: the agent is stopping
      }
    });
  }
}
