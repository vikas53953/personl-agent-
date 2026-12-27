import test from 'node:test';
import assert from 'node:assert/strict';
import { onlyFromPages, webRead, type WebRead } from '../../src/agent/web-pages.js';
import { READER_PROMPT } from '../../src/agent/reader.js';
import { readerLinks } from '../../src/links.js';

const LIST = 'https://news-list.example/tags/bitcoin';
const STORY = 'https://daily.example/2026/12/bitcoin-quarter';
const line = (o: object): string => JSON.stringify(o);
const call = (id: string, name: string, input: object): string => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const back = (id: string, content: unknown, is_error = false): string => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
const RESULT = `Bitcoin topped $50,000 on 25 Dec. The quarter is the worst since 2022, down 46.1% overall.

Facts:
- Bitcoin topped $50,000 for the first time in two weeks | as of 25 Dec 2026 | ${LIST}
- Bitcoin fell 46.1% in the fourth quarter, its worst quarter since 2022 | as of: date not given | ${LIST}
Sources: News List (${LIST})`;
const TOP = { url: LIST, text: 'Bitcoin tops $50,000 for the first time in two weeks as the rally holds. Funds drew $282M.' };
const QUARTER = { url: STORY, text: 'Bitcoin has fallen 46.1% in the fourth quarter, the worst quarter since mid 2022.' };
const read = (pages: WebRead['pages'], searched = 'Links: [{"url":"x"}]\nBitcoin fell 46.1% in the fourth quarter, its worst quarter since 2022.'): WebRead => ({ pages, searched });

test('WP-1: the pages opened and the search text are read from the process, a refused page is none', () => {
  const r = webRead(
    [
      call('a', 'WebSearch', { query: 'x' }),
      back('a', [{ type: 'text', text: 'Links: []\nsummary' }]),
      call('b', 'WebFetch', { url: STORY, prompt: 'p' }),
      call('c', 'WebFetch', { url: LIST, prompt: 'p' }),
      back('b', QUARTER.text),
      back('c', 'unable to fetch', true),
      'not json "tool_result"',
    ].join('\n'),
  );
  assert.deepEqual(r, { pages: [QUARTER], searched: 'Links: []\nsummary' });
});

test('WP-2: a figure its page does not say gets the opened page that says it', () => {
  const r = onlyFromPages(RESULT, read([TOP, QUARTER]));
  assert.equal(r.moved, 1);
  assert.equal(r.dropped, 0);
  assert.match(r.text, new RegExp(`46\\.1% in the fourth quarter.*\\| ${STORY}\\n`));
  assert.deepEqual(new Set(readerLinks(r.text)), new Set([LIST, STORY]));
});

test('WP-3: a figure on no page is left out, with the sentence that tells it (the 46.1% of 27 Dec)', () => {
  const r = onlyFromPages(RESULT, read([TOP]));
  assert.equal(r.dropped, 1);
  assert.doesNotMatch(r.text, /46\.1|worst/);
  assert.match(r.text, /^Bitcoin topped \$50,000 on 25 Dec\.\n/);
  assert.deepEqual([...new Set(readerLinks(r.text))], [LIST]);
});

test('WP-4: the summary counts as the page only where it names the site beside the fact; the list of links does not', () => {
  const named = 'Links: [{"title":"News-list 46.1% fourth quarter worst"}]\nNews List says Bitcoin fell 46.1% in the fourth quarter, its worst quarter since 2022.';
  assert.equal(onlyFromPages(RESULT, read([TOP], named)).text, RESULT);
  assert.equal(onlyFromPages(RESULT, read([TOP], named.split('\n')[0]!)).dropped, 1);
});

test('WP-5: a story without a figure needs its page as well', () => {
  const r = onlyFromPages(RESULT.replace('Sources:', `- China moves to ban building and storing mining machines | as of 25 Dec 2026 | ${LIST}\nSources:`), read([TOP, QUARTER]));
  assert.equal(r.dropped, 1);
  assert.doesNotMatch(r.text, /China/);
});

test('WP-6: nothing left to stand on is said so; no fact lines or no tool results leave the words alone', () => {
  assert.equal(onlyFromPages(RESULT, read([], 'Links: []')).text, 'Nothing reliable found.');
  assert.equal(onlyFromPages(RESULT, { pages: [], searched: '' }).text, RESULT);
  assert.equal(onlyFromPages('Nothing reliable found.', read([TOP])).text, 'Nothing reliable found.');
  assert.equal(onlyFromPages(RESULT, read([{ url: `${LIST}/`, text: `${TOP.text} ${QUARTER.text}` }])).text, RESULT);
});

test('WP-7: the reader is told to open the pages it cites', () => {
  assert.match(READER_PROMPT, /open the one to three pages you will cite/);
  assert.match(READER_PROMPT, /all in one step/);
});
