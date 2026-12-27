import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_PAGE, onlyFromPages, webRead, withoutDenials, type WebRead } from '../../src/agent/web-pages.js';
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

test('WP-8: "Facts: none" with headlines from the summary beside it tells nothing', () => {
  const told = 'I could not open any news page.\n\nFacts:\n- None. The summary mentioned an avalanche and a cab accident.\n\nNothing reliable found.';
  assert.equal(onlyFromPages(told, read([TOP])).text, 'Nothing reliable found.');
});

test('WP-9: an item among the facts without a date and a page is left out, the rest stays word for word', () => {
  const r = onlyFromPages(RESULT.replace('Sources:', '- I found no match dated December.\nSources:'), read([{ url: LIST, text: `${TOP.text} ${QUARTER.text}` }]));
  assert.equal(r.dropped, 1);
  assert.equal(r.text, RESULT);
});

test('WP-10: a page that refused or only points elsewhere is no page, also when it comes back as an ordinary result', () => {
  const r = webRead(['The server returned HTTP 403 Forbidden.\n46.1%', 'REDIRECT DETECTED: The URL redirects to a different host.'].flatMap((t, i) => [call(`${i}`, 'WebFetch', { url: STORY }), back(`${i}`, t)]).join('\n'));
  assert.deepEqual(r.pages, []);
});

test('WP-11: a page that denies a fact does not say it', () => {
  const denies = [
    "The page doesn't mention that bitcoin fell 46.1% in the fourth quarter, its worst quarter since 2022.",
    'There is no mention of bitcoin falling 46.1% in the fourth quarter, the worst quarter since 2022.',
    'The article does not state whether bitcoin fell 46.1% in the fourth quarter, the worst quarter since 2022.',
    'I could not find that bitcoin fell 46.1% in the fourth quarter, the worst quarter since 2022.',
  ];
  for (const d of denies) assert.equal(onlyFromPages(RESULT, read([{ url: LIST, text: `${TOP.text} ${d}` }])).dropped, 1, d);
  // What stands beside a denial stays: a price "with no time given", a story before a "but".
  assert.match(withoutDenials('Bitcoin is at $49,309 (no timestamp is given), but the page does not show the volume.'), /49,309/);
  assert.doesNotMatch(withoutDenials("It doesn't include any ETF flow data."), /ETF/);
});

test('WP-12: when no page says anything the facts of the summary go on, marked and without a link', () => {
  for (const pages of [[], [{ url: LIST, text: "I can't list any stories because the page is cut off." }]]) {
    const r = onlyFromPages(RESULT, read(pages));
    assert.equal(r.text.split(NO_PAGE).length - 1, 1);
    assert.match(r.text, new RegExp(`46\\.1% in the fourth quarter.* ${NO_PAGE}`));
    assert.doesNotMatch(r.text, /50,000 for the first time|https:|Sources:/);
    assert.deepEqual(readerLinks(r.text), []);
  }
  const told = RESULT.replaceAll(LIST, 'only in the search summary').replace(/\nSources:.*$/, '');
  assert.match(onlyFromPages(told, read([])).text, new RegExp(NO_PAGE));
});

test('WP-13: "no score yet, starts at 19:00" keeps its page (27 Dec: the match of the day was dropped)', () => {
  const page = { url: LIST, text: 'Third T20I, India v Sri Lanka, Pune, 27 December. The page shows no score yet and lists the match as "Starts at 19:00 local time".' };
  const told = (fact: string): string => `Not started yet.\n\nFacts:\n- ${fact} | as of 27 Dec 2026 | ${LIST}\nSources: List (${LIST})`;
  for (const f of ['3rd T20I vs Sri Lanka, Pune: no score shown, "Starts at 19:00 local time"', 'India v Sri Lanka in Pune starts at 19:00 local time']) assert.equal(onlyFromPages(told(f), read([page], 'x')).text, told(f), f);
});

test('WP-14: when the reader links nothing, because no opened page has the answer, each fact goes on as it stands', () => {
  const told = `The forecast is only in the summary.\n\nFacts:\n- Delhi today: high 22, low 9, morning fog likely | as of 27 Dec 2026 | only in the search summary\n- Bitcoin topped $50,000 for the first time in two weeks | as of 25 Dec 2026 | only in the search summary`;
  const r = onlyFromPages(told, read([TOP], 'Delhi today: high 22, low 9 with morning fog likely.'));
  assert.equal(r.dropped, 0);
  assert.match(r.text, new RegExp(`fog likely .* ${NO_PAGE}`));
  assert.deepEqual([...new Set(readerLinks(r.text))], [LIST]);
});

test('WP-15: a fact with a "not" in it is not said by a page that denies it', () => {
  const told = `x\n\nFacts:\n- Bitcoin had a fall not seen since 2022, down 46.1% in the fourth quarter | as of 25 Dec 2026 | ${LIST}\n- Bitcoin topped $50,000 for the first time in two weeks | as of 25 Dec 2026 | ${LIST}`;
  assert.equal(onlyFromPages(told, read([{ url: LIST, text: `${TOP.text} The page doesn't mention a fall not seen since 2022, or bitcoin being down 46.1% in the fourth quarter.` }])).dropped, 1);
  assert.equal(onlyFromPages(told, read([{ url: LIST, text: `${TOP.text} Bitcoin is down 46.1% in the fourth quarter, a fall not seen since 2022.` }])).dropped, 0);
});
