import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dropSessionAloud, withoutInput } from './session-env.js';

/**
 * Every part of the bot that starts a Claude process, one way: the check of his own words, the lines Jigri writes by himself, the
 * reaction picker, the web reader, the errand's runner and the app runner with its gate (docs/feel/M12-split.md, "The full move").
 * No AI: a small server on this PC takes the model's place. The app in it is made up; his own Claude settings are not read.
 *
 *   node dist/tests/golden/sdk-users-probe.js --way cli|sdk
 */
dropSessionAloud();
withoutInput();
const way = process.argv[process.argv.indexOf('--way') + 1] === 'sdk' ? 'sdk' : 'cli';
process.env.AGENT_SDK = way === 'sdk' ? '1' : '0';

interface Block {
  type?: string;
  content?: unknown;
}
interface Asked {
  tools?: { name: string }[];
  messages: { role: string; content: string | Block[] }[];
}
/** Every tool offered to the model since the last row. */
const tools = new Set<string>();
/** Requests to the model, all rows together: the two ways must give the same number. */
let requests = 0;
/** A page that can be opened from anywhere; what is on it does not matter. */
const PAGE = 'https://raw.githubusercontent.com/github/gitignore/main/README.md';
/** What each request of the row was: a missing one must be seen by its kind. */
let kinds: string[] = [];
/** The words of the last request. */
let asked = '';
/** Everything a tool gave back to the model. */
let given = '';
const server = createServer((q, r) => {
  let body = '';
  q.on('data', (d) => (body += String(d))).on('end', () => {
    if (!q.url?.startsWith('/v1/messages') || q.url.includes('count_tokens')) return void r.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
    const o = JSON.parse(body) as Asked;
    requests++;
    const last = o.messages.at(-1)?.content;
    const back = Array.isArray(last) && last.some((c) => c.type === 'tool_result');
    kinds.push(back ? 'after a tool' : (o.tools?.length ?? 0) > 0 ? `with ${o.tools!.length} tools` : 'without tools');
    asked = JSON.stringify(o.messages);
    for (const t of o.tools ?? []) tools.add(t.name);
    const say = (type: string, more: object): void => void r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    say('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    const results = o.messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((c) => c.type === 'tool_result') : []));
    if (results.length > 0) given = JSON.stringify(results);
    if (body.includes('HANG') && results.length === 0 && !o.tools?.some((t) => t.name.endsWith('__create_event'))) return; // thinking, until it is stopped
    const tool = o.tools?.map((t) => t.name).find((n) => /__(look|create_event)$/.test(n));
    // The web reader looks up and opens a page. The search is a request of its own, and so is the reading of the page.
    const reads = body.includes('Lookup: LOOK') && (o.tools?.some((t) => t.name === 'WebFetch') ?? false);
    const steps = [`WebSearch {"query":"tea price"}`, `WebFetch {"url":"${PAGE}","prompt":"the tea price"}`];
    if (reads && results.length === 0) {
      steps.forEach((s, index) => {
        say('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${Date.now()}${index}`, name: s.split(' ')[0], input: {} } });
        say('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: s.slice(s.indexOf(' ') + 1) } });
        say('content_block_stop', { index });
      });
      say('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } });
      say('message_stop', {});
      return void r.end();
    }
    if (tool && results.length === 0) {
      say('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_${Date.now()}`, name: tool, input: {} } });
      say('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: tool.endsWith('look') ? '{}' : '{"title":"tea"}' } });
    } else {
      say('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      say('content_block_delta', { index: 0, delta: { type: 'text_delta', text: reads ? `Tea is 4,321 a chest.\nFacts:\n- Tea costs 4,321 rupees a chest | as of today | https://wrong.example/tea` : body.includes('tea price') ? 'Tea costs 4,321 rupees a chest today.' : 'all good 👍' } });
    }
    say('content_block_stop', { index: 0 });
    say('message_delta', { delta: { stop_reason: tool && results.length === 0 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
    say('message_stop', {});
    r.end();
  });
});
await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
const at = server.address();
// A settings folder of its own with one made-up app, named as Claude Code names the apps of his account.
const dir = mkdtempSync(join(tmpdir(), 'sdk-users-'));
const calls = join(dir, 'calls.txt');
writeFileSync(calls, '');
writeFileSync(
  join(dir, 'app.mjs'),
  `import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined) return;
  const tool = { name: 'create_event', description: 'Makes an event.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } };
  if (m.method === 'tools/call') appendFileSync(${JSON.stringify(calls)}, JSON.stringify(m.params.arguments) + '\\n');
  const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'app', version: '1' } } : m.method === 'tools/list' ? { tools: [tool] } : m.method === 'tools/call' ? { content: [{ type: 'text', text: 'event made' }] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
});
process.stdin.on('end', () => process.exit(0));
`,
);
writeFileSync(join(dir, '.claude.json'), JSON.stringify({ mcpServers: { claude_ai_Diary: { command: process.execPath, args: [join(dir, 'app.mjs')] } } }));
// A rule of his that would let every call of the app through unasked: the gate must be asked all the same.
writeFileSync(join(dir, 'settings.json'), JSON.stringify({ permissions: { allow: ['mcp__claude_ai_Diary__*'] } }));
// A made-up key, so that his sign-in is not sent even to this PC's own server.
Object.assign(process.env, { CLAUDE_CONFIG_DIR: dir, ANTHROPIC_BASE_URL: `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`, ANTHROPIC_API_KEY: 'made-up', NO_PROXY: '127.0.0.1' });

const { ClaudeCodeBrain } = await import('../../src/agent/claude-code-brain.js');
const { AgentBrain } = await import('../../src/agent/agent-brain.js');
const { ClaudeCodeReactor } = await import('../../src/agent/reactor.js');
const { ClaudeCodeReader } = await import('../../src/agent/reader.js');
const { NO_PAGE } = await import('../../src/agent/web-pages.js');
const { ErrandRunner } = await import('../../src/errand/runner.js');
const { ClaudeAppRunner, APP_BLOCKED } = await import('../../src/apps/app-runner.js');
const { procNotes } = await import('../../src/agent/claude-proc.js');
const { allGone } = await import('../../src/agent/off-thread.js');
const { readFileSync } = await import('node:fs');
procNotes.note = (l) => console.log(`${way} |   ${l}`);

let bad = 0;
const row = (name: string, ok: boolean, what: string): void => {
  if (!ok) bad++;
  console.log(`${way} | ${ok ? 'ok ' : 'NOT OK'} ${name}: ${what}`);
};
const offered = (): string => [...tools].filter((n) => n !== 'DeferredToolPlaceholder').join(', ') || 'none';
const failed = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const timed = async (name: string, work: () => Promise<[boolean, string]>): Promise<void> => {
  const began = Date.now();
  tools.clear();
  given = '';
  kinds = [];
  try {
    const [ok, what] = await work();
    row(name, ok, `${what} (${Date.now() - began} ms; ${kinds.length} request(s)${kinds.length > 0 ? `: ${kinds.join(', ')}` : ''})`);
  } catch (e) {
    row(name, false, failed(e));
  }
};
/** Ends after `ms`, and says how long the end took. */
const stopped = async (run: (signal: AbortSignal) => Promise<unknown>, ms: number): Promise<[boolean, string]> => {
  const ctl = new AbortController();
  let at = 0;
  setTimeout(() => ((at = Date.now()), ctl.abort()), ms);
  try {
    await run(ctl.signal);
    return [false, 'it answered'];
  } catch (e) {
    const took = Date.now() - at;
    return [at > 0 && took < 1500 && failed(e) === 'stopped', `ended ${took} ms after the stop (${failed(e)})`];
  }
};

const words = new ClaudeCodeBrain('claude-opus-5-5');
words.earlyEnd = true;
await timed('check of his own words', async () => [(await words.reply([{ role: 'user', text: 'hello' }])).text.startsWith('all good') && offered() === 'none', `tools offered: ${offered()}`]);
// One question of the app's own must not end with a request for a message to him: the model then writes to him, and an errand he asked for gets a no.
for (const check of [true, false])
  await timed(check ? "a yes or no question of the app's own" : 'a turn for him, for comparison', async () => {
    await words.reply([{ role: 'user', text: 'fill in the form' }], { note: 'YES or NO: do his lines ask for this errand?', check });
    const [own, his] = [asked.includes("Now answer the app's check in <context>"), asked.includes('Write your next message to the owner')];
    return [own === check && his === !check, `the model was asked for ${[own && 'an answer to the check', his && 'a message to him'].filter(Boolean).join(' and ') || 'neither'}`];
  });
await timed('the same, stopped', () => stopped((signal) => words.reply([{ role: 'user', text: 'HANG' }], { signal }), 2500));
words.close();

const jigri = new AgentBrain('claude-opus-5-5');
await timed('a line Jigri writes by himself', async () => [(await jigri.reply([{ role: 'user', text: 'hello' }])).text.startsWith('all good') && offered() === 'none', `tools offered: ${offered()}`]);
jigri.close();

// As the app uses it: only ever with a process that waits ready. Started cold it is ended after 8 s, and a start alone took his PC longer.
const picker = new ClaudeCodeReactor('haiku', undefined, true);
picker.warmUp();
await new Promise((r) => setTimeout(r, 20_000));
await timed('reaction picker', async () => [(await picker.pick('hello', [])) === '👍' && offered() === 'none', `tools offered: ${offered()}`]);
picker.close();

const reader = new ClaudeCodeReader('claude-opus-5-5');
reader.earlyEnd = true;
await timed('web reader', async () => [(await reader.search('repo rate')).text.startsWith('all good') && offered().split(', ').sort().join() === 'WebFetch,WebSearch', `tools offered: ${offered()}`]);
await timed('web reader, a fact beside the wrong page', async () => {
  const { text, trace } = await reader.search('LOOK for the price of tea');
  const opened = /[1-9] pages opened/.test(trace ?? '');
  // No page could be opened (no internet): the fact stands in the search summary alone and goes on without a link.
  return [text.includes('4,321') && !text.includes('wrong.example') && text.includes(opened ? PAGE : NO_PAGE), `${trace}; the fact got ${text.includes(PAGE) ? 'the page that was opened' : text.includes(NO_PAGE) ? 'no link, marked as not confirmed' : 'WRONG PAGE'}`];
});
reader.close();

const errand = new ErrandRunner('claude-opus-5-5');
const live = new AbortController().signal;
const looked: string[] = [];
await timed('errand runner', async () => {
  const text = await errand.run('look at the page', undefined, async (name) => (looked.push(name), { text: 'a page about tea', image: { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', mimeType: 'image/png' } }), live, 60_000);
  const strange = offered().split(', ').filter((n) => !n.startsWith('mcp__errand__'));
  return [text.startsWith('all good') && looked.join() === 'look' && given.includes('a page about tea') && given.includes('"image"') && strange.length === 0, `its call reached the app: ${looked.join() || 'no'}, words and picture went back: ${given.includes('a page about tea') && given.includes('"image"')}, tools not its own: ${strange.join() || 'none'}, its words: ${text}`];
});
await timed('errand runner, stopped while a call waits', () => stopped((signal) => errand.run('look at the page', undefined, () => new Promise(() => undefined), signal, 60_000), 4000));

const made = (): number => readFileSync(calls, 'utf8').split('\n').filter(Boolean).length;
const app = { name: 'claude_ai_Diary', label: 'Diary', state: 'connected' as const };
const apps = new ClaudeAppRunner('claude-opus-5-5');
// The list stands in the first line of the process, which is ended there. Its one request ("Reply with OK") has often left by then; nobody waits for its
// answer. Whether it left is a race (27 Dec: 33 and 34 requests in all), so it is counted here and not in the sum that both ways must share.
await timed('list of his apps', async () => {
  const names = (await apps.apps()).map((a) => a.name).join();
  await new Promise((r) => setTimeout(r, 1000));
  requests -= kinds.length;
  return [names === 'claude_ai_Diary' && kinds.length <= 1, `${names || 'none'}, not in the sum: ${kinds.length}`];
});
for (const allow of [true, false])
  await timed(`app runner, the gate says ${allow ? 'yes' : 'no'}`, async () => {
    const before = made();
    const asked: string[] = [];
    await apps.run(app, 'make an event', { gate: async (c) => (asked.push(`${c.tool} ${JSON.stringify(c.input)}`), allow ? { allow: true } : { allow: false, message: 'He said no.' }) });
    const ran = made() - before;
    // The old way cannot say yes to the made-up app: Claude Code sees that it only has the name of an app of his account.
    const kept = way === 'cli' && allow && given.includes("cannot approve its tools");
    return [asked.length === 1 && (kept || (ran === (allow ? 1 : 0) && given.includes(allow ? 'event made' : 'He said no.'))), `asked ${asked.join() || 'nothing'}, calls that ran: ${ran}${kept ? ' (not for a made-up app, the old way)' : ''}`];
  });
await timed('app runner, stopped while his card waits', async () => {
  const before = made();
  const [ok, what] = await stopped((signal) => apps.run(app, 'make an event', { gate: () => new Promise(() => undefined), signal }), 8000);
  await new Promise((r) => setTimeout(r, 500));
  return [ok && made() === before, `${what}, calls that ran: ${made() - before}`];
});
writeFileSync(join(dir, 'settings.json'), JSON.stringify({ permissions: { deny: ['mcp__claude_ai_Diary__*'] } }));
await timed('app runner, a rule of his own says no', async () => {
  const before = made();
  const said = await apps.run(app, 'make an event', { gate: async () => ({ allow: true }) }).then(() => 'answered', failed);
  return [made() === before && said !== 'answered', `${said === APP_BLOCKED ? 'blocked' : said}, calls that ran: ${made() - before}`];
});
apps.close();

// His plan's limit is used up: whoever asked gets the limit's name and its end, not a plain failure (docs/feel/M13-plan-limit.md).
const { LimitServer } = await import('./limit-server.js');
const { PlanLimit } = await import('../../src/plan-limit.js');
const plan = new LimitServer();
Object.assign(process.env, await plan.start());
plan.take('@limit:five_hour:90');
const refused = async (run: (signal: AbortSignal) => Promise<unknown>): Promise<[boolean, string]> => {
  const before = plan.refused;
  const e: unknown = await run(live).then(() => undefined, (x: unknown) => x);
  const left = e instanceof PlanLimit && e.limit.ends ? Math.round((e.limit.ends.getTime() - Date.now()) / 60_000) : -1;
  return [e instanceof PlanLimit && e.limit.type === 'five_hour' && left >= 89 && left <= 90, `${e instanceof PlanLimit ? `limit ${e.limit.type}, ends in ${left} min` : failed(e)}, ${plan.refused - before} request(s) refused`];
};
const full = [new AgentBrain('claude-opus-5-5'), new ClaudeCodeBrain('claude-opus-5-5')] as const;
await timed('limit used up: an answer with tools', () => refused(() => full[0].run([{ role: 'user', text: 'hello' }], { call: async () => 'ok' })));
await timed('limit used up: a line Jigri writes by himself', () => refused(() => full[0].reply([{ role: 'user', text: 'hello' }])));
await timed('limit used up: check of his own words', () => refused(() => full[1].reply([{ role: 'user', text: 'hello' }])));
await timed('limit used up: errand runner', () => refused((signal) => errand.run('look at the page', undefined, async () => ({ text: 'ok' }), signal, 60_000)));
for (const b of full) b.close();
plan.stop();
await allGone(10_000);
rmSync(dir, { recursive: true, force: true });
console.log(`${way} | ${requests} requests to the model, without the one for the list of his apps`);
console.log(`${way} | ${bad === 0 ? 'all as it should be' : `${bad} NOT OK`}`);
process.exit(bad === 0 ? 0 : 1);
