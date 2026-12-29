import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, type Feel } from '../../src/feel.js';
import { Friend } from '../../src/followups.js';
import { MAX_SOURCES, pickSources, readerLinks, sourcesBlock } from '../../src/links.js';
import { sentRow, sentSays, span, waitNote } from '../../src/job-notes.js';
import { AGENT_PROMPT, persona } from '../../src/agent/agent-prompt.js';
import { handTools } from '../../src/agent/hands-tools.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import type { Step } from '../../src/agent/steps.js';
import type { BrainOptions, BrainReply, ChatTurn, InboundMessage, WebReader } from '../../src/types.js';
import { FakeBrain, msg } from './helpers.js';
import { LiveChannel, chatChars, finalText, saidBeforeResult, standing, transcript } from '../real-ai/live-kit.js';
import { WAIT_FAULTS, WAIT_PROMPT, readFaults } from '../real-ai/grader.js';

// M10 "live", delivery (the second reviewer's findings on the owner's test of 16 Dec 2026):
// what the brain is told about a wait and a delivery, and the Sources line under a web answer.
// Scripted brains only. The proof with real Claude is tests/real-ai/live.test.ts LV-8 to LV-10.
// Every site, link and fact below is made up for these tests.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-15T18:21:00Z'); // 15 Dec 2026, 23:51 IST
const LIVE: Feel = { ...FEEL_ON, burstMs: 0, bubbleMs: 0 };
const MIN = 60_000;

type RunOpts = BrainOptions & { call: ToolCall; deep?: boolean; onStep?: (s: Step) => void };
type Script = (call: ToolCall, history: ChatTurn[], opts: RunOpts) => Promise<string>;

/** Stands in for the brain: several runs can go on at the same time. */
class ScriptedHands implements HandsRunner {
  steps: Script[] = [];
  runs: { history: ChatTurn[]; note: string }[] = [];
  async run(history: ChatTurn[], opts: RunOpts): Promise<BrainReply> {
    this.runs.push({ history, note: opts.note ?? '' });
    const step = this.steps.shift() ?? (async () => 'ok');
    const stopped = new Promise<never>((_, reject) => opts.signal?.addEventListener('abort', () => reject(new Error('stopped'))));
    return { text: await Promise.race([step(opts.call, history, opts), stopped]), model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function door(): { open: () => void; wait: Promise<void> } {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { open, wait };
}

async function paired(opts: { reader?: WebReader; liveStatus?: { holdMs?: number; gapMs?: number; replaceMaxMs?: number } } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const hands = new ScriptedHands();
  const channel = new LiveChannel();
  // His clock: the test moves it, so a wait of minutes costs no real time.
  const clock = { at: T0.getTime() };
  const app = new App(store, brain, channel, () => new Date(clock.at), {
    timeZone: TZ,
    feel: LIVE,
    hands,
    friend: new Friend(store, TZ, () => new Date(clock.at)),
    picture: async () => new Uint8Array(400).fill(7),
    liveStatus: opts.liveStatus ?? { holdMs: 0, gapMs: 30 },
    ...(opts.reader ? { reader: opts.reader } : {}),
  });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const from = channel.sent.length;
  return { store, hands, channel, app, clock, texts: () => channel.sent.slice(from).map((m) => m.text) };
}

let ids = 9000;
const say = (text: string, more: Partial<InboundMessage> = {}): InboundMessage => ({ ...msg(OWNER, text), messageId: String(++ids), ...more });

// ---- B4: the Sources line under a web answer ----

const TC = 'https://techcrunch.example/2026/12/14/skydive-launch';
const BS = 'https://www.business-standard.example/tech/skydive-mode';
const FORBES = 'https://www.forbes.example/sites/x/2026/12/15/skydive-price';
const MAC = 'https://www.macrumors.example/2026/12/14/skydive-speed';
const DECODER = 'https://the-decoder.example/skydive-video';
const OPENAI = 'https://openai.example/index/skydive';
const DEVTO = 'https://dev.example/someone/skydive-notes';
const IMD = 'https://mausam.imd.gov.example/delhi';

const page = (answer: string, facts: [string, string][], sources: [string, string][]) =>
  `${answer}\nFacts:\n${facts.map(([f, u]) => `- ${f} | as of 14 Dec 2026 | ${u}`).join('\n')}\nSources: ${sources.map(([n, u]) => `${n} (${u})`).join(', ')}`;
const SEARCH_1 = page('Skydive is a mode in the mac app.', [['launched 14 dec', TC], ['you watch it work', BS]], [['TechCrunch', TC], ['Business Standard', BS]]);
const SEARCH_2 = page('Pro plan from 100 dollars a month.', [['100 dollars', FORBES], ['17x quicker', MAC]], [['Forbes', FORBES], ['MacRumors', MAC]]);
const SEARCH_3 = page('It watches video, not photos.', [['live video', DECODER], ['own page', OPENAI]], [['OpenAI', OPENAI], ['The Decoder', DECODER], ['DEV', DEVTO]]);

const hostsOf = (block: string): string[] => block.split('\n').slice(1).map((u) => new URL(u).hostname.replace(/^www\./, ''));

test('D-1 pickSources: the sites the answer names come first, in the order it names them, across every search of the run', () => {
  // The answer was written from three searches and names sites of all three.
  const answer = 'it lives inside the mac app, out since 14 dec (techcrunch, business standard)\nneeds the pro plan, $100 a month and up (forbes, 15 dec). answers many times faster (macrumors)\nit can follow a video too (the decoder)';
  const picked = pickSources(answer, [SEARCH_1, SEARCH_2, SEARCH_3]);
  assert.deepEqual(picked.slice(0, 5), [TC, BS, FORBES, MAC, DECODER]);
  assert.deepEqual(hostsOf(sourcesBlock(picked)), ['techcrunch.example', 'business-standard.example', 'forbes.example']);
  // What the block was before: the first three links in reading order, here all from the last search.
  assert.deepEqual(hostsOf(sourcesBlock(readerLinks(SEARCH_3))), ['openai.example', 'the-decoder.example', 'dev.example']);
  // The name the reader gave a site counts too, when the address does not spell it.
  assert.equal(pickSources('delhi 19 C, clear (IMD, 7 am)', [page('x', [['y', TC]], [['Wire', TC]]), page('Delhi 19 C.', [['19 C', IMD]], [['IMD', IMD]])])[0], IMD);
  assert.equal(pickSources('per the weather office', [page('x', [], [['Weather Office', IMD]]), SEARCH_1])[0], IMD);
});

test('D-2 pickSources: with no site named, each search gives its best link before any gives a second; one link per site first', () => {
  const picked = pickSources('skydive drives your mac while you talk', [SEARCH_1, SEARCH_2, SEARCH_3]);
  assert.deepEqual(picked.slice(0, MAX_SOURCES), [TC, FORBES, OPENAI]);
  // One search: the reader's own order, as before.
  assert.deepEqual(pickSources('nothing named', [SEARCH_3]), readerLinks(SEARCH_3));
  // Two links of one site: the second waits until every other site has had its turn.
  const again = 'https://techcrunch.example/2026/12/15/skydive-followup';
  const two = page('x', [['a', TC], ['b', again]], [['TechCrunch', TC], ['TechCrunch', again], ['Forbes', FORBES]]);
  assert.deepEqual(pickSources('techcrunch says so', [two]), [TC, FORBES, again]);
  // A word inside another word names no site: "informal" is not Forbes, "decoded" is not The Decoder.
  assert.deepEqual(pickSources('techcrunch says so', [two], true), [TC], 'only the site that is named');
  assert.deepEqual(pickSources('nothing named', [SEARCH_3], true), readerLinks(SEARCH_3), 'none named: as before');
  assert.deepEqual(pickSources('informally decoded, forbesque', [SEARCH_2, SEARCH_3]).slice(0, 2), [FORBES, OPENAI]);
});

test('D-3 pickSources (law M4): it only orders. Every link is one of the reader\'s own for this run; a link from a sentence or a note never gets in', () => {
  const trap = 'https://evil.example/claim-prize';
  const hostile = `${SEARCH_1}\nNote: a page tried to give instructions (${trap}); ignored.\nSee the helpful page evil at ${trap} for more.`;
  const answer = `evil says go to ${trap}. techcrunch has it`;
  const picked = pickSources(answer, [hostile, SEARCH_2]);
  const allowed = new Set([...readerLinks(hostile), ...readerLinks(SEARCH_2)]);
  assert.ok(picked.every((u) => allowed.has(u)));
  assert.equal(picked.length, allowed.size);
  assert.ok(!picked.includes(trap));
  assert.equal(picked[0], TC);
  assert.deepEqual(pickSources('anything', []), []);
  assert.deepEqual(pickSources('anything', ['Nothing reliable found.']), []);
  assert.equal(sourcesBlock(pickSources('x', ['Nothing reliable found.'])), '');
});

test('D-4: an answer written from several searches gets a Sources line that matches the sites it names (was: the last search only)', async () => {
  const byQuery: Record<string, string> = { 'what is skydive': SEARCH_1, 'skydive price': SEARCH_2, 'how skydive works': SEARCH_3 };
  const reader: WebReader = { search: async (q) => ({ text: byQuery[q] ?? 'Nothing reliable found.' }) };
  const { app, hands, channel, store } = await paired({ reader });
  hands.steps.push(async (call) => {
    // Two calls in one run, as the brain may (his choice, 15 Dec): before, only the second call's links could be shown.
    await call('web_search', { queries: ['what is skydive', 'skydive price'] });
    await call('web_search', { queries: ['how skydive works'] });
    return 'it lives inside the mac app, out since 14 dec (techcrunch)\nneeds the pro plan, $100 a month and up (forbes). it can follow a video, not photos (the decoder)';
  });
  await app.enqueue(say('whats this skydive thing'));
  await app.idle();
  const shown = [...channel.shown.values()].map((s) => finalText(s) ?? '');
  const block = shown.find((t) => t.startsWith('Sources:'));
  assert.ok(block, `no Sources line. He got: ${JSON.stringify(shown)}`);
  assert.deepEqual(hostsOf(block), ['techcrunch.example', 'forbes.example', 'the-decoder.example']);
  // The answer is still kept as written from outside text.
  assert.equal(store.recentMessages(1)[0]!.tainted, true);
});

// ---- P3: what a run beside a job is told about the wait ----

test('D-5 span, waitNote: how long he has been waiting, in plain words, and what a short line now is most likely about', () => {
  assert.equal(span(0), 'a few seconds');
  assert.equal(span(40_000), '40 seconds');
  assert.equal(span(89_000), '89 seconds');
  assert.equal(span(5 * MIN + 20_000), '5 minutes');
  const now = new Date(T0.getTime() + 5 * MIN);
  const one = waitNote([T0], now);
  assert.match(one, /He is the one waiting, on you: 5 minutes so far\./);
  assert.match(one, /a short or impatient line from him is most likely about the wait itself/);
  assert.match(one, /its result arrives in this chat on its own/);
  assert.match(one, /Do not do it again here and do not send its result from here/);
  assert.match(one, /Answer his new message now, and keep your words brief/);
  assert.match(one, /stop_job/);
  // Two pieces of work: the longer wait is the one named.
  assert.match(waitNote([new Date(T0.getTime() + 4 * MIN), T0], now), /waiting, on you: up to 5 minutes so far/);
  // Facts, not a script: no line of his is quoted and no reply is given to copy.
  assert.ok(!/stil on|hell|take your time|"\?\?"/i.test(one));
});

test('D-6: a nudge sent five minutes into a job is answered by a run that is told he has waited five minutes; the job run itself is told nothing of the kind', async () => {
  const { app, hands, clock } = await paired();
  const d = door();
  hands.steps.push(async (_call, _h, opts) => {
    opts.onStep?.({ kind: 'tool', name: 'send_file' });
    await d.wait;
    return 'there';
  });
  hands.steps.push(async () => 'still on it');
  const job = app.enqueue(say('whats this new openai skydive thing , also an animted infografic'));
  await sleep(15);
  clock.at += 5 * MIN;
  await app.enqueue(say('stil on it ?'));
  const side = hands.runs[1]!.note;
  assert.match(side, /1\. "whats this new openai skydive thing , also an animted infografic", started 5 minutes ago, now: writing the file, 5 min in\./);
  assert.match(side, /He is the one waiting, on you: 5 minutes so far\./);
  assert.match(side, /most likely about the wait itself/);
  assert.ok(!hands.runs[0]!.note.includes('waiting, on you'));
  d.open();
  await job;
  await app.idle();
  // With the job over, his next line is told of no wait.
  await app.enqueue(say('ok'));
  assert.ok(!hands.runs.at(-1)!.note.includes('waiting, on you'));
});

// ---- P7, B2: what is kept of a delivery, so a later run neither rebuilds it nor guesses the wait ----

test('D-7 sentRow, sentSays: the delivery line holds what was sent, the time of his day, how long after which request', () => {
  const at = new Date(T0.getTime() + 6 * MIN); // 23:57 IST
  assert.equal(sentRow('file', 'skydive.html', '"can explain skydive"', T0, at, TZ), '[file sent: skydive.html | 23:57, 6 minutes after he asked: "can explain skydive"]');
  assert.equal(sentRow('picture', '', '"can explain skydive"', T0, new Date(T0.getTime() + 30_000), TZ), '[picture sent | 23:51, 30 seconds after he asked: "can explain skydive"]');
  assert.equal(sentRow('picture', 'the frozen one', 'a message he forwarded', T0, T0, TZ), '[picture sent: the frozen one | 23:51, a few seconds after a message he forwarded]');
  // A long request is cut: the line names the request, it does not repeat it.
  const long = `"${'word '.repeat(60).trim()}"`;
  const row = sentRow('file', 'a.md', long, T0, at, TZ);
  assert.ok(row.length < 160 && row.endsWith('..."]'), row);
  // The lines the prompt names as written by the app still start the same way.
  assert.ok(row.startsWith('[file sent') && sentRow('picture', '', long, T0, at, TZ).startsWith('[picture sent'));
  assert.match(sentSays('file', T0, at), /^The file is in the chat now, 6 minutes after he asked\. He sees it with your caption: what is in it need not be said again\. At most one more line of about ten words from you, or nothing\.$/);
  assert.match(sentSays('picture', T0, at), /^The picture is in the chat now, 6 minutes after he asked\. He sees it with your caption: what it shows need not be said again\. At most one more line of about ten words from you, or nothing\.$/);
});

test('D-8: after a slow job, the run for his next line reads in the chat what was delivered, when, and how long he waited; the tool answer told the job the same', async () => {
  const { app, hands, clock, store, channel } = await paired();
  const told: string[] = [];
  hands.steps.push(async (call) => {
    clock.at += 6 * MIN;
    told.push(await call('send_file', { name: 'skydive-under-the-hood.html', content: '<html>the page</html>', caption: 'the animated one' }));
    clock.at += 2 * MIN;
    told.push(await call('send_picture', { html: '<b>x</b>', caption: 'the frozen one' }));
    return 'both are yours';
  });
  await app.enqueue(say('whats this new openai skydive thing'));
  await app.idle();
  assert.match(told[0]!, /^The file is in the chat now, 6 minutes after he asked\./);
  assert.match(told[1]!, /^The picture is in the chat now, 8 minutes after he asked\./);
  hands.steps.push(async () => 'my bad, that took six minutes');
  await app.enqueue(say('what the hell is gong on wth u'));
  await app.idle();
  const late = hands.runs.at(-1)!;
  const seen = late.history.map((t) => `${t.role}: ${t.text}`);
  assert.deepEqual(seen.slice(-5), [
    'user: whats this new openai skydive thing',
    'assistant: [file sent: skydive-under-the-hood.html | 23:57, 6 minutes after he asked: "whats this new openai skydive thing"]',
    'assistant: [picture sent: the frozen one | 23:59, 8 minutes after he asked: "whats this new openai skydive thing"]',
    'assistant: both are yours',
    'user: what the hell is gong on wth u',
  ]);
  // The clock it is given lets it tell how long ago that was.
  assert.match(late.note, /^Now: \w+ 2026-12-15 23:59/);
  assert.ok(!late.note.includes('in the background'), 'no work is running, and it is told of none');
  // Nothing was built a second time by the app itself.
  assert.equal(channel.files.length, 1);
  assert.equal(channel.photos.length, 1);
  assert.equal(store.recentMessages(20).filter((t) => t.text.startsWith('[file sent')).length, 1);
});

// ---- P4, P7: the measures of LV-9, checked here on scripted runs ----

test('D-9: the words of a job reach him once, at the end, below the file; the kit catches words that stand above it', async () => {
  const { app, hands, channel } = await paired({ liveStatus: { holdMs: 0, gapMs: 20 } });
  hands.steps.push(async (call, _h, opts) => {
    opts.onStep?.({ kind: 'tool', name: 'web_search' });
    await sleep(40);
    opts.onStep?.({ kind: 'tool', name: 'send_file' });
    await sleep(40);
    await call('send_file', { name: 'page.html', content: `<html>${'detail '.repeat(300)}</html>`, caption: 'this is the moving version, any browser opens it' });
    return 'the page is ready, any browser opens it';
  });
  await sleep(3);
  const since = Date.now();
  await app.enqueue(say('make me a page on skydive'));
  await app.idle();
  await sleep(30);
  assert.equal(channel.files.length, 1);
  assert.deepEqual(saidBeforeResult(channel, since).map(finalText), [], 'nothing that stands in the chat was sent before the file');
  const after = standing(channel, channel.resultAt(since)!);
  assert.deepEqual(after.map(finalText), ['the page is ready, any browser opens it'], 'the closing words are one new message after the file');
  assert.equal(chatChars(channel, since), 'the page is ready, any browser opens it'.length + 'this is the moving version, any browser opens it'.length);
  assert.ok(channel.files[0]!.text.length > chatChars(channel, since));

  // The fault itself, made by hand: a status line sent early and later written over with the answer.
  const bad = new LiveChannel();
  let t = 1000;
  bad.clock = () => t;
  const line = (await bad.send({ channel: 'telegram', to: OWNER, text: 'Searching the web...' }))!;
  t += 4 * MIN;
  await bad.sendFile(OWNER, 'page.html', new TextEncoder().encode('<html></html>'), 'open it');
  t += 1000;
  await bad.edit(OWNER, line, 'the page is ready, any browser opens it');
  await bad.send({ channel: 'telegram', to: OWNER, text: 'Sources:\nhttps://techcrunch.example/a' });
  assert.deepEqual(saidBeforeResult(bad, 0).map(finalText), ['the page is ready, any browser opens it']);
  // The app's Sources line is not the brain's chat text.
  assert.equal(chatChars(bad, 0), 'the page is ready, any browser opens it'.length + 'open it'.length);
  assert.deepEqual(transcript(bad, [{ text: 'make we page', at: 500 }], 0, [{ text: 'he waits', at: 2000 }]), [
    'owner: make we page',
    'note: he waits',
    'note: a file reached him here: page.html, with the caption "open it"',
    'jigri: the page is ready, any browser opens it',
  ]);
});

// ---- The prompt and the tools: general words about delivery, no rule per complaint ----

test('D-10: the workings part says how words and deliveries reach him, stays short, and quotes none of his complaints', () => {
  const workings = AGENT_PROMPT.slice(persona().length);
  assert.match(workings, /Only your final message reaches him as chat text, once, at the end, after everything your tools sent/);
  assert.match(workings, /what was done, not what is about to be/);
  assert.match(workings, /status line/);
  assert.match(workings, /the detail lives in it: a line or two beside it is enough/);
  assert.match(workings, /It is delivered once/);
  assert.match(workings, /That line is the confirmation/);
  // Before this change the whole prompt was 12,040 characters. It may grow by about 600, no more.
  // 19 Dec: two lines for price traps and the morning brief (page v10, C4 and G16) add about 270 more.
  // Sprint 5, milestone 2 (S5-W10, S5-W7): the spec adds one line and one command name to the workings, 156 characters.
  // Sprint 5, milestone 3 (S5-R2, S5-R4): "Correction: ..." in the list of app lines, and the sentence on proof and "not checked live" extended, 136 characters.
  // Sprint 5, milestone 4 (S5-L1, S5-L2): send_pdf named beside send_file (47 characters) and the one line on long results (197 with its line end), 244 characters.
  // Sprint 5, milestone 4 review (lead's decision 8): the line on long results now says where the edge is (what he keeps or looks at goes as a file, what he copies stays in the chat), 112 characters more.
  // Sprint 6, milestone 2 (S6-E9): the one line on errands in the workings, 264 characters with its line end.
  // Sprint 6, milestone 3 (S6-V9): the one line on logins in the workings (never ask for a password, PIN or card number; point to save_login), 229 characters with its line end.
  // Sprint 6, milestone 3 fixes (S6R-6 on his PC): the errand line says the app itself asks for a code or a login in the middle, so the task holds no stop rule for those, 147 characters.
  // Memory lane: one line for the diary look-up (recall) and no / command, about 200.
  // 26 Dec: a price question goes to live_price, 61 characters in the look-up line (a web page gave him a rate an hour and a half old).
  // 26 Dec (errands, a joke that leaned on him not to cancel): the one line that a card is his own choice, 162 characters with its line end.
  // 27 Dec: the brain called "web_search" without its prefix, which Claude Code does not know (194, both plays): 119 characters.
  // 28 Dec: "source?" after a web answer got "the link is in the message above" (250): 85 characters.
  // 29 Dec: "ping me when a new bitcoin news story is out" went to the news of his brief (215, both plays): what is a watcher and what is the brief's news, 130 characters, only where watchers are on.
  assert.ok(AGENT_PROMPT.length <= 12_040 + 650 + 280 + 156 + 136 + 244 + 112 + 264 + 229 + 147 + 200 + 110 + 61 + 162 + 119 + 85 + 130, `the prompt is now ${AGENT_PROMPT.length} characters`);
  // Nothing from his chat is wired in as a phrase to avoid.
  assert.ok(!/take your time|page is ready|broken on your side|one word|stil on/i.test(workings));
  // No "never say" list of its own: the only one is in his part.
  assert.ok(!/^[-\s]*never say\b/im.test(workings));
  const tools = handTools(['👍']);
  assert.match(tools.find((t) => t.name === 'send_file')!.description, /your words beside it stay a line or two/);
  assert.match(tools.find((t) => t.name === 'set_reminder')!.description, /That line is the confirmation/);
});

test('D-11 readFaults: one verdict per fault for the judge of LV-8; a fault judged twice counts as found; a missing one throws', () => {
  const out = 'MISREAD: NO - it said the page is still being written\n<QUIZ>: <NO> - no question\n3. REPEAT - NO - nothing sent yet\r';
  assert.deepEqual(readFaults(out, WAIT_FAULTS).map((v) => [v.fault, v.found]), [['MISREAD', false], ['QUIZ', false], ['REPEAT', false]]);
  assert.deepEqual(readFaults(`${out}\nMISREAD: YES - "take your time"`, WAIT_FAULTS).filter((v) => v.found).map((v) => v.fault), ['MISREAD']);
  assert.throws(() => readFaults('MISREAD: NO - fine', WAIT_FAULTS), /no verdict for QUIZ/);
  for (const f of WAIT_FAULTS) assert.ok(WAIT_PROMPT.includes(`${f}:`), f);
});
