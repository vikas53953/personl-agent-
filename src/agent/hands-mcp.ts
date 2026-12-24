import { createInterface } from 'node:readline';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { handTools } from './hands-tools.js';
import { TELEGRAM_REACTIONS } from '../channels/telegram.js';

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

export type Forward = (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;

/** Answers one MCP message. Undefined for a notification, which gets no answer. */
export async function answer(msg: Rpc, forward: Forward): Promise<object | undefined> {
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
      return ok({ tools: handTools([...TELEGRAM_REACTIONS], process.env.HANDS_POKE === '1', process.env.HANDS_LEAD === '1', process.env.HANDS_APPS === 'only' ? 'only' : process.env.HANDS_APPS === '1', process.env.HANDS_SKILLS === '1') });
    case 'tools/call': {
      const name = typeof msg.params?.name === 'string' ? msg.params.name : '';
      const raw = msg.params?.arguments;
      const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      let out: { text: string; isError?: boolean };
      try {
        out = await forward(name, args);
      } catch {
        out = { text: 'The app could not be reached. Tell him this did not work.', isError: true };
      }
      return ok({ content: [{ type: 'text', text: out.text }], isError: out.isError === true });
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
      const o = JSON.parse(readFileSync(res, 'utf8')) as { text?: unknown; isError?: unknown };
      rmSync(res, { force: true });
      return { text: typeof o.text === 'string' ? o.text : 'no answer', isError: o.isError === true };
    }
    return { text: 'The app did not answer in time. Tell him this did not work.', isError: true };
  };
}

export function serve(forward: Forward, input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): void {
  const rl = createInterface({ input });
  rl.on('line', (line) => {
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      return;
    }
    void answer(msg, forward).then((reply) => {
      if (reply) output.write(`${JSON.stringify(reply)}\n`);
    });
  });
}

const dir = process.env.HANDS_DIR ?? '';
if (process.argv[1] && /hands-mcp\.js$/.test(process.argv[1]) && dir) {
  serve(fileForward(dir, process.env.HANDS_TOKEN ?? ''));
  // Claude Code closes this input when it ends, or when it is killed: then nothing is left to answer, and a call still waiting is given up.
  process.stdin.on('end', () => process.exit(0));
}
