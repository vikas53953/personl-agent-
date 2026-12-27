import { createInterface } from 'node:readline';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { handTools, type HandTool } from './hands-tools.js';
import { TELEGRAM_REACTIONS } from '../channels/telegram.js';
import { reminderVoice } from '../feel.js';
import { joinedFrom } from './joined-tools.js';
import { errandTools } from '../errand/runner-tools.js';
import { EXTRAS, type Extra } from '../extras.js';

/**
 * Hands: the tool server Claude Code starts beside the brain (MCP over stdin and stdout).
 * It holds nothing and decides nothing. Each tool call is passed to the app through a private
 * folder (no port is opened anywhere), and the app's answer goes back to the model. This file is run as its own small process: `node dist/src/agent/hands-mcp.js`.
 */

const PROTOCOL = '2024-11-05';

interface Rpc {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: { protocolVersion?: unknown; name?: unknown; arguments?: unknown };
}

/** A picture in an answer (the errand runner's `see`), base64. */
export interface ImageOut {
  data: string;
  mimeType: string;
}

export type Forward = (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean; image?: ImageOut }>;

/**
 * Which tools this server offers. The brain's by default; `errand` for the errand's runner (Sprint 6, S6-E4),
 * which gets the errand tools and nothing else. Chosen by the app in the settings file it writes, never by a model.
 */
export function toolsFor(set: string | undefined): HandTool[] {
  // Sprint 6, milestone 4: "errand-mail" and "jigri" are the same sets with its own mail address in them (read_my_mail
  // for the runner, read_mail's box for the brain). Without them the lists are exactly as before that feature.
  if (set === 'errand' || set === 'errand-mail') return errandTools({ mail: set === 'errand-mail' });
  // HANDS_WITHOUT: the extras that are switched off (src/extras.ts), written by the app like the rest.
  const without = (process.env.HANDS_WITHOUT ?? '').split(',').filter((e): e is Extra => (EXTRAS as readonly string[]).includes(e));
  return handTools([...TELEGRAM_REACTIONS], { jigri: set === 'jigri', poke: process.env.HANDS_POKE === '1', lead: process.env.HANDS_LEAD === '1', reminderVoice: reminderVoice(process.env.HANDS_REMINDER_VOICE), joined: joinedFrom(process.env.HANDS_JOINED), without, apps: process.env.HANDS_APPS === 'only' ? 'only' : process.env.HANDS_APPS === '1', skills: process.env.HANDS_SKILLS === '1' });
}

/** Answers one MCP message. Undefined for a notification, which gets no answer. */
export async function answer(msg: Rpc, forward: Forward, tools: HandTool[] = toolsFor(undefined)): Promise<object | undefined> {
  if (msg.id === undefined || msg.id === null) return undefined;
  const ok = (result: object) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      return ok({
        protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'hands', version: '1.0.0' },
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools });
    case 'tools/call': {
      const name = typeof msg.params?.name === 'string' ? msg.params.name : '';
      const raw = msg.params?.arguments;
      const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      let out: { text: string; isError?: boolean; image?: ImageOut };
      try {
        out = await forward(name, args);
      } catch {
        out = { text: 'The app could not be reached. Tell him this did not work.', isError: true };
      }
      const image = out.image && typeof out.image.data === 'string' && /^image\/(png|jpeg)$/.test(out.image.mimeType) ? [{ type: 'image', data: out.image.data, mimeType: out.image.mimeType }] : [];
      return ok({ content: [...image, { type: 'text', text: out.text }], isError: out.isError === true });
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } };
  }
}

/** How long one tool call may take inside the app (drawing a picture, a web lookup) before the server gives up on it. */
const CALL_MS = 200_000;

/**
 * Passes a call to the app through the private folder: writes `<id>.req`, waits for `<id>.res`.
 * Each call carries `token`, the one this server was started with. The app answers only calls
 * with the token of the process serving the run open now; any other call is dropped unanswered.
 */
export function fileForward(dir: string, token: string, pollMs = 30, limitMs = CALL_MS): Forward {
  return async (name, args) => {
    const id = randomBytes(12).toString('hex');
    const res = join(dir, `${id}.res`);
    writeFileSync(join(dir, `${id}.tmp`), JSON.stringify({ name, args, token }), { mode: 0o600 });
    renameSync(join(dir, `${id}.tmp`), join(dir, `${id}.req`));
    for (const until = Date.now() + limitMs; Date.now() < until; ) {
      await new Promise((r) => setTimeout(r, pollMs));
      if (!existsSync(res)) continue;
      const o = JSON.parse(readFileSync(res, 'utf8')) as { text?: unknown; isError?: unknown; image?: { data?: unknown; mimeType?: unknown } };
      rmSync(res, { force: true });
      const image = o.image && typeof o.image.data === 'string' && typeof o.image.mimeType === 'string' ? { image: { data: o.image.data, mimeType: o.image.mimeType } } : {};
      return { text: typeof o.text === 'string' ? o.text : 'no answer', isError: o.isError === true, ...image };
    }
    return { text: 'The app did not answer in time. Tell him this did not work.', isError: true };
  };
}

export function serve(forward: Forward, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout, tools: HandTool[] = toolsFor(undefined)): void {
  const rl = createInterface({ input });
  rl.on('line', (line) => {
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      return;
    }
    void answer(msg, forward, tools).then((reply) => {
      if (reply) output.write(`${JSON.stringify(reply)}\n`);
    });
  });
}

const dir = process.env.HANDS_DIR ?? '';
if (process.argv[1] && /hands-mcp\.js$/.test(process.argv[1]) && dir) {
  // The errand's runner waits in a tool call while he decides on a card (10 minutes) or sends a code (5): its server waits longer.
  const limit = Number(process.env.HANDS_CALL_MS);
  serve(fileForward(dir, process.env.HANDS_TOKEN ?? '', 30, Number.isFinite(limit) && limit > 0 ? limit : CALL_MS), process.stdin, process.stdout, toolsFor(process.env.HANDS_TOOLS));
  // Claude Code closes this input when it ends, or when it is killed: then nothing is left to answer, and a call still waiting is given up.
  process.stdin.on('end', () => process.exit(0));
}
