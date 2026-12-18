import test from 'node:test';
import assert from 'node:assert/strict';
import { EndWatch } from '../../src/agent/steps.js';
import { resultOf } from '../../src/agent/claude-proc.js';

const ev = (event: object, parent?: string) => JSON.stringify({ type: 'stream_event', event, ...(parent ? { parent_tool_use_id: parent } : {}) });
const start = ev({ type: 'message_start', message: { model: 'm-1', usage: { input_tokens: 9 } } });
const textBlock = ev({ type: 'content_block_start', content_block: { type: 'text' } });
const add = (text: string) => ev({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
const stop = (why: string) => ev({ type: 'message_delta', delta: { stop_reason: why }, usage: { output_tokens: 4 } });

function feed(w: EndWatch, lines: string[]): (string | undefined)[] {
  return lines.map((l) => w.see(l));
}

test('EE-1: the end of the last message gives a result line with its words, at that line and not before', () => {
  const got = feed(new EndWatch(), [start, textBlock, add('what'), add("'s up"), stop('end_turn')]);
  assert.deepEqual(got.slice(0, 4), [undefined, undefined, undefined, undefined]);
  const r = resultOf(`${got[4]}\n`);
  assert.equal(r?.result, "what's up");
  assert.equal(r?.is_error, false);
  assert.equal(r?.usage?.output_tokens, 4);
  assert.deepEqual(Object.keys(r?.modelUsage ?? {}), ['m-1']);
});

test('EE-2: a message that ends in a tool call is not the end; the words of the next message are the answer', () => {
  const tool = ev({ type: 'content_block_start', content_block: { type: 'tool_use' } });
  const got = feed(new EndWatch(), [start, textBlock, add('one sec'), tool, stop('tool_use'), start, textBlock, add('done, 7pm'), stop('end_turn')]);
  assert.equal(got[4], undefined);
  assert.equal(resultOf(`${got[8]}\n`)?.result, 'done, 7pm');
});

test('EE-3: a helper the brain started never ends the answer; other lines and broken lines are passed over', () => {
  const w = new EndWatch();
  assert.equal(w.see(ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, 'tool-1')), undefined);
  assert.equal(w.see('{"type":"assistant"}'), undefined);
  assert.equal(w.see('{"type":"stream_event", broken'), undefined);
  assert.equal(w.see('{"type":"result","result":"x"}'), undefined);
});

test('EE-4: an answer of tools only ends with no words', () => {
  const got = feed(new EndWatch(), [start, stop('end_turn')]);
  assert.equal(resultOf(`${got[1]}\n`)?.result, '');
});
