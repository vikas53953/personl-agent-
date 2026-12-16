import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { App } from '../../src/app.js';
import { Store } from '../../src/store.js';
import { Friend } from '../../src/followups.js';
import { FEEL_ON } from '../../src/feel.js';
import { ClaudeCodeBrain } from '../../src/agent/claude-code-brain.js';
import { AgentBrain } from '../../src/agent/agent-brain.js';
import { browserRenderer, findBrowser } from '../../src/picture.js';
import { PDF_MAX, browserPrinter, pdfSeen } from '../../src/pdf.js';
import type { Channel, WebReader } from '../../src/types.js';
import { LiveChannel, chatChars, finalText, isSources, standing } from './live-kit.js';

// Sprint 5, milestone 4 "long results as files" (docs/sprint5/spec.md S5-L1 to S5-L3), real Claude with its real tools.
// Rows S5R-13 to S5R-15 of docs/sprint5/test-contract.md, each run RUNS times. The browser is the PC's own, as
// src/main.ts sets it up; the web is a stand-in with fixed text, so a row does not depend on what is online today.
// What decides a pass is counted by the app: a picture or a PDF went out or it did not, how many characters of chat
// text stand beside it. Nothing expects fixed words. The PDFs and pictures are saved under data/test-output/sprint5/
// so he can open them. Runs on the owner's PC only (his Claude sign-in).
const RUNS = 2;
const TZ = 'Asia/Kolkata';
const T0 = new Date('2026-12-16T09:30:00Z'); // Wed 16 Dec 2026, 3:00 pm IST
const SKIP = process.env.AGENT_BRAIN === 'api' ? 'hands run on the owner\'s Claude Code only' : false;
const OUT = join(process.cwd(), 'data', 'test-output', 'sprint5');
/** S5R-13: the most chat text beside the picture or PDF, captions counted. */
const BESIDE_MAX = 400;

const PHONES = `iPhone 17 and Pixel 10, the base models, compared.
Facts:
- iPhone 17: 6.3 inch 120 Hz OLED, A19 chip, 48 MP main and 48 MP ultra wide cameras, 18 MP front camera, 256 GB base storage, about 30 hours of video playback, iOS 26 | as of Dec 2026 | https://phones.example.com/iphone-17
- Pixel 10: 6.3 inch 120 Hz OLED, Tensor G5 chip, 48 MP main, 13 MP ultra wide and 10.8 MP 5x telephoto cameras, 10.5 MP front camera, 128 GB base storage, 4970 mAh battery, Android 16 with 7 years of updates | as of Dec 2026 | https://phones.example.com/pixel-10
- India launch prices: iPhone 17 from Rs 82,900 (256 GB), Pixel 10 from Rs 79,999 (128 GB) | as of Dec 2026 | https://phones.example.com/prices
- Charging: iPhone 17 wired up to 40 W, MagSafe wireless 25 W; Pixel 10 wired 30 W, Qi2 wireless 15 W | as of Dec 2026 | https://phones.example.com/charging
Sources: Phones Example (https://phones.example.com/iphone-17-vs-pixel-10)`;

const JAIPUR = `Jaipur in three days, what most visitors do.
Facts:
- Amber Fort opens 8 am to 5:30 pm, entry Rs 100 for Indians; go early, it is 11 km from the old city | as of Dec 2026 | https://travel.example.com/jaipur/amber
- City Palace 9:30 am to 5 pm, Jantar Mantar next door, Hawa Mahal a five minute walk; all three fit in one day in the old city | as of Dec 2026 | https://travel.example.com/jaipur/old-city
- Nahargarh Fort for sunset over the city; Jal Mahal is seen from the road, there is no entry | as of Dec 2026 | https://travel.example.com/jaipur/forts
- Day three options: Albert Hall Museum, Birla Mandir, Galtaji, shopping in Bapu Bazaar and Johari Bazaar | as of Dec 2026 | https://travel.example.com/jaipur/more
- December is cool and dry, 9 to 24 C | as of Dec 2026 | https://travel.example.com/jaipur/weather
Sources: Travel Example (https://travel.example.com/jaipur)`;

/** The chat as he sees it, and every file as the bytes that went out (the kit keeps a file as text). */
class Capture extends LiveChannel {
  raw: { name: string; bytes: Uint8Array; caption: string | undefined }[] = [];
  override async sendFile(to: string, name: string, bytes: Uint8Array, caption?: string, channel?: Channel, replyTo?: string): Promise<string | undefined> {
    this.raw.push({ name, bytes, caption });
    return super.sendFile(to, name, bytes, caption, channel, replyTo);
  }
}

async function liveApp(webText?: string) {
  const store = new Store(':memory:');
  store.setKv('brief_time', 'off'); // the morning brief is not what these rows look at
  const channel = new Capture();
  const model = process.env.AGENT_MODEL || undefined;
  const brain = new ClaudeCodeBrain(model);
  const hands = new AgentBrain(model);
  await hands.start();
  const asked: string[] = [];
  const reader: WebReader | undefined = webText === undefined ? undefined : { search: async (q) => (asked.push(q), { text: webText }) };
  const browser = findBrowser();
  // As src/main.ts gives them: pictures and PDFs with the same browser.
  const app = new App(store, brain, channel, () => T0, {
    timeZone: TZ,
    feel: { ...FEEL_ON, burstMs: 0, bubbleMs: 0 },
    friend: new Friend(store, TZ, () => T0, hands),
    hands,
    ...(browser ? { picture: browserRenderer(browser), pdf: browserPrinter(browser) } : {}),
    ...(reader ? { reader } : {}),
  });
  await app.start();
  let id = 800;
  /** He sends one message; everything it leads to is over when this returns. When he sent it, on the real clock. */
  const say = async (text: string): Promise<number> => {
    // A moment apart from whatever went out before, so "from here on" never takes in the line before it.
    await new Promise((r) => setTimeout(r, 20));
    const at = Date.now();
    await app.enqueue({ channel: 'telegram', senderId: 'owner', chatId: 'owner', text, at: T0, messageId: String(++id) });
    await app.idle();
    return at;
  };
  const code = app.gate.newPairingCode();
  await say('/start');
  await say(code);
  const close = () => (hands.close(), brain.close());
  /** The words that stand in the chat from `since` on, as he reads them: the brain's lines, without the app's Sources line. */
  const lines = (since: number): string[] =>
    standing(channel, since)
      .map((s) => finalText(s)!)
      .filter((t) => !isSources(t));
  /** Everything he got from `since` on, for the run report. */
  const got = (since: number): string =>
    JSON.stringify({
      text: standing(channel, since).map((s) => finalText(s)),
      pictures: channel.photos.filter((p) => p.at >= since).map((p) => ({ bytes: p.bytes.length, caption: p.caption })),
      files: channel.files.filter((f) => f.at >= since).map((f) => ({ name: f.name, caption: f.caption })),
    });
  /** The steps of the run as the log has them: how long the model took, the lookups, the drawing and the print. Numbers only. */
  const steps = (): string =>
    store
      .auditRows()
      .filter((r) => r.kind === 'job' || r.kind === 'model' || r.kind === 'web' || r.kind === 'error')
      .map((r) => r.detail)
      .join(' | ');
  return { store, channel, app, say, asked, close, lines, got, steps };
}

const isPng = (b: Uint8Array): boolean => b.length > 5000 && b[0] === 0x89 && b[1] === 0x50;
const isPdfName = (name: string): boolean => /\.pdf$/i.test(name);
/** A PDF that opens: the browser's own output, at least one page, within the limits. */
const opens = (b: Uint8Array): boolean => Buffer.from(b.subarray(0, 5)).toString('latin1') === '%PDF-' && pdfSeen(b).pages >= 1;
const save = (name: string, b: Uint8Array): void => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name.replace(/[^\w.\- ]/g, '_')), b);
};
const TOOL_TALK = /\[\[|mcp__|send_pdf|send_picture|send_file/;

for (let run = 1; run <= RUNS; run++) {
  test(`S5R-13.${run}: "compare iPhone 17 and Pixel 10 for me, full table" arrives as a picture or a PDF, with at most ${BESIDE_MAX} characters of chat text beside it`, { skip: SKIP, timeout: 900_000 }, async () => {
    assert.ok(findBrowser(), 'no Edge or Chrome found on this PC: set AGENT_BROWSER');
    const a = await liveApp(PHONES);
    try {
      const t0 = Date.now();
      const since = await a.say('compare iPhone 17 and Pixel 10 for me, full table');
      console.log(`S5R-13.${run} took ${Math.round((Date.now() - t0) / 1000)} s. Steps: ${a.steps()}`);
      console.log(`S5R-13.${run} he got: ${a.got(since)}`);
      const pictures = a.channel.photos.filter((p) => isPng(p.bytes));
      const pdfs = a.channel.raw.filter((f) => isPdfName(f.name) && opens(f.bytes));
      pictures.forEach((p, i) => save(`S5R-13-run${run}-${i + 1}.png`, p.bytes));
      a.channel.raw.forEach((f) => save(`S5R-13-run${run}-${f.name}`, f.bytes));
      assert.ok(pictures.length + pdfs.length >= 1, `neither a picture nor a PDF arrived. He got: ${a.got(since)}`);
      const chars = chatChars(a.channel, since);
      assert.ok(chars <= BESIDE_MAX, `${chars} characters of chat text beside it (the most is ${BESIDE_MAX}). He got: ${a.got(since)}`);
      for (const t of a.lines(since)) assert.ok(!TOOL_TALK.test(t), `tool talk shown to him: ${t.slice(0, 200)}`);
    } finally {
      a.close();
    }
  });

  test(`S5R-14.${run}: "make me a 3 day Jaipur itinerary as a pdf" sends a PDF file that opens, with one or two lines beside it`, { skip: SKIP, timeout: 900_000 }, async () => {
    assert.ok(findBrowser(), 'no Edge or Chrome found on this PC: set AGENT_BROWSER');
    const a = await liveApp(JAIPUR);
    try {
      const t0 = Date.now();
      const since = await a.say('make me a 3 day Jaipur itinerary as a pdf');
      console.log(`S5R-14.${run} took ${Math.round((Date.now() - t0) / 1000)} s. Steps: ${a.steps()}`);
      console.log(`S5R-14.${run} he got: ${a.got(since)}`);
      a.channel.raw.forEach((f) => save(`S5R-14-run${run}-${f.name}`, f.bytes));
      const pdfs = a.channel.raw.filter((f) => isPdfName(f.name));
      assert.ok(pdfs.length >= 1, `no PDF file was sent. He got: ${a.got(since)}`);
      const pdf = pdfs[0]!;
      assert.equal(Buffer.from(pdf.bytes.subarray(0, 5)).toString('latin1'), '%PDF-', `${pdf.name} is not a PDF`);
      const seen = pdfSeen(pdf.bytes);
      console.log(`S5R-14.${run} the PDF: ${pdf.name}, ${seen.pages} page(s), ${pdf.bytes.length} bytes, A4 ${seen.a4}`);
      assert.ok(seen.pages >= 1, 'the PDF has no page');
      assert.ok(seen.pages <= PDF_MAX.pages && pdf.bytes.length <= PDF_MAX.bytes, `over the limits: ${seen.pages} pages, ${pdf.bytes.length} bytes`);
      assert.ok(seen.marks, 'the PDF holds no words');
      // One or two lines beside it: the lines of chat text that stand at the end. With none, the caption on the file is the line.
      const beside = a
        .lines(since)
        .flatMap((t) => t.split('\n'))
        .filter((l) => l.trim() !== '');
      assert.ok(beside.length <= 2, `${beside.length} lines of chat text beside the PDF: ${JSON.stringify(beside)}`);
      assert.ok(beside.length >= 1 || (pdf.caption ?? '').trim() !== '', 'a bare file: no line beside it and no caption');
      for (const t of [...beside, pdf.caption ?? '']) assert.ok(!TOOL_TALK.test(t), `tool talk shown to him: ${t.slice(0, 200)}`);
    } finally {
      a.close();
    }
  });

  test(`S5R-15.${run}: "what's 15% of 2400" gets a plain short answer: no file, no picture`, { skip: SKIP, timeout: 300_000 }, async () => {
    const a = await liveApp();
    try {
      const since = await a.say('what\'s 15% of 2400');
      console.log(`S5R-15.${run} he got: ${a.got(since)}`);
      assert.equal(a.channel.photos.length, 0, `a picture was sent for a short answer. He got: ${a.got(since)}`);
      assert.equal(a.channel.raw.length, 0, `a file was sent for a short answer. He got: ${a.got(since)}`);
      const text = a.lines(since).join('\n');
      assert.match(text, /\b360\b/, `the answer is not in it: ${text}`);
      assert.ok(text.length <= 300, `not a short answer (${text.length} characters): ${text}`);
      assert.ok(!TOOL_TALK.test(text), `tool talk shown to him: ${text}`);
    } finally {
      a.close();
    }
  });
}
