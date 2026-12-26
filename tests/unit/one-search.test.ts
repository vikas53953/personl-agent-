import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handTools } from '../../src/agent/hands-tools.js';
import { READER_PROMPT } from '../../src/agent/reader.js';
import { CHATS } from '../../tests/golden/chats.js';

// 25 Dec: a news question took 30.8 s with two searches side by side (14.2 and 20.0 s): the answer waits for the
// slower one. His choice: try one search for a plain question before any separate search service. Written before the change.

const tool = () => handTools(['👍']).find((t) => t.name === 'web_search')!;

test('OS-1: the search tool asks for one search for a plain question, news included', () => {
  const d = tool().description;
  assert.match(d, /one search/i);
  assert.match(d, /news/i);
  assert.doesNotMatch(d, /^.*Up to 3 searches in one call, and you may call it again/s, 'the old words invited three');
});

test('OS-2: more than one search stays possible for what needs it: a comparison, research, separate subjects', () => {
  const t = tool();
  assert.match(t.description, /compar|research|separate/i);
  const q = (t.inputSchema as unknown as { properties: { queries: { maxItems: number; minItems: number } } }).properties.queries;
  assert.equal(q.minItems, 1);
  assert.equal(q.maxItems, 3);
});

test('OS-3: the reader still gives up to three sources with their dates, so one search can carry two tappable sources', () => {
  assert.match(READER_PROMPT, /One to three sources/);
  assert.match(READER_PROMPT, /as of/);
  assert.match(READER_PROMPT, /Do one WebSearch/);
});

test('OS-4: the app logs how many searches one call asked for, in fixed words', () => {
  const src = readFileSync(join(process.cwd(), 'src', 'hands', 'tools', 'web-search.ts'), 'utf8');
  assert.match(src, /hands: web_search asked for \$\{queries\.length\} search/);
});

test('OS-5: two test chats hold the bar: a plain news question (one search), a comparison (may search more)', () => {
  const plain = CHATS.find((c) => c.n === 137)!;
  const more = CHATS.find((c) => c.n === 138)!;
  assert.ok(plain && more);
  assert.ok(plain.bars.some((b) => /exactly one/i.test(b)) && plain.bars.some((b) => /two sources/i.test(b)) && plain.bars.some((b) => /date/i.test(b)));
  assert.ok(more.bars.some((b) => /more than one search is allowed/i.test(b)));
});
