import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { dropSessionAloud, withoutInput } from './session-env.js';

/**
 * One brain, one way: how it starts, writes live and stops, and what the model is sent (docs/feel/M12-split.md, step 3).
 * No Telegram and no bot's folder is touched, and nothing of his is printed.
 *
 *   node dist/tests/golden/sdk-probe.js --way cli|sdk             5 short questions to the real model, on his plan
 *   node dist/tests/golden/sdk-probe.js --way cli|sdk --stand-in  no AI: a small server on this PC takes the model's place and
 *                                                                 the request itself is looked at (tools offered, his CLAUDE.md),
 *                                                                 and a brain that lost its tools must be found out
 */
dropSessionAloud();
withoutInput();
const way = process.argv[process.argv.indexOf('--way') + 1] === 'sdk' ? 'sdk' : 'cli';
const standIn = process.argv.includes('--stand-in');
process.env.AGENT_SDK = way === 'sdk' ? '1' : '0';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Asked {
  tools?: { name: string }[];
  messages?: { content: unknown }[];
}
const asked: Asked[] = [];
let raw = '';
if (standIn) {
  const server = createServer((q, r) => {
    let body = '';
    q.on('data', (d) => (body += String(d))).on('end', () => {
      if (!q.url?.startsWith('/v1/messages') || q.url.includes('count_tokens')) return void r.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
      raw += body;
      asked.push(JSON.parse(body) as Asked);
      const say = (type: string, more: object): void => void r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
      r.writeHead(200, { 'content-type': 'text/event-stream' });
      say('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      if (body.includes('COUNT')) return; // still thinking, until it is stopped
      // The model leaves our prefix out of the tool's name, as on his PC on 27 Dec, and then says that its look-up is down.
      const lost = body.includes('LOST');
      if (lost && !body.includes('"tool_result"')) {
        say('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name: 'web_search', input: {} } });
        say('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"queries":["tea"]}' } });
        say('content_block_stop', { index: 0 });
        say('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } });
        say('message_stop', {});
        return void r.end();
      }
      say('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      say('content_block_delta', { index: 0, delta: { type: 'text_delta', text: lost ? "my lookup's down" : 'ok' } });
      say('content_block_stop', { index: 0 });
      say('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
      say('message_stop', {});
      r.end();
    });
  });
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  const at = server.address();
  // A made-up key, so that his sign-in is not sent even to this PC's own server.
  Object.assign(process.env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`, ANTHROPIC_API_KEY: 'made-up', NO_PROXY: '127.0.0.1' });
}

const { AgentBrain } = await import('../../src/agent/agent-brain.js');
const { allGone } = await import('../../src/agent/off-thread.js');
const brain = new AgentBrain(process.env.AGENT_MODEL?.trim() || 'claude-opus-5-5', 'low', undefined, true);
brain.poke = true;
brain.earlyEnd = true;
brain.timing = (l) => console.log(`${way} | ${l}`);

let called = 0;
const ask = async (name: string, text: string, stopAfter?: number): Promise<void> => {
  const ctl = new AbortController();
  const began = Date.now();
  let first: number | undefined;
  let pieces = 0;
  let stoppedAt = 0;
  if (stopAfter !== undefined) setTimeout(() => ((stoppedAt = Date.now()), ctl.abort()), stopAfter);
  try {
    const r = await brain.run([{ role: 'user', text }], {
      call: async () => (called++, 'He said on 3 December that he takes his tea with ginger.'),
      onText: (s) => {
        if (s === '') return;
        first ??= Date.now() - began;
        pieces++;
      },
      signal: ctl.signal,
    });
    console.log(`${way} | ${name}: first words after ${first ?? -1} ms, whole after ${Date.now() - began} ms, ${pieces} pieces, ${r.text.length} chars, ${called} tool call(s) so far`);
  } catch (e) {
    console.log(`${way} | ${name}: ended ${stoppedAt ? `${Date.now() - stoppedAt} ms after the stop` : `after ${Date.now() - began} ms`} (${e instanceof Error ? e.message : 'error'}), ${pieces} pieces before it`);
  }
};

await ask('cold', 'hello');
brain.warmUp();
await sleep(standIn ? 4000 : 60_000); // a waiting process gets its slow start behind it
await ask('ready process', 'hello again');
if (!standIn) {
  await sleep(60_000);
  await ask('with a tool', 'how do i take my tea? look it up in what i told you');
  await sleep(60_000);
  await ask('live writing', 'explain in about 150 words how a firewall cluster fails over');
}
await sleep(standIn ? 3000 : 60_000);
await ask('stopped', 'COUNT from 1 to 400, one number per line', standIn ? 1000 : 8000);
const closing = Date.now();
brain.close();
await allGone(10_000);
console.log(`${way} | every process gone ${Date.now() - closing} ms after closing`);

if (standIn) {
  // Both ways must give the same number: every request more is his plan's usage for nothing.
  console.log(`${way} | requests to the model: ${asked.length} for 3 messages`);
  const names = new Set(asked.flatMap((a) => (a.tools ?? []).map((t) => t.name)));
  const strange = [...names].filter((n) => !n.startsWith('mcp__hands__'));
  console.log(`${way} | tools offered: ${names.size}, not Jigri's: ${strange.join(', ') || 'none'}`);
  const file = join(homedir(), '.claude', 'CLAUDE.md');
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l.length > 20) : [];
  const sent = lines.filter((l) => raw.includes(JSON.stringify(l).slice(1, -1))).length;
  console.log(`${way} | lines of his own CLAUDE.md that were sent: ${sent} of ${lines.length}`);

  // The two checks for a brain that lost its tools: such an answer is not taken, and the app asks once more.
  const { AgentBrain: Brain, LOST_CALL, NO_TOOLS } = await import('../../src/agent/agent-brain.js');
  const found = async (name: string, text: string, want: string, without = false): Promise<void> => {
    // Without tools: the helper that serves them cannot start, or (SDK) the server inside this program has none to offer.
    const b = new Brain('claude-opus-5-5', 'low', undefined, false, without ? join(homedir(), 'no-such-server.js') : undefined);
    if (without) Object.assign(b, { tools: () => [] });
    b.earlyEnd = true;
    b.timing = (l) => console.log(`${way} | ${l}`);
    const before = asked.length;
    const got = await b.run([{ role: 'user', text }], { call: async () => 'ok' }).then((r) => `taken: ${r.text}`, (e: Error) => e.message);
    console.log(`${way} | ${name}: ${got === want ? 'ok' : 'WRONG'} (${got}), ${asked.length - before} request(s)`);
    b.close();
  };
  await found('a call to a tool that is not there', 'LOST: what is in the news?', LOST_CALL);
  await found('a brain with all its tools', 'hello', 'taken: ok');
  await found('a process without tools', 'hello', NO_TOOLS, true);

  // Style D: its own words, and the line that names the language of his newest message, reach the model.
  const had = process.env.AGENT_STYLE;
  process.env.AGENT_STYLE = 'd';
  const d = new Brain('claude-opus-5-5', 'low', undefined, false);
  if (had === undefined) delete process.env.AGENT_STYLE;
  else process.env.AGENT_STYLE = had;
  await d.run([{ role: 'user', text: 'policy kaise match hoti hai' }, { role: 'user', text: 'and in check point, same thing?' }], { call: async () => 'ok' });
  d.close();
  const seen = asked.map((a) => JSON.stringify(a)).find((a) => a.includes('in check point, same thing?')) ?? '';
  const [words, language] = [seen.includes('How the two of you talk'), seen.includes('His newest message is in English')];
  console.log(`${way} | style D: ${words && language ? 'ok' : 'WRONG'} (its words ${words ? 'there' : 'missing'}, the language line ${language ? 'there' : 'missing'})`);
  await allGone(10_000);
}
process.exit(0);
