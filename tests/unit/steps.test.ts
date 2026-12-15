import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClaudeProc, resultOf } from '../../src/agent/claude-proc.js';
import { stepOf, type Step } from '../../src/agent/steps.js';

// M10 live: steps are read from Claude Code's stream-json lines as they come.

/** A stand-in for Claude Code: a small Node script, run with this same Node. */
function fakeClaude(body: string, warm = false): ClaudeProc {
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
  const script = join(dir, 'fake.mjs');
  writeFileSync(script, body);
  return new ClaudeProc(process.execPath, () => [script], dir, 'Claude Code', warm);
}

const tool = (name: string, input: object = {}) =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name, input }] }, parent_tool_use_id: null, session_id: 's' });

test('steps: a hands tool call gives its bare name', () => {
  assert.deepEqual(stepOf(tool('mcp__hands__send_picture', { html: '<b>secret mail text</b>' })), { kind: 'tool', name: 'send_picture' });
  assert.deepEqual(stepOf(tool('mcp__hands__web_search', { queries: ['x'] })), { kind: 'tool', name: 'web_search' });
  // Another server or a built-in tool keeps its whole name.
  assert.deepEqual(stepOf(tool('WebSearch')), { kind: 'tool', name: 'WebSearch' });
  assert.deepEqual(stepOf(tool('mcp__other__thing')), { kind: 'tool', name: 'mcp__other__thing' });
});

test('steps: text gives a text step and never the text itself', () => {
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'his bank password is hunter2' }] } });
  const s = stepOf(line);
  assert.deepEqual(s, { kind: 'text' });
  assert.equal(JSON.stringify(s).includes('hunter2'), false);
});

test('steps: with text and a tool call in one message, the tool call wins; the last tool call is the one shown', () => {
  const line = JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text: 'on it' }, { type: 'tool_use', name: 'mcp__hands__web_search', input: {} }, { type: 'tool_use', name: 'mcp__hands__send_file', input: {} }, { type: 'text', text: 'x' }] },
  });
  assert.deepEqual(stepOf(line), { kind: 'tool', name: 'send_file' });
});

test('steps: a partial-message block start shows the tool before its input is written', () => {
  const line = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't', name: 'mcp__hands__send_picture', input: {} } }, parent_tool_use_id: null });
  assert.deepEqual(stepOf(line), { kind: 'tool', name: 'send_picture' });
  const delta = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"html":"' } } });
  assert.equal(stepOf(delta), undefined);
  const textStart = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text', text: '' } } });
  assert.deepEqual(stepOf(textStart), { kind: 'text' });
});

test('steps: system, tool results, the result and thinking show nothing', () => {
  const lines = [
    { type: 'system', subtype: 'init', tools: ['mcp__hands__send_picture'], mcp_servers: [{ name: 'hands', status: 'connected' }] },
    { type: 'system', subtype: 'api_retry', attempt: 1 },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'sent' }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'done' },
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hmm' }] } },
    { type: 'assistant', message: { content: [] } },
    { type: 'rate_limit_event' },
  ];
  for (const l of lines) assert.equal(stepOf(JSON.stringify(l)), undefined, JSON.stringify(l));
});

test('steps: a subagent line is left out', () => {
  const line = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] }, parent_tool_use_id: 'toolu_9' });
  assert.equal(stepOf(line), undefined);
});

test('steps: hostile and broken lines give nothing and never throw', () => {
  const deep = '['.repeat(100_000) + ']'.repeat(100_000);
  const hostile: unknown[] = [
    '',
    '   ',
    'not json',
    '{',
    '{"type":"assistant"',
    'null',
    '[]',
    '"assistant"',
    '42',
    deep,
    `{"type":"assistant","message":${deep}}`,
    JSON.stringify({ type: 'assistant' }),
    JSON.stringify({ type: 'assistant', message: null }),
    JSON.stringify({ type: 'assistant', message: { content: 'text' } }),
    JSON.stringify({ type: 'assistant', message: { content: [null, 1, 'x', [], { type: 'tool_use' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 42 }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: '' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__hands__' }] } }),
    // A "name" that carries text or markup is not a name.
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__hands__send picture <b>' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'x'.repeat(65) }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'a\nb' }] } }),
    JSON.stringify({ type: 'stream_event', event: null }),
    JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: 'x' } }),
    '{"__proto__":{"type":"assistant"},"type":"assistant","message":{"content":[{"type":"tool_use","name":"constructor"}]}}',
    undefined,
    null,
    123,
  ];
  for (const h of hostile) {
    const s = stepOf(h as string);
    if (s !== undefined) assert.ok(s.kind === 'tool' && /^[A-Za-z0-9_-]{1,64}$/.test(s.name), `unexpected ${JSON.stringify(s)}`);
  }
  assert.equal(stepOf(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__hands__send picture <b>' }] } })), undefined);
});

test('steps: a huge line is read fast, and one past the cap is skipped', () => {
  const big = tool('mcp__hands__send_picture', { html: 'x'.repeat(5_000_000) });
  const t0 = Date.now();
  assert.deepEqual(stepOf(big), { kind: 'tool', name: 'send_picture' });
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(stepOf(tool('mcp__hands__send_picture', { html: 'x'.repeat(17 * 1024 * 1024) })), undefined);
});

test('process: onLine gets every whole line as it arrives, never a part of one', async () => {
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init' }),
    tool('mcp__hands__web_search', { queries: ['ਸਤ ਸ੍ਰੀ €'] }),
    tool('mcp__hands__send_picture', { html: 'é'.repeat(70_000) }),
    JSON.stringify({ type: 'result', result: 'done 😀' }),
  ];
  // The output is written in small pieces that cut lines (and characters) anywhere.
  const proc = fakeClaude(`
    const all = Buffer.from(${JSON.stringify(lines.join('\n') + '\n')});
    process.stdin.resume();
    process.stdin.on('end', async () => {
      let i = 0;
      const sizes = [1, 7, 3, 50, 2, 4096, 13, 1, 65536, 5];
      let k = 0;
      while (i < all.length) {
        const n = sizes[k++ % sizes.length];
        process.stdout.write(all.subarray(i, i + n));
        i += n;
        if (k % 3 === 0) await new Promise((r) => setTimeout(r, 5));
      }
    });
  `);
  const got: string[] = [];
  const steps: (Step | undefined)[] = [];
  const out = await proc.run('hi', undefined, 10_000, [], (l) => {
    got.push(l);
    steps.push(stepOf(l));
  });
  assert.deepEqual(got, lines);
  assert.deepEqual(steps, [undefined, { kind: 'tool', name: 'web_search' }, { kind: 'tool', name: 'send_picture' }, undefined]);
  assert.equal(resultOf(out)?.result, 'done 😀');
  proc.close();
});

test('process: a throwing onLine does not break the run, and later lines still come', async () => {
  const proc = fakeClaude(`
    process.stdin.resume();
    process.stdin.on('end', () => {
      process.stdout.write('{"type":"system"}\\r\\n\\n{"type":"assistant","message":{"content":[]}}\\n');
      setTimeout(() => process.stdout.write(JSON.stringify({ type: 'result', result: 'ok' }) + '\\n'), 20);
    });
  `);
  const got: string[] = [];
  const out = await proc.run('hi', undefined, 5000, [], (l) => {
    got.push(l);
    throw new Error('listener broke');
  });
  assert.equal(resultOf(out)?.result, 'ok');
  // CRLF is cut back to the line, blank lines are skipped.
  assert.deepEqual(got, ['{"type":"system"}', '{"type":"assistant","message":{"content":[]}}', '{"type":"result","result":"ok"}']);
  proc.close();
});

test('process: a line is given out only once its newline is in; nothing comes after the request ends', async () => {
  const proc = fakeClaude(`
    process.stdin.resume();
    process.stdin.on('end', () => {
      process.stdout.write('{"type":"system"}\\n{"type":"assist');
      setTimeout(() => process.stdout.write('ant"}\\n' + JSON.stringify({ type: 'result', result: 'r' }) + '\\n'), 100);
      setTimeout(() => process.stdout.write('{"type":"late"}\\n'), 300);
      setInterval(() => {}, 1000);
    });
  `);
  const got: string[] = [];
  const out = await proc.run('hi', undefined, 5000, [], (l) => got.push(l));
  assert.equal(resultOf(out)?.result, 'r');
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(got, ['{"type":"system"}', '{"type":"assistant"}', '{"type":"result","result":"r"}']);
  proc.close();
});

test('process: lines a warm spare printed while it waited are given out first', async () => {
  const proc = fakeClaude(
    `
    process.stdout.write('{"type":"system","subtype":"init"}\\n');
    process.stdin.resume();
    let input = '';
    process.stdin.on('data', (d) => (input += d));
    process.stdin.on('end', () => process.stdout.write(JSON.stringify({ type: 'result', result: JSON.parse(input).message.content[0].text }) + '\\n'));
  `,
    true,
  );
  proc.warmUp();
  await new Promise((r) => setTimeout(r, 400));
  const got: string[] = [];
  const out = await proc.run('hello', undefined, 5000, [], (l) => got.push(l));
  assert.equal(resultOf(out)?.result, 'hello');
  assert.deepEqual(got, ['{"type":"system","subtype":"init"}', '{"type":"result","result":"hello"}']);
  proc.close();
});

test('process: without onLine a run is as before', async () => {
  const proc = fakeClaude(`
    process.stdin.resume();
    process.stdin.on('end', () => process.stdout.write('{"type":"system"}\\n' + JSON.stringify({ type: 'result', result: 'plain' }) + '\\n'));
  `);
  const out = await proc.run('hi', undefined, 5000);
  assert.equal(resultOf(out)?.result, 'plain');
  proc.close();
});
