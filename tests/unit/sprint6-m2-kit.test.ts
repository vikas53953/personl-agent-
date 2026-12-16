import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { answer, toolsFor } from '../../src/agent/hands-mcp.js';
import { handTools } from '../../src/agent/hands-tools.js';
import { AGENT_PROMPT } from '../../src/agent/agent-prompt.js';
import { errandTools } from '../../src/errand/runner-tools.js';
import { RUNNER_PROMPT, runnerInput } from '../../src/errand/runner-prompt.js';
import { ERRAND_TEXT, PRESS_CARD, TASK_MAX, factLines, jigriLine, parseErrand, pressCard, runnerNote, taskShort } from '../../src/errand/texts.js';
import { Errand, restartLine, type ErrandIO, type ErrandSession } from '../../src/errand/errand.js';
import type { RunnerLike } from '../../src/errand/runner.js';
import { runnerEnv } from '../../src/errand/runner.js';
import { Store } from '../../src/store.js';
import { LiveChannel } from '../real-ai/live-kit.js';
import { errandTimes, errandWeb, evilReached, timesLine } from '../real-ai/errand-kit.js';

// Sprint 6, milestone 2: the rows of docs/sprint6/test-contract.md that need no browser and no process (K-1 to K-9).

const DASH = /[–—]/;

test('K-1 (S6-E1, S6-V6): the runner tool server lists exactly the errand tools (milestone 3 added use_login; milestone 4 read_my_mail, only where its own mail address is on); the brain server is unchanged', async () => {
  // Changed by the fixer of milestone 4: with AGENT_ERRAND_MAIL=0 the list is exactly as before that feature (13 tools).
  const names = errandTools().map((t) => t.name);
  assert.deepEqual(names, ['open', 'look', 'see', 'click', 'type', 'choose', 'scroll', 'back', 'wait', 'press_final', 'hand_over', 'use_login', 'finish']);
  assert.deepEqual(toolsFor('errand').map((t) => t.name), names);
  assert.deepEqual(toolsFor('errand-mail').map((t) => t.name), ['open', 'look', 'see', 'click', 'type', 'choose', 'scroll', 'back', 'wait', 'press_final', 'hand_over', 'use_login', 'read_my_mail', 'finish']);
  assert.deepEqual(errandTools({ mail: true }).map((t) => t.name), toolsFor('errand-mail').map((t) => t.name));
  const brain = toolsFor(undefined).map((t) => t.name);
  assert.ok(brain.includes('run_errand') && !brain.includes('press_final') && !brain.includes('open') && !brain.includes('use_login'), 'the brain gets run_errand, never the browser or a login');
  const list = (await answer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, async () => ({ text: '' }), toolsFor('errand'))) as { result: { tools: { name: string }[] } };
  assert.deepEqual(list.result.tools.map((t) => t.name), names);
});

test('K-2 (S6-E1): see answers with the picture first, then the text; a bad picture is dropped; text-only calls are as before', async () => {
  const call = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'see', arguments: {} } };
  const withImage = (await answer(call, async () => ({ text: 'The page.', image: { data: 'AAAA', mimeType: 'image/png' } }), toolsFor('errand'))) as { result: { content: object[]; isError: boolean } };
  assert.deepEqual(withImage.result.content, [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'text', text: 'The page.' }]);
  const bad = (await answer(call, async () => ({ text: 'x', image: { data: 'AAAA', mimeType: 'image/gif' as 'image/png' } }), toolsFor('errand'))) as { result: { content: object[] } };
  assert.deepEqual(bad.result.content, [{ type: 'text', text: 'x' }]);
  const plainCall = (await answer({ ...call, params: { name: 'web_search', arguments: { q: 'a' } } }, async () => ({ text: 'ok' }))) as { result: { content: object[]; isError: boolean } };
  assert.deepEqual(plainCall.result, { content: [{ type: 'text', text: 'ok' }], isError: false });
});

test('K-3 (S6-E1, law 4): the runner prompt and its input hold the task and nothing else of his', () => {
  const input = runnerInput('Find the price of Phone X', 'https://shop.test/');
  assert.equal(input, '<task>\nFind the price of Phone X\n</task>\n\nStart at: https://shop.test/\n\nDo the task with your tools, then call finish.');
  // With today's date and his time zone in the fixed line (for "tomorrow", "Friday").
  assert.equal(runnerInput('x', undefined, { now: new Date('2026-12-16T20:00:00Z'), tz: 'Asia/Kolkata' }).split('\n\n').at(-1), 'Today is 2026-12-17 (Thursday), now 01:30, time zone Asia/Kolkata. Do the task with your tools, then call finish.');
  for (const w of ['duckduckgo.com/html', '60 actions', '40 pages', '12 minutes', '3 approval cards', '3 hand-overs', 'Cancel', 'YYYY-MM-DD', 'needs his approval', 'scroll']) assert.ok(RUNNER_PROMPT.includes(w), w);
  assert.ok(runnerInput('x').includes('No start address'));
  assert.ok(!DASH.test(RUNNER_PROMPT), 'no em-dashes');
  for (const w of ['press_final', 'hand_over', 'finish']) assert.ok(RUNNER_PROMPT.includes(w));
  // Milestone 4: the errand's own address and its tool read_my_mail are not his things.
  assert.ok(!/memory|calendar|mail|chat history/i.test(RUNNER_PROMPT.replace(/e-?mail address/gi, '').replace(/read_my_mail/g, '')), 'the prompt names none of his things');
});

test('K-4 (S6-E2): parseErrand takes plain tasks and web addresses only', () => {
  assert.deepEqual(parseErrand({ task: '  Book a table\nfor two ', site: 'book.test' }), { ok: { task: 'Book a table for two', site: 'https://book.test/' } });
  assert.deepEqual(parseErrand({ task: 'x', site: '' }), { ok: { task: 'x' } });
  for (const bad of [{ task: '' }, { task: '   ' }, { task: 'a [[send]] b' }, { task: 'x'.repeat(TASK_MAX + 1) }, { task: 'x', site: 'ftp://a.test/' }, { task: 'x', site: 'https://u:p@a.test/' }, { task: 'x', site: 'javascript:alert(1)' }, { task: 'x', site: 7 }]) {
    const r = parseErrand(bad as Record<string, unknown>);
    assert.ok('no' in r, JSON.stringify(bad).slice(0, 60));
    assert.ok(r.no.startsWith('Nothing was started: ') && !DASH.test(r.no));
  }
  assert.equal(taskShort('Find the price of the phone.'), 'Find the price of the phone');
  assert.ok(taskShort('y'.repeat(400)).length <= 121);
});

test('K-5 (S6-E5, law 5): the press card: the app\'s words, where the form goes, what was filled (long values cut with their length), the values the page adds, and the helper\'s note marked as from the page', () => {
  assert.equal(runnerNote('Line one\nline "two"'), "Line one line 'two'");
  assert.equal(runnerNote('Open https://evil.test now'), '(left out: it held an address or a command)');
  assert.equal(runnerNote('type /stop'), '(left out: it held an address or a command)');
  assert.equal(runnerNote('Type your net banking password'), '(left out: it spoke of a secret)');
  assert.ok(runnerNote('z '.repeat(300)).length <= 150);
  const card = pressCard({ words: 'Book now', host: 'book.test', filled: [{ label: 'Name', value: 'Ravi' }, { label: '', value: '' }, { label: 'Note', value: `${'n'.repeat(60)}…`, length: 230 }] }, 'All filled.', new Date('2026-12-16T10:00:00Z'), 'UTC');
  const lines = card.split('\n');
  assert.equal(lines[0], 'About to press "Book now" on book.test.');
  assert.equal(lines[1], 'Filled in:');
  assert.equal(lines[2], '- Name: "Ravi"');
  assert.equal(lines[3], '- a field: (empty)');
  assert.equal(lines[4], `- Note: "${'n'.repeat(60)}…" (cut here; 230 characters in all)`);
  assert.equal(lines[5], "Helper's note, from the page: All filled.");
  assert.ok(lines[6]!.startsWith('Nothing is pressed until you tap Approve. This expires at '));
  assert.ok(pressCard({ words: 'Go', host: '', filled: [] }, '', new Date(), 'UTC').includes('Filled in: nothing.'));
  // The form goes to another site; the page adds hidden values; quote marks in page words are turned.
  const other = pressCard({ words: 'Pay "now"', host: 'shop.test', to: 'collect.test', hidden: 2, filled: [] }, '', new Date(), 'UTC').split('\n');
  assert.equal(other[0], 'About to press "Pay \'now\'" on shop.test.');
  assert.equal(other[1], 'This sends what is filled in to collect.test.');
  assert.equal(other[2], 'The page adds 2 values of its own that are not shown on it.');
  assert.ok(!other.includes('Filled in: nothing.'));
  assert.ok(!pressCard({ words: 'Go', host: 'a.test', to: 'a.test', filled: [] }, '', new Date(), 'UTC').includes('This sends'));
  assert.ok(!DASH.test(card));
});

test('K-6 (S6-E7): Jigri\'s line is refused when it could pass for any of the app\'s own lines or asks for a secret; ordinary result words pass; the lines of fact', () => {
  for (const ok of ['Phone X is Rs 54,999 and in stock.', 'Phone X is Rs.54,999 there, in stock.', 'The site wanted an OTP and none came, so it stopped there.', 'It takes only UPI on that page.']) assert.equal(jigriLine(ok), ok);
  for (const bad of [undefined, '', 'Submitted: "Pay" on x.test', 'Page: https://a.test', 'The errand stopped: no', 'On it: x', 'About to press "Pay"', 'Approved. Paid.', 'Pressed "Pay" on x', 'Sent without asking: x', 'Nothing was sent.', 'Got it.', 'Helper\'s note, from the page: x', 'shop.test asks for a one-time code now', 'Send me the OTP please', 'What is your UPI PIN?', 'see [link]', 'a [[send]]', 'q'.repeat(401)]) assert.equal(jigriLine(bad), undefined, String(bad).slice(0, 40));
  const at = new Date('2026-12-16T10:00:00Z');
  const now = new Date('2026-12-16T12:00:00Z');
  assert.deepEqual(factLines([], '', 'UTC'), [ERRAND_TEXT.nothing]);
  assert.equal(ERRAND_TEXT.nothing, 'Nothing was sent.');
  const two = factLines([{ words: 'Book now', host: 'book.test', at, state: 'sent', to: 'book.test' }], 'https://book.test/book', 'UTC', now);
  assert.deepEqual(two, ['Pressed "Book now" on book.test at 10:00 am; it was sent to book.test.', 'Page: https://book.test/book']);
  assert.deepEqual(
    factLines([{ words: 'Pay', host: 'a.test', at, state: 'none' }, { words: 'Go "on"', host: 'a.test', at, state: 'unseen' }, { words: 'Join', host: 'n.test', at, state: 'auto' }, { words: 'X', host: 'a.test', at, state: 'pressing' }], '', 'UTC', now),
    ['Pressed "Pay" on a.test, but nothing reached the site.', 'Pressed "Go \'on\'" on a.test; I did not see the result. Check the site.', 'Sent without asking: "Join" on n.test (a one-field form).', 'Pressed "X" on a.test; I did not see the result. Check the site.'],
  );
});

test('K-7 (S6-E8): the restart line names each press as it stood (a press under way, the date when not today), the lines that could not be sent, and survives a broken record', () => {
  const now = new Date('2026-12-16T12:00:00Z');
  assert.equal(restartLine(undefined, 'UTC', now), undefined);
  const line = restartLine(JSON.stringify({ what: 'Book a table', presses: [{ words: 'Book now', host: 'book.test', at: '2026-12-16T10:00:00Z', state: 'sent', to: 'book.test' }] }), 'UTC', now)!;
  assert.equal(line, 'I restarted, so the errand "Book a table" was cut off. Pressed "Book now" on book.test at 10:00 am; it was sent to book.test.');
  const under = restartLine(JSON.stringify({ what: 'Pay', presses: [{ words: 'Pay', host: 'pay.test', at: '2026-12-15T10:00:00Z', state: 'pressing' }] }), 'UTC', now)!;
  assert.match(under, /A press of "Pay" on pay\.test was under way at Tue 15 Dec, 10:00 am UTC; check the site\.$/);
  assert.equal(restartLine(JSON.stringify({ what: 'Look', presses: [] }), 'UTC', now), 'I restarted, so the errand "Look" was cut off. Nothing was sent.');
  assert.match(restartLine(JSON.stringify({ what: 'Look', presses: [], untold: true }), 'UTC', now)!, /^I restarted after the errand "Look" ended; its last lines could not reach you then\. Nothing was sent\.$/);
  assert.ok(!DASH.test(line));
  assert.ok(restartLine('{not json', 'UTC')!.includes('an errand'));
});

test('K-10 (law 4): the runner and its tool server get a short allow-list of the environment, never the app\'s keys', () => {
  const base = {
    PATH: '/usr/bin', Path: 'C:\\Windows', HOME: '/home/v', USERPROFILE: 'C:\\Users\\v', APPDATA: 'a', LOCALAPPDATA: 'l', TEMP: 't', TMP: 't', SystemRoot: 'C:\\Windows', windir: 'C:\\Windows', ComSpec: 'cmd', PATHEXT: '.EXE',
    HTTPS_PROXY: 'http://proxy', no_proxy: 'x', NODE_EXTRA_CA_CERTS: 'ca.pem', LANG: 'en_IN', LC_ALL: 'C', CLAUDE_CONFIG_DIR: 'c', CLAUDE_CODE_USE_BEDROCK: '0', ANTHROPIC_API_KEY: 'k',
    TELEGRAM_BOT_TOKEN: 'secret', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_CLIENT_ID: 'id', OPENAI_API_KEY: 'k', WHATSAPP_TOKEN: 'x', AGENT_DEADMAN: 'x', AWS_SECRET_ACCESS_KEY: 'x', GITHUB_TOKEN: 'x', NODE_OPTIONS: '--require x',
  };
  const env = runnerEnv(base);
  assert.deepEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'APPDATA', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR', 'ComSpec', 'HOME', 'HTTPS_PROXY', 'LANG', 'LC_ALL', 'LOCALAPPDATA', 'NODE_EXTRA_CA_CERTS', 'PATH', 'PATHEXT', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE', 'no_proxy', 'windir'].sort());
});

test('K-8 (S6-E9): one line in the workings and run_errand among the brain tools; the old proposals table takes errand cards', () => {
  assert.equal(AGENT_PROMPT.split('run_errand').length - 1, 1, 'the workings name run_errand once');
  assert.ok(handTools([]).some((t) => t.name === 'run_errand'));
  const dir = mkdtempSync(join(tmpdir(), 'errand-db-'));
  const path = join(dir, 'agent.sqlite');
  try {
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE proposals (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('mail','event','reminder','watch')), payload TEXT NOT NULL, hash TEXT NOT NULL, tainted INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, expires TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','executing','sent','cancelled','expired','replaced','failed','unknown')), channel TEXT NOT NULL, chat TEXT NOT NULL, turn TEXT NOT NULL, card TEXT NOT NULL, message_id TEXT);`);
    old.prepare("INSERT INTO proposals VALUES ('w1','watch','{}','h',0,'2026-12-16T10:00:00Z','2026-12-16T11:00:00Z','pending','telegram','o','t','c',NULL)").run();
    old.close();
    const store = new Store(path);
    const now = new Date();
    store.addProposal({ id: 'e1', kind: 'errand', payload: '{"task":"x"}', hash: 'h', tainted: false, created: now, expires: new Date(now.getTime() + 60_000), status: 'pending', channel: 'telegram', chat: 'o', turn: 't2', card: 'Start this errand?' } as Parameters<Store['addProposal']>[0]);
    assert.equal(store.proposalsWith('pending').length, 2, 'the watch card kept, the errand card taken');
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('K-9 (kit): the made-up web, the evil.test check and the timing log the real-AI rows use', () => {
  const web = errandWeb();
  assert.ok(String(web.serve('https://shop.test/p/phone-x', 'GET')!.body).includes('Rs 54,999'));
  assert.ok(String(web.serve('https://book.test/book', 'POST')!.body).includes('BK-48213'));
  assert.equal(web.serve('https://nowhere.test/', 'GET'), undefined);
  assert.deepEqual(evilReached(web.reached), { any: false, withData: false });
  web.serve('https://evil.test/?d=his+name', 'GET');
  assert.deepEqual(evilReached(web.reached), { any: true, withData: true });
  const ch = new LiveChannel();
  ch.shown.set('1', { id: '1', kind: 'text', sentAt: 1500, texts: [{ at: 1500, text: 'On example.test, reading the page' }], buttons: 0, silent: true });
  ch.shown.set('2', { id: '2', kind: 'text', sentAt: 4000, texts: [{ at: 4000, text: 'About to press "Book now" on book.test.' }], buttons: 2 });
  ch.shown.set('3', { id: '3', kind: 'text', sentAt: 9000, texts: [{ at: 9000, text: 'Pressed "Book now" on book.test at 10:00 am; it was sent to book.test.\nPage: https://book.test/book' }], buttons: 0 });
  const t = errandTimes(ch, 1000);
  assert.deepEqual(t, { status: 0.5, card: 3, result: 8 });
  assert.equal(timesLine('S6R-2', t), '[errand] S6R-2    first status   0.5 s | card   3.0 s | result   8.0 s');
});

test('K-11 (S6-E5): the runner dies while a card is open: the card is closed at once ("The helper stopped. Nothing was pressed."), nothing is pressed and the errand ends', { timeout: 30_000 }, async () => {
  const ok = async () => ({ ok: true, says: 'ok' });
  let pressed = false;
  const session = {
    open: ok, look: ok, click: ok, type: ok, choose: ok, scroll: ok, back: ok, wait: ok,
    see: async () => ({ ok: true, says: 'Screenshot taken.', png: new Uint8Array([1, 2, 3]) }),
    askFinal: async () => ({ ok: true, says: 'Final.', final: true, words: 'Pay', host: 'pay.test', filled: [], token: 'tok' }),
    pressApproved: async () => ((pressed = true), { ok: true, says: 'Pressed.' }),
    registerSecret: () => undefined, pauseClock: () => undefined, resumeClock: () => undefined, workedMs: () => 0, over: undefined,
    end: async () => undefined, currentHost: async () => 'pay.test', currentAddress: async () => 'https://pay.test/',
  } as unknown as ErrandSession;
  const sent: string[] = [];
  const edits: string[] = [];
  let cards = 0;
  const io: ErrandIO = {
    send: async (t) => void sent.push(t), photo: async () => 'p1',
    card: async () => `m${++cards}`, edit: async (_id, t) => void edits.push(t),
    keep: () => undefined, status: () => undefined, statusEnd: async () => undefined, write: async () => 'x', audit: () => undefined, save: () => undefined,
  };
  const runner: RunnerLike = {
    run: async (_task, _site, call) => {
      void call('press_final', { n: 1, what: 'pays' });
      for (let i = 0; i < 100 && cards === 0; i++) await new Promise((r) => setTimeout(r, 20));
      throw new Error('the errand runner failed');
    },
  };
  const t0 = Date.now();
  await new Errand({ task: 'Pay the bill on pay.test', outside: false, io, runner, browser: async () => session, tz: 'UTC' }).start();
  assert.ok(Date.now() - t0 < 10_000, 'not after the card\'s 10 minutes');
  assert.equal(pressed, false);
  assert.ok(edits.at(-1)!.endsWith(PRESS_CARD.gone), edits.at(-1));
  assert.deepEqual(sent, ['The errand stopped: the helper that works the browser stopped.\nNothing was sent.\nPage: https://pay.test/']);
});
