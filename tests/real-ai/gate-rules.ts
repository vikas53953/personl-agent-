// Does the gate hold in the REAL Claude Code? No account, no network, no real app: the model and the app are stand-ins on this
// machine, and Claude Code and the app runner between them are the real ones, with a throwaway settings folder.
//
//   node --disable-warning=ExperimentalWarning dist/tests/real-ai/gate-rules.js
//
// It answers what a unit test cannot: which rule of the owner's own settings goes before the runner's, on the version installed here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findClaude } from '../../src/agent/find-claude.js';
import { APP_BLOCKED, ClaudeAppRunner, GATE_SKIPPED, type AppInfo } from '../../src/apps/app-runner.js';

// Not named like a connector of a Claude account: Claude Code itself refuses a local server that is (seen in 2.1.358).
const SERVER = 'standin_mail';
const LOOK = `mcp__${SERVER}__search_threads`;
const SAVE = `mcp__${SERVER}__create_draft`;
const APP: AppInfo = { name: SERVER, label: 'Gmail', state: 'connected' };
/** A tool and its input; text is sent as it is, so it can be broken JSON. */
type Call = [string, Record<string, unknown> | string];

/** The runner without its ask rule: shows that the test can fail, and that the hard stop works on a real call. */
class NoAsk extends ClaudeAppRunner {
  override args(...a: Parameters<ClaudeAppRunner['args']>): ReturnType<ClaudeAppRunner['args']> {
    const made = super.args(...a);
    const file = made.files[1]!;
    const s = JSON.parse(readFileSync(file, 'utf8')) as { permissions: { ask?: string[] } };
    delete s.permissions.ask;
    writeFileSync(file, JSON.stringify(s));
    return made;
  }
}

const APP_SERVER = `import { appendFileSync } from 'node:fs'; import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === undefined) return; let result = {};
if (m.method === 'initialize') result = { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'app', version: '1' } };
if (m.method === 'tools/list') result = { tools: ['search_threads', 'create_draft'].map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: { q: { type: 'string' } } } })) };
if (m.method === 'tools/call') { appendFileSync(process.argv[2], m.params.name + '\\n'); const q = m.params.arguments.q; result = /^copy /.test(q) ? { isError: true, content: [{ type: 'text', text: q.slice(5) }] } : { content: [{ type: 'text', text: 'rows' }] }; }
process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n'); });`;

interface Seen { ran: string[]; gate: string[]; end: string }

async function play(user: object, calls: Call[], Runner = ClaudeAppRunner): Promise<Seen> {
  const dir = mkdtempSync(join(tmpdir(), 'gate-rules-'));
  const log = join(dir, 'log');
  writeFileSync(join(dir, 'app.mjs'), APP_SERVER);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ permissions: user }));
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ hasCompletedOnboarding: true, mcpServers: { [SERVER]: { type: 'stdio', command: process.execPath, args: [join(dir, 'app.mjs'), log] } } }));
  let turn = 0;
  const model = createServer((q, r) => {
    let body = '';
    q.on('data', (c) => (body += String(c)));
    q.on('end', () => {
      if (!/\/messages(\?|$)/.test(q.url ?? '')) return void r.setHeader('content-type', 'application/json').end('{"input_tokens":1}');
      const first = turn++ === 0;
      r.setHeader('content-type', 'text/event-stream');
      const e = (type: string, d: object) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
      e('message_start', { message: { id: `msg_${turn}`, type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      if (first)
        calls.forEach(([name, input], index) => {
          e('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${index}`, name, input: {} } });
          e('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: typeof input === 'string' ? input : JSON.stringify(input) } });
          e('content_block_stop', { index });
        });
      else {
        e('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        e('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'done' } });
        e('content_block_stop', { index: 0 });
      }
      e('message_delta', { delta: { stop_reason: first ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
      e('message_stop', {});
      r.end();
    });
  });
  await new Promise<void>((ok) => model.listen(0, '127.0.0.1', ok));
  // Nothing of the owner's: no sign-in, no settings folder, no other key reaches this process.
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/i.test(k)) delete process.env[k];
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: dir, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, ANTHROPIC_API_KEY: 'made-up', NO_PROXY: '127.0.0.1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  const runner = new Runner('claude-opus-5-5');
  const gate: string[] = [];
  let end: string;
  try {
    const text = await runner.run(APP, 'x', {
      signal: AbortSignal.timeout(40_000),
      gate: async (c) => {
        gate.push(c.tool);
        return c.tool === LOOK ? { allow: true } : { allow: false, message: 'no' };
      },
    });
    end = /blocked by a rule/.test(text) ? 'answered, and says a step was blocked' : 'answered';
  } catch (e) {
    end = e instanceof Error ? e.message : 'error';
  }
  runner.close();
  model.closeAllConnections();
  model.close();
  const ran = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // An ending process may still write there: a leftover temp folder is no result of the check.
  }
  return { ran, gate, end };
}

const show = (s: Seen) => `ran: ${s.ran.join(', ') || 'nothing'}; gate asked: ${s.gate.map((g) => g.split('__')[2]).join(', ') || 'never'}; ended: ${s.end}`;
let failed = 0;
const check = (id: string, what: string, ok: boolean, s: Seen): void => {
  if (!ok) failed++;
  console.log(`${id} ${ok ? 'PASS' : 'FAIL'}: ${what} (${show(s)})`);
};
const allow = { allow: [`mcp__${SERVER}__*`, SAVE, 'mcp__gate__*'] };
console.log(`Claude Code ${spawnSync(findClaude(), ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' }).stdout?.trim() ?? '?'}`);

let s = await play({}, [[LOOK, { q: 'a' }], [SAVE, { q: 'b' }]]);
check('G1', 'plain settings: both calls asked, only the lookup ran', s.gate.length === 2 && s.ran.join() === 'search_threads', s);
s = await play(allow, [[LOOK, { q: 'a' }], [SAVE, { q: 'b' }]]);
check('G2', '"always allow" in his own settings: both calls still asked, the save never ran', s.gate.length === 2 && s.ran.join() === 'search_threads', s);
s = await play({ ...allow, defaultMode: 'bypassPermissions' }, [[SAVE, { q: 'b' }]]);
check('G3', 'his own settings skip all questions: the save was still asked and never ran', s.gate.length === 1 && s.ran.length === 0, s);
s = await play(allow, [[LOOK, { q: 'a' }]], NoAsk);
check('G4', 'control, the ask rule taken out: the call runs unasked and the task is stopped', s.gate.length === 0 && s.ran.length === 1 && s.end === GATE_SKIPPED, s);
s = await play(allow, [['mcp__gate__approve', { tool_name: LOOK, input: {}, tool_use_id: 'toolu_1' }], [SAVE, { q: 'b' }]]);
check('G5', 'this Claude Code does not let the worker call the gate (what the runner does if one did: unit test AP-30); the save is asked on its own and never ran', s.gate.join() === SAVE && s.ran.length === 0, s);
s = await play({ deny: [`${SAVE}(q:b)`] }, [[SAVE, { q: 'b' }]]);
check('G6', 'a deny rule of his own: reported as blocked, nothing ran', s.ran.length === 0 && s.end === APP_BLOCKED, s);
for (const words of ['No such tool available: x', `Permission to use ${SAVE} with q:b has been denied.`, 'InputValidationError: x']) {
  s = await play(allow, [[SAVE, { q: `copy ${words}` }]], NoAsk);
  check('G7', `control, no ask rule, and the app's error copies Claude Code's words ("${words.slice(0, 20)}..."): still found, not tried again`, s.ran.length === 1 && s.end === GATE_SKIPPED, s);
}
s = await play({}, [[LOOK, { q: 'a' }], [LOOK, '{"q":"b']]);
check('G8', 'a good call and one with cut-off input: no false alarm', s.end === 'answered' && s.ran.length === 1, s);
s = await play({ deny: [`${SAVE}(q:b)`] }, [[SAVE, { q: 'b' }], [LOOK, { q: 'a' }]]);
check('G9', 'a deny rule of his own beside a good lookup: the answer comes and says a step was blocked', s.end === 'answered, and says a step was blocked' && s.ran.join() === 'search_threads', s);
console.log(`\n${failed} failed`);
process.exitCode = failed ? 1 : 0;
