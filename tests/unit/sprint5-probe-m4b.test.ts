import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { FEEL_ON, type Feel } from '../../src/feel.js';
import type { BrainOptions, BrainReply, Channel, ChatTurn, InboundMessage, OutboundMessage } from '../../src/types.js';
import type { HandsRunner } from '../../src/agent/agent-brain.js';
import type { ToolCall } from '../../src/agent/hands-host.js';
import { BrowserSlow, browserArgs, browserOnce, findBrowser, look, wrapHtml } from '../../src/picture.js';
import { PdfTooBig, archive, browserPrinter, pdfFits, pdfSeen, printArgs, wrapPrint, type Printer } from '../../src/pdf.js';
import { TelegramAdapter } from '../../src/channels/telegram.js';
import { Friend } from '../../src/followups.js';
import { FakeBrain, FakeChannel, msg } from './helpers.js';

// Independent checker "B", Sprint 5 milestone 4 (long results as files, S5-L1 to S5-L3): behaviour, the
// quality of what he gets, reliability. Each probe named LB<n> FAILS on the code as built and shows one
// defect; the ones marked "doubt closed" pass and are kept as proof that a doubt was looked at.
// Scripted brain and a fake chat app: a pre-check of the app's own rules. Rows marked "real browser"
// print with the PC's own browser and are skipped where there is none.

const OWNER = '1001';
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-15T18:30:00Z');
const LIVE: Feel = { ...FEEL_ON, burstMs: 0, bubbleMs: 0 };
const HAS_BROWSER = findBrowser() !== undefined;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Out {
  kind: 'text' | 'picture' | 'file';
  what: string;
  quotes: string | undefined;
}

class ProbeChannel extends FakeChannel {
  out: Out[] = [];
  files: { name: string; bytes: Uint8Array; caption: string | undefined }[] = [];
  override async send(m: OutboundMessage): Promise<string | undefined> {
    const id = await super.send(m);
    if (!m.silent) this.out.push({ kind: 'text', what: m.text, quotes: m.replyTo });
    return id;
  }
  async sendPhoto(_to: string, _image: Uint8Array, caption?: string, _channel?: Channel, replyTo?: string): Promise<string | undefined> {
    this.out.push({ kind: 'picture', what: caption ?? '', quotes: replyTo });
    return 'p';
  }
  async sendFile(_to: string, name: string, bytes: Uint8Array, caption?: string, _channel?: Channel, replyTo?: string): Promise<string | undefined> {
    this.files.push({ name, bytes, caption });
    this.out.push({ kind: 'file', what: name, quotes: replyTo });
    return 'f';
  }
  async remove(): Promise<void> {}
  async react(): Promise<void> {}
}

type RunOpts = BrainOptions & { call: ToolCall };
type Script = (call: ToolCall, history: ChatTurn[], opts: RunOpts) => Promise<string>;

class ProbeHands implements HandsRunner {
  steps: Script[] = [];
  runs: { history: ChatTurn[]; note: string }[] = [];
  async run(history: ChatTurn[], opts: RunOpts): Promise<BrainReply> {
    this.runs.push({ history, note: opts.note ?? '' });
    const step = this.steps.shift() ?? (async () => 'ok');
    const stopped = new Promise<never>((_, reject) => {
      if (opts.signal?.aborted) reject(new Error('stopped'));
      opts.signal?.addEventListener('abort', () => reject(new Error('stopped')));
    });
    const text = await Promise.race([step(opts.call, history, opts), stopped]);
    return { text, model: 'fake-hands', inputTokens: 1, outputTokens: 1 };
  }
}

const tryCall = async (call: ToolCall, name: string, args: Record<string, unknown>): Promise<string> => {
  try {
    return await call(name, args);
  } catch (e) {
    return `REFUSED: ${e instanceof Error ? e.message : ''}`;
  }
};

/** Bytes shaped like what the browser writes. */
function fakePdf(pages: number): Uint8Array {
  const page = (i: number) => `${i + 3} 0 obj\n<</Type /Page\n/MediaBox [0 0 594.95996 841.91998]\n/Contents 2 0 R\n/Parent 1 0 R>>\nendobj\n`;
  return new Uint8Array(Buffer.from(`%PDF-1.4\n1 0 obj\n<</Type /Pages\n/Count ${pages}>>\nendobj\n2 0 obj\n<</Length 12>> stream\nBT (x) Tj ET\nendstream\nendobj\n${Array.from({ length: pages }, (_v, i) => page(i)).join('')}\n%%EOF\n`, 'latin1'));
}

async function paired(opts: { pdf?: Printer; channel?: ProbeChannel } = {}) {
  const store = new Store(':memory:');
  const brain = new FakeBrain();
  brain.delayMs = 1;
  const hands = new ProbeHands();
  const channel = opts.channel ?? new ProbeChannel();
  const printed: string[] = [];
  const app = new App(store, brain, channel, () => T0, {
    timeZone: TZ,
    feel: LIVE,
    hands,
    friend: new Friend(store, TZ, () => T0),
    picture: async () => new Uint8Array(400).fill(7),
    pdf: opts.pdf ?? (async (html) => (printed.push(html), fakePdf(2))),
    earlyCheck: false,
  });
  await app.start();
  const code = app.gate.newPairingCode();
  await app.enqueue(msg(OWNER, '/start'));
  await app.enqueue(msg(OWNER, code));
  const from = channel.out.length;
  const shown = () => channel.out.slice(from).map((o) => [o.kind, o.what, o.quotes]);
  return { store, brain, hands, channel, app, printed, shown };
}

let ids = 7000;
const say = (text: string, more: Partial<InboundMessage> = {}): InboundMessage => ({ ...msg(OWNER, text), messageId: String(++ids), ...more });
const latin = (pdf: Uint8Array): string => Buffer.from(pdf).toString('latin1');
/** A one-pixel image written into the page: it stands in the PDF only when the place it sits at is on the sheet. */
const PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const hasImage = (pdf: Uint8Array): boolean => /\/Subtype\s*\/Image\b/.test(latin(pdf));
const sheets = (n: number, extra = ''): string => `<style>p{margin:0;font:14pt sans-serif}</style>${Array.from({ length: n }, (_v, i) => `<p${i < n - 1 ? ' style="break-after:page"' : ''}>Sheet ${i + 1} ${extra}</p>`).join('')}`;

// ---------------------------------------------------------------------------------------------
// Defects: each of these fails on the code as built
// ---------------------------------------------------------------------------------------------

test('LB1 (S5-L1, the PDF as he sees it): a page laid out wider than the sheet is not sent with its right side cut off (real browser)', { skip: !HAS_BROWSER, timeout: 90_000 }, async () => {
  const print = browserPrinter();
  // The mark sits at the right edge of the page's own layout. Control: at 980 px the browser shrinks the page onto the sheet and the mark is printed.
  const page = (w: number) => `<style>body{margin:0;font:12pt Arial,sans-serif}</style><div style="width:${w}px;display:flex;justify-content:space-between;border:1px solid #000;box-sizing:border-box"><span>Feature</span><span>Verdict <img src="${PX}" width="20" height="20"></span></div>`;
  assert.ok(hasImage(await print(page(980), 't')), 'control: a page 980 px wide is printed whole');
  // 1080 px is the width the picture tool draws at, and the tool tells the brain to write the page "as for a picture".
  // Through the app: either the right side is in the PDF that goes out, or nothing goes out and the tool says why.
  const s = await paired({ pdf: print });
  let told = '';
  s.hands.steps.push(async (call) => ((told = await tryCall(call, 'send_pdf', { name: 'compare', html: page(1080) })), 'done'));
  await s.app.enqueue(say('compare them, full table, as a pdf'));
  await s.app.idle();
  const sent = s.channel.files[0];
  assert.ok(sent ? hasImage(sent.bytes) : /wide|width|landscape/i.test(told), `the PDF went out with its right side cut off, and the brain was told: ${told}`);
});

test('LB2 (L1-c): the page count is the PDF\'s own: a link whose address holds /Type/Page is not counted as a page (real browser)', { skip: !HAS_BROWSER, timeout: 90_000 }, async () => {
  const print = browserPrinter();
  const link = '<a href="https://docs.example.com/Type/Page">the docs</a>';
  const three = await print(sheets(3, link), 't');
  assert.equal(pdfSeen(three).pages, 3, 'three sheets, one link on each');
  // A legitimate five-sheet PDF with a list of such links was once refused as "over 20 pages" (a limit that is gone since 25 Dec).
  const five = await print(sheets(5, Array.from({ length: 4 }, () => link).join(' ')), 't');
  assert.equal(pdfFits(five), 5);
});

test('LB3 (S5-L1, choice 14): what goes out is A4, whatever sheet the page\'s own @page rule asks for (real browser)', { skip: !HAS_BROWSER, timeout: 90_000 }, async () => {
  const s = await paired({ pdf: browserPrinter() });
  // One sheet four metres long: it holds what would be fourteen A4 sheets and counts as one page.
  const html = `<style>@page{size:210mm 4000mm;margin:10mm}div{height:270mm;border:1px solid #333;margin:0 0 10mm;font:14pt sans-serif}</style>${Array.from({ length: 14 }, (_v, i) => `<div>Part ${i + 1}</div>`).join('')}`;
  let told = '';
  s.hands.steps.push(async (call) => ((told = await tryCall(call, 'send_pdf', { name: 'long', html })), 'done'));
  await s.app.enqueue(say('the whole plan as a pdf'));
  await s.app.idle();
  const sent = s.channel.files[0];
  assert.ok(sent === undefined || pdfSeen(sent.bytes).a4, `a PDF that is not A4 was sent (${sent ? /\/MediaBox\s*\[[^\]]*\]/.exec(latin(sent.bytes))?.[0] : ''})`);
  assert.ok(sent !== undefined || /A4/.test(told), `refused without saying that the sheet must be A4: ${told}`);
});

test('LB4 (L1-d): a name in his own script reaches Telegram as a name, not as a row of underscores', async () => {
  const real = globalThis.fetch;
  const wire: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    const f = (init?.body as FormData).get('document');
    if (f && typeof f !== 'string') wire.push((f as File).name);
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  }) as typeof fetch;
  try {
    const tg = new TelegramAdapter('T');
    class Wire extends ProbeChannel {
      override async sendFile(to: string, name: string, bytes: Uint8Array, caption?: string, channel?: Channel, replyTo?: string): Promise<string | undefined> {
        await super.sendFile(to, name, bytes, caption, channel, replyTo);
        return tg.sendFile(to, name, bytes, caption, channel, replyTo);
      }
    }
    const s = await paired({ channel: new Wire() });
    const told: string[] = [];
    s.hands.steps.push(async (call) => {
      for (const name of ['जयपुर यात्रा', 'ਜੈਪੁਰ']) told.push(await tryCall(call, 'send_pdf', { name, html: '<h1>जयपुर</h1>' }));
      return '';
    });
    await s.app.enqueue(say('जयपुर का प्लान pdf में भेजो'));
    await s.app.idle();
    // The app's own rule (L1-d): a name with no letter or digit names nothing. What Telegram is given must keep to it,
    // or the call is refused; it is not sent as "_____ ______.pdf".
    assert.equal(wire.length + told.filter((t) => t.startsWith('REFUSED')).length, 2);
    for (const name of wire) assert.match(name, /[\p{L}\p{N}].*\.pdf$/u, `sent to Telegram as "${name}"`);
    // The same in the line later runs read.
    for (const row of s.store.recentMessages(10).filter((r) => r.text.startsWith('[file sent'))) assert.match(row.text, /^\[file sent: [^|]*[\p{L}\p{N}][^|]*\.pdf \|/u, row.text);
  } finally {
    globalThis.fetch = real;
  }
});

test('LB5 (L1-c, "the tool says what to do"): a PDF over 10 MB from a page with no image in it is not blamed on images', async () => {
  // Measured with the real browser: a page can carry at most 400,000 characters, so images written into it cannot reach 10 MB.
  // What does: effects the browser prints as bitmaps (60 cards with a gradient, a box shadow and filter:drop-shadow came to
  // more than 10 MB in 7.8 s; 40 with filter:blur in 4.3 s). The advice the brain gets has to fit that page.
  const s = await paired({ pdf: async () => Promise.reject(new PdfTooBig('bytes', 0, 14_000_000)) });
  let told = '';
  const html = '<style>.c{filter:drop-shadow(0 0 8px #000);background:linear-gradient(#fde68a,#f97316);box-shadow:0 10px 30px #0006}</style><div class="c">Day 1</div>';
  s.hands.steps.push(async (call) => ((told = await tryCall(call, 'send_pdf', { name: 'plan', html })), 'done'));
  await s.app.enqueue(say('the plan as a pdf'));
  await s.app.idle();
  assert.match(told, /^REFUSED: The PDF was not sent/);
  assert.match(told, /filter|shadow|blur|effect/i, `the only advice is about images, and the page has none: ${told}`);
});

test('LB6 (S5-L1 / S5-L2, the "[file sent ...]" line the brain reads): a question about what the PDF said can be answered from the chat the next run is given', async () => {
  const s = await paired();
  s.hands.steps.push(async (call) => {
    await call('send_pdf', { name: 'jaipur-3-days', html: '<h1>Jaipur in 3 days</h1><h2>Day 2</h2><p>Lunch at Laxmi Misthan Bhandar, then City Palace at 15:00.</p>', caption: 'three days, day by day' });
    return 'the fort first, it gets crowded by ten';
  });
  await s.app.enqueue(say('make me a 3 day jaipur itinerary as a pdf'));
  await s.app.idle();
  assert.equal(s.channel.files.length, 1);
  // With S5-L2 the long answer lives in the file only. The next run starts with no memory of the run before:
  // all it has is the chat and its note.
  s.hands.steps.push(async () => 'city palace at three');
  await s.app.enqueue(say('day 2 pe lunch kahan tha?'));
  await s.app.idle();
  const given = JSON.stringify(s.hands.runs.at(-1));
  assert.match(given, /\[file sent: jaipur-3-days\.pdf/, 'control: the line about the file is in the chat');
  assert.match(given, /Laxmi Misthan Bhandar/, 'nothing of what the PDF said is in front of the next run: it can only guess, or write a second plan that differs from the one he has');
});

test('LB10 (S5-L2 with L1-e): where a picture or PDF cannot be sent (WhatsApp, or no browser on the PC) the run is told so at its start, not after it has written the whole page', async () => {
  // S5-L2 now sends every long result to send_picture or send_pdf. Both are refused on WhatsApp and without a browser, but only
  // once the call arrives, which is after the brain has written the page (minutes, by the spec's own open item). The note of a
  // run already says what is not there ("Web lookup: not available now"); it says nothing about this.
  const cannot = /(picture|PDF)[^.\n]*(not|cannot|can't|no )/i;
  {
    const s = await paired();
    s.store.setOwner('whatsapp', '919800000000', T0);
    let told = '';
    s.hands.steps.push(async (call) => ((told = await tryCall(call, 'send_pdf', { name: 'plan', html: '<b>x</b>' })), 'here is the plan as text'));
    await s.app.enqueue({ channel: 'whatsapp', senderId: '919800000000', text: 'plan me 3 days in jaipur', at: T0, messageId: 'w1' });
    await s.app.idle();
    assert.match(told, /^REFUSED: This chat app cannot take a file from here/, 'control: on WhatsApp the PDF is refused');
    assert.match(s.hands.runs[0]!.note, cannot, 'on WhatsApp the run learns it only from the refusal');
  }
  {
    const store = new Store(':memory:');
    const hands = new ProbeHands();
    const channel = new ProbeChannel();
    // No browser on the PC: neither a picture nor a PDF can be made, as src/main.ts sets it up then.
    const app = new App(store, new FakeBrain(), channel, () => T0, { timeZone: TZ, feel: LIVE, hands, friend: new Friend(store, TZ, () => T0), earlyCheck: false });
    await app.start();
    const code = app.gate.newPairingCode();
    await app.enqueue(msg(OWNER, '/start'));
    await app.enqueue(msg(OWNER, code));
    let told = '';
    hands.steps.push(async (call) => ((told = await tryCall(call, 'send_pdf', { name: 'plan', html: '<b>x</b>' })), 'here is the plan as text'));
    await app.enqueue(say('plan me 3 days in jaipur'));
    await app.idle();
    assert.match(told, /^REFUSED: No browser was found/, 'control: without a browser the PDF is refused');
    assert.match(hands.runs[0]!.note, cannot, 'without a browser the run learns it only from the refusal');
  }
});

// ---------------------------------------------------------------------------------------------
// Doubts closed: these pass
// ---------------------------------------------------------------------------------------------

test('LB7 doubt closed (L1, stop and retry): work stopped from another message while the PDF is printed sends nothing, even when the print finishes anyway; a "PC too busy" print sent again goes out once', async () => {
  // A printer that does not hear the stop and hands its PDF over afterwards.
  {
    let began = false;
    let finish: (pdf: Uint8Array) => void = () => {};
    const deaf: Printer = () => new Promise((done) => ((began = true), (finish = done)));
    const s = await paired({ pdf: deaf });
    let told = '';
    s.hands.steps.push(async (call) => ((told = await tryCall(call, 'send_pdf', { name: 'jaipur', html: '<b>x</b>' })), 'here it is'));
    let stop = '';
    s.hands.steps.push(async (call) => ((stop = await tryCall(call, 'stop_job', {})), 'ok, udaipur it is'));
    const first = s.app.enqueue(say('jaipur plan as a pdf'));
    for (let i = 0; i < 200 && !began; i++) await sleep(5);
    assert.ok(began);
    await s.app.enqueue(say('not jaipur, udaipur'));
    finish(fakePdf(2));
    await first;
    await s.app.idle();
    assert.match(stop, /^Stopped\./, 'control: the work was stopped from the second message');
    assert.equal(s.channel.files.length, 0, 'the stopped work still sent its PDF');
    assert.ok(told === '' || /He stopped this/.test(told), told);
    assert.ok(!s.store.recentMessages(20).some((r) => r.text.startsWith('[file sent')));
    assert.ok(!s.channel.out.some((o) => o.what === 'here it is'));
  }
  // The PC too busy once: the brain sends the same page again, as it is told to. One file, one line in the chat.
  {
    let n = 0;
    const s = await paired({ pdf: async () => (++n === 1 ? Promise.reject(new BrowserSlow()) : fakePdf(3)) });
    const told: string[] = [];
    s.hands.steps.push(async (call) => {
      told.push(await tryCall(call, 'send_pdf', { name: 'plan', html: '<b>x</b>', caption: 'the plan' }));
      told.push(await tryCall(call, 'send_pdf', { name: 'plan', html: '<b>x</b>', caption: 'the plan' }));
      return '';
    });
    await s.app.enqueue(say('the plan as a pdf'));
    await s.app.idle();
    assert.match(told[0]!, /^REFUSED: The PC was too busy/);
    assert.match(told[1]!, /^The file is in the chat now/);
    assert.equal(s.channel.files.length, 1);
    assert.equal(s.store.recentMessages(20).filter((r) => r.text.startsWith('[file sent')).length, 1);
    assert.equal(s.hands.runs.length, 1, 'the run was not started again');
  }
});

test('LB8 doubt closed (L1, two PDFs and a picture in one run, beside another message being answered): each goes out once, in order, and only the first quotes', async () => {
  const s = await paired();
  let go = () => {};
  const wait = new Promise<void>((r) => (go = r));
  s.hands.steps.push(async (call) => {
    await wait;
    await call('send_pdf', { name: 'jaipur', html: '<b>1</b>', caption: 'the plan' });
    await call('send_picture', { html: '<b>2</b>', caption: 'at a glance' });
    await call('send_pdf', { name: 'packing', html: '<b>3</b>' });
    return 'all three';
  });
  s.hands.steps.push(async () => 'about a minute');
  const job = say('jaipur plan and a packing list as pdfs, and a picture of the route');
  const a = s.app.enqueue(job);
  await sleep(15);
  await s.app.enqueue(say('how long?'));
  go();
  await a;
  await s.app.idle();
  assert.deepEqual(s.shown().slice(1), [
    ['file', 'jaipur.pdf', job.messageId],
    ['picture', 'at a glance', undefined],
    ['file', 'packing.pdf', undefined],
    ['text', 'all three', undefined],
  ]);
  assert.deepEqual(s.printed, ['<b>1</b>', '<b>3</b>']);
  assert.equal(s.store.recentMessages(20).filter((r) => r.text.startsWith('[file sent')).length, 2);
});

test('LB9 doubt closed (L1, the M10 lesson): on a PC in dark mode a page with a "prefers dark" rule still prints light, while its picture would be drawn dark (real browser, Linux build machine)', { skip: !HAS_BROWSER || process.platform !== 'linux', timeout: 90_000 }, async () => {
  const bin = findBrowser()!;
  // In dark mode the page turns black and shows its image; in light mode the image is not there at all.
  const html = `<!doctype html><html><head><meta name="color-scheme" content="light dark"><style>.d{display:none}@media (prefers-color-scheme: dark){html,body{background:#000}.d{display:block}}</style></head><body><p>plan</p><img class="d" src="${PX}" width="40" height="40"></body></html>`;
  const dark = (args: string[]): string[] => [...args.slice(0, -1), '--force-dark-mode', args.at(-1)!];
  // Control: the flag does put this browser in dark mode. An empty page with the same rule paints nothing in light mode
  // and paints its black background with the flag.
  const size = { width: 300, height: 200 };
  const empty = '<!doctype html><html><head><meta name="color-scheme" content="light dark"><style>@media (prefers-color-scheme: dark){html,body{background:#000}}</style></head><body></body></html>';
  const shot = async (flag: boolean) => {
    const png = await browserOnce(bin, { name: 'page.html', text: wrapHtml(empty, size) }, 'page.png', (h, o, p) => (flag ? dark(browserArgs(h, o, p, size)) : browserArgs(h, o, p, size)));
    return png ? look(png)?.unpainted : undefined;
  };
  assert.deepEqual([await shot(false), await shot(true)], [true, false], 'control: with the flag a picture of the page is drawn dark');
  const pdfLight = await browserOnce(bin, { name: 'page.mhtml', text: archive(wrapPrint(html, 't')) }, 'page.pdf', printArgs);
  const pdfDark = await browserOnce(bin, { name: 'page.mhtml', text: archive(wrapPrint(html, 't')) }, 'page.pdf', (h, o, p) => dark(printArgs(h, o, p)));
  assert.ok(pdfLight && pdfDark);
  assert.equal(hasImage(pdfLight), false, 'control: in light mode the dark-only image is not printed');
  assert.equal(hasImage(pdfDark), false, 'the print took the page\'s dark-mode rule on a PC in dark mode');
});
