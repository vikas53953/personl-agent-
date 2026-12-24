import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrandRunner } from '../../src/errand/runner.js';

/**
 * Sprint 6, milestone 2: a scripted stand-in for the errand's runner (Claude Code). It is started exactly as the
 * real runner is (ErrandRunner, its arguments, its settings file, its environment), reads its one message, starts
 * the tool server named in its settings file (the app's own hands-mcp.js, told to serve the errand tools) and talks
 * MCP to it over stdin and stdout, as Claude Code does. It then makes the tool calls of its script, one by one.
 * A pre-check only: the proof is tests/real-ai/sprint6-m2.test.ts.
 *
 * A step: { tool, args } (an argument { label: "Book now" } is the number of the thing with that label in the last
 * look), { sleep: ms }, or { exit: true } (ends with closing words and no finish). Everything it saw goes to a log, one JSON per line:
 * first what it was started with, then the tool list, then each call with its answer.
 */
export type FakeStep = { tool: string; args?: Record<string, unknown> } | { sleep: number } | { exit: true };

const SCRIPT = String.raw`
const fs = require('node:fs');
const cp = require('node:child_process');
const [stepsFile, logFile, ...rest] = process.argv.slice(2);
const steps = JSON.parse(fs.readFileSync(stepsFile, 'utf8'));
const log = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\n');
const cfg = JSON.parse(fs.readFileSync(rest[rest.indexOf('--mcp-config') + 1], 'utf8'));
const name = Object.keys(cfg.mcpServers)[0];
const srv = cfg.mcpServers[name];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', async () => {
  const msg = JSON.parse(input.trim());
  log({ start: { argv: rest, cwd: process.cwd(), servers: Object.keys(cfg.mcpServers), serverArgs: srv.args, serverEnv: srv.env, content: msg.message.content, env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS, MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT } } });
  const child = cp.spawn(srv.command, srv.args, { env: { ...process.env, ...srv.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  const waiting = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try { const o = JSON.parse(line); waiting.get(o.id)?.(o); waiting.delete(o.id); } catch {}
    }
  });
  let next = 0;
  const rpc = (method, params) => new Promise((ok) => { const id = ++next; waiting.set(id, ok); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fake', version: '1' } });
  const list = await rpc('tools/list', {});
  log({ tools: list.result.tools.map((t) => t.name) });
  let lastLook = '';
  const numberOf = (label) => {
    for (const line of lastLook.split('\n')) {
      const m = /^\[(\d+)\][^"]*"([^"]*)"/.exec(line);
      if (m && m[2].startsWith(label)) return Number(m[1]);
    }
    return -1;
  };
  for (const st of steps) {
    if (st.sleep) { await sleep(st.sleep); continue; }
    if (st.exit) { log({ exit: true }); console.log(JSON.stringify({ type: 'result', is_error: false, result: 'I could not do it.', usage: { input_tokens: 1, output_tokens: 1 } })); child.kill(); process.exit(0); }
    const args = {};
    for (const [k, v] of Object.entries(st.args || {})) args[k] = v && typeof v === 'object' && 'label' in v ? numberOf(v.label) : v;
    const r = await rpc('tools/call', { name: st.tool, arguments: args });
    const content = (r.result && r.result.content) || [];
    const text = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const image = content.find((c) => c.type === 'image');
    if (st.tool === 'look') lastLook = text;
    log({ tool: st.tool, args, text, image: image ? { mimeType: image.mimeType, bytes: Buffer.from(image.data, 'base64').length } : null });
  }
  console.log(JSON.stringify({ type: 'result', is_error: false, result: 'done', usage: { input_tokens: 1, output_tokens: 1 } }));
  child.kill();
  process.exit(0);
});
`;

export interface LogLine {
  start?: { argv: string[]; cwd: string; servers: string[]; serverArgs: string[]; serverEnv: Record<string, string>; content: { type: string; text?: string }[]; env: Record<string, string | undefined> };
  tools?: string[];
  tool?: string;
  args?: Record<string, unknown>;
  text?: string;
  image?: { mimeType: string; bytes: number } | null;
  exit?: boolean;
}

/** A fake runner: set its script with `script()` before each errand; read what it saw with `log()`. */
export function fakeRunner() {
  const dir = mkdtempSync(join(tmpdir(), 'errand-fake-'));
  const script = join(dir, 'fake-runner.cjs');
  const steps = join(dir, 'steps.json');
  const logFile = join(dir, 'log.jsonl');
  writeFileSync(script, SCRIPT);
  writeFileSync(steps, '[]');
  writeFileSync(logFile, '');
  const runner = new ErrandRunner(undefined, 'low', process.execPath, undefined, [script, steps, logFile]);
  return {
    runner,
    script: (s: FakeStep[]) => {
      writeFileSync(steps, JSON.stringify(s));
      writeFileSync(logFile, '');
    },
    log: (): LogLine[] =>
      readFileSync(logFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as LogLine),
    note: (s: string) => appendFileSync(logFile, `${JSON.stringify({ note: s })}\n`),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}
