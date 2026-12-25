import { createInterface } from 'node:readline';
import { fileForward, type Forward } from '../agent/hands-mcp.js';

/**
 * Apps: the gate. Claude Code asks this small tool server before every connector call of the
 * app runner ("may this tool run with this input?"). The server decides nothing: it passes the
 * question to the app through a private folder (no port is opened anywhere) and gives the app's
 * answer back. Run as its own process: `node dist/src/apps/gate-mcp.js`.
 */

export const GATE_SERVER = 'gate';
export const GATE_TOOL = 'approve';
export const GATE_TOOL_NAME = `mcp__${GATE_SERVER}__${GATE_TOOL}`;
const PROTOCOL = '2024-11-05';

interface Rpc {
  id?: number | string | null;
  method?: string;
  params?: { protocolVersion?: unknown; name?: unknown; arguments?: unknown };
}

const TOOL = {
  name: GATE_TOOL,
  description: 'Asked by Claude Code itself before a tool runs. Never call it yourself.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
};

export const DENY = (message: string): string => JSON.stringify({ behavior: 'deny', message });

/** Answers one MCP message. Undefined for a notification. Whatever goes wrong, the answer is a no. */
export async function answerGate(msg: Rpc, forward: Forward): Promise<object | undefined> {
  if (msg.id === undefined || msg.id === null) return undefined;
  const ok = (result: object) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      return ok({ protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: GATE_SERVER, version: '1.0.0' } });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: [TOOL] });
    case 'tools/call': {
      const raw = msg.params?.arguments;
      const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      let text: string;
      try {
        const out = msg.params?.name === GATE_TOOL ? await forward(GATE_TOOL, args) : { text: DENY('No such tool.'), isError: true };
        // The app answers with the decision as JSON. Anything else (the app gone, an error) is a no.
        text = out.isError === true || !/^\{"behavior":"(allow|deny)"/.test(out.text) ? DENY('The app could not be asked, so this was not done.') : out.text;
      } catch {
        text = DENY('The app could not be asked, so this was not done.');
      }
      return ok({ content: [{ type: 'text', text }] });
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } };
  }
}

const dir = process.env.GATE_DIR ?? '';
if (process.argv[1] && /gate-mcp\.js$/.test(process.argv[1]) && dir) {
  const forward = fileForward(dir, process.env.GATE_TOKEN ?? '', 30, Number(process.env.GATE_WAIT_MS) || 400_000);
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      return;
    }
    void answerGate(msg, forward).then((reply) => {
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
  });
  process.stdin.on('end', () => process.exit(0));
}
