import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
 * A call is carried out only while a turn is open. Anything written before the turn began is
 * thrown away, so a process left over from a stopped turn can do nothing.
 */

export type ToolCall = (name: string, args: Record<string, unknown>) => Promise<string>;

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
  readonly dir = mkdtempSync(join(tmpdir(), 'agent-hands-calls-'));
  private handler: ToolCall | undefined;
  private timer: NodeJS.Timeout | undefined;
  private busy = new Set<string>();

  /** One tool call, answered in words for the model. Never throws. */
  async call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const handler = this.handler;
    if (!handler) return { text: 'No message is being answered right now, so nothing was done.', isError: true };
    try {
      return { text: await handler(name, args), isError: false };
    } catch (e) {
      // Only a refusal written for the model is passed on. Any other failure is one fixed phrase: no path, no key.
      return { text: e instanceof ToolRefused ? e.message : 'That did not work (an error inside the app). Tell him plainly; do not pretend it worked.', isError: true };
    }
  }

  /** Opens a turn: until end(), tool calls go to this handler. Calls left from before are dropped unanswered. */
  begin(handler: ToolCall): void {
    this.end();
    for (const f of this.list()) this.remove(f);
    this.handler = handler;
    this.timer = setInterval(() => this.sweep(), POLL_MS);
    this.timer.unref();
  }

  end(): void {
    this.handler = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  stop(): void {
    this.end();
    try {
      rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // the system cleans its temp folder
    }
  }

  private list(): string[] {
    try {
      return readdirSync(this.dir);
    } catch {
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

  /** Takes every call waiting in the folder. Each is read once, answered once and removed. */
  private sweep(): void {
    for (const f of this.list()) {
      if (!NAME.test(f) || this.busy.has(f)) continue;
      this.busy.add(f);
      const id = f.slice(0, -4);
      let name = '';
      let args: Record<string, unknown> = {};
      try {
        const raw = readFileSync(join(this.dir, f), 'utf8');
        if (raw.length > REQ_MAX) throw new Error('too big');
        const o = JSON.parse(raw) as { name?: unknown; args?: unknown };
        name = typeof o.name === 'string' ? o.name : '';
        if (o.args && typeof o.args === 'object' && !Array.isArray(o.args)) args = o.args as Record<string, unknown>;
      } catch {
        name = '';
      }
      this.remove(f);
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
