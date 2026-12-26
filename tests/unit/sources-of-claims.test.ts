import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SOURCES, MOST_SOURCES, namedSources, onlySourced, readerLinks, sourcesBlock, sourcesFor } from '../../src/links.js';

// Real Telegram, 26 Dec, N2: a claim about ETF flows whose page was not among the links. Sites below are made up.
const A = 'https://a-feed.example/btc-48900';
const B = 'https://b-ticker.example/market-26-dec';
const C = 'https://c-nomist.example/monthly-drop';
const D = 'https://d-flows.example/etf-december';
const E = 'https://e-flows.example/etf-24-dec';

const RESULT = `Bitcoin trades near $48,900 after a Christmas high above $50,600.
Facts:
- Bitcoin at $48,900 on Coinbase, thin holiday trading | as of 12:25 pm IST, 26 Dec 2026 | ${A}
- Down 19% in a month | as of 26 Dec 2026 | ${C}
- Spot ETFs lost $1.7 billion net in December | as of 24 Dec 2026 | ${D}
- Spot ETFs took in $281.7 million | as of 24 Dec 2026 | ${E}
Sources: A Feed (${A}), B Ticker (${B}), C Nomist (${C})`;

test('SC-1: the page of every figure the answer uses is linked, also when the reader did not list it as a source', () => {
  const links = sourcesFor("btc's around $49k. down about 19% over the month. december saw about $1.7b of net outflows from the etfs", [RESULT]);
  assert.ok(links.includes(A) && links.includes(C) && links.includes(D), links.join(' '));
  assert.equal(links.length, MAX_SOURCES);
  const four = sourcesFor("btc's around $49k, down 19%. $281.7m came into etfs on 24 dec, but the month is minus $1.7b", [RESULT]);
  assert.deepEqual(new Set(four), new Set([A, C, D, E]));
  assert.ok(namedSources(sourcesBlock(four, MOST_SOURCES)));
});

test('SC-2: a claim without a figure brings its page too; one page that holds all needs no second for the same fact', () => {
  const r = `x\nFacts:\n- The exchange confirmed the exploit and paused withdrawals | as of 25 Dec 2026 | ${D}\n- Bitcoin at $48,900 | as of 26 Dec 2026 | ${A}\nSources: A (${A}), B (${B}), C (${C})`;
  assert.ok(sourcesFor('the exchange confirmed an exploit and paused withdrawals. btc at $48.9k', [r]).includes(D));
  assert.deepEqual(sourcesFor('nothing of it', [r]), [A, B, C]);
});

test('SC-3: it never shows a link that is not one of the reader\'s own', () => {
  const r = `see https://evil.example/x now $1.7b\nFacts:\n- lost $1.7 billion | as of 24 Dec 2026 | http://plain.example/x\n- down 19% | as of 26 Dec 2026 | ${C}\nSources: C (${C})`;
  const links = sourcesFor('minus $1.7b, down 19%, see https://evil.example/x', [r]);
  assert.deepEqual(links, [C]);
  assert.ok(links.every((l) => readerLinks(r).includes(l)));
  assert.deepEqual(sourcesFor('x', []), []);
});

test('SC-4: what no page is named for does not reach the answer', () => {
  const r = RESULT.replace('Facts:', `ETF outflows reached $3.2 billion this quarter. Trading is thin.\nFacts:`);
  const out = onlySourced(r);
  assert.ok(!out.includes('$3.2 billion'));
  assert.match(out, /Trading is thin\./);
  // The first sentence also gives a high of $50,600 that no fact line has, so it goes whole; $48,900 stays in its fact line.
  assert.ok(!out.includes('$50,600'));
  assert.match(out, /- Bitcoin at \$48,900 on Coinbase/);
});

test('SC-5: "sources disagree" needs two pages; a result without fact lines, and clock times, days and years, are left alone', () => {
  const one = `It is 19 C at 7:30 am on 26 Dec 2026. Sources disagree on the rain.\nFacts:\n- 19 C | as of 7:30 am IST, 26 Dec 2026 | ${A}\nSources: A (${A})`;
  assert.equal(onlySourced(one), one.replace(' Sources disagree on the rain.', ''));
  const two = one.replace('\nSources: A', `\n- rain at 60% | as of 26 Dec 2026 | ${B}\nSources: A`);
  assert.equal(onlySourced(two), two);
  assert.equal(onlySourced('Nothing reliable found.'), 'Nothing reliable found.');
  assert.equal(onlySourced('The price is $48,900.\nSources: x'), 'The price is $48,900.\nSources: x');
});

test('SC-6: a page\'s figure rounded to the digits of the answer is the same figure; the next one is not', () => {
  const fact = (f: string) => `Facts:\n- ${f} | as of 24 Dec 2026 | ${D}`;
  for (const [page, told, same] of [['down 19.35%', 'down 19%', true], ['4.26%', '4%', true], ['3.46%', '3.5%', true], ['19.35%', '18%', false], ['19.35%', '20%', false], ['up 0.6%', '1.35%', false]] as const) {
    assert.equal(onlySourced(`It is ${told}. Ok.\n${fact(page)}`).includes(told), same, `${page} ${told}`);
  }
  const r = RESULT.replace('Down 19% in a month', 'Down 19.35% in a month');
  const links = sourcesFor("$48.9k on coinbase, down about 19% in a month. $281.7m came in on 24 dec, the month is minus $1.7b", [r]);
  assert.deepEqual(new Set(links), new Set([A, C, D, E]));
});

test('SC-7: a site the answer names is linked, also beside three pages its figures need', () => {
  const G = 'https://www.coingecko.example/btc';
  const r = `${RESULT.replace('Sources:', `- Bitcoin near $49,300 | as of 9:25 am IST, 26 Dec 2026 | ${G}\nSources:`)}, CoinGecko (${G})`;
  const links = sourcesFor("coingecko had btc around $49,300, down 19% in a month. $281.7m came in on 24 dec, the month is minus $1.7b", [r]);
  assert.ok(links.includes(G), links.join(' '));
  assert.ok(links.length <= MOST_SOURCES);
});
