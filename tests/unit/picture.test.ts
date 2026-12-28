import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';
import { BLANK_INK, BlankPicture, UNPAINTED_RGB, browserRenderer, drawBest, findBrowser, otherBrowser, fitHeight, inkShare, look, pageKind, rowMarks, wrapHtml, type Motion } from '../../src/picture.js';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// M10: an "animated infographic" came out as a blank white picture, twice. The browser takes the
// picture at the first frame, when a page that fades or slides in still shows nothing.
// These tests draw animated pages the way a model writes them and look at the pixels.

const HAS_BROWSER = findBrowser() !== undefined;

/** A PNG of the given size, 8-bit RGB, every row unfiltered. paint(x, y) gives the colour. */
function png(w: number, h: number, paint: (x: number, y: number) => [number, number, number]): Uint8Array {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) raw.set(paint(x, y), y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    return Buffer.concat([len, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)]); // the reader does not check the CRC
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

test('M10-pic-1: the ink measure: a flat colour and a smooth gradient are blank, a box is not, an unknown file is not judged', () => {
  assert.equal(inkShare(png(200, 200, () => [255, 255, 255])), 0);
  assert.equal(inkShare(png(200, 200, (x, y) => [x, y, 128])), 0, 'a smooth gradient is background, not content');
  const box = inkShare(png(200, 200, (x, y) => (x > 50 && x < 150 && y > 50 && y < 150 ? [0, 0, 0] : [255, 255, 255])));
  assert.ok(box !== undefined && box > BLANK_INK, `a black box on white counts as content (${box})`);
  assert.equal(inkShare(new Uint8Array([1, 2, 3])), undefined);
  assert.equal(inkShare(new Uint8Array(0)), undefined);
});

const FLAT = png(100, 100, () => [255, 255, 255]);
/** The frame was not drawn yet: every pixel is the outer page's own background. */
const UNPAINTED = png(100, 100, () => [...UNPAINTED_RGB]);
const FULL = png(100, 100, (x, y) => ((x >> 2) % 2 === (y >> 2) % 2 ? [0, 0, 0] : [255, 255, 255]));
const THIN = png(400, 400, (x, y) => (x > 100 && x < 120 && y > 100 && y < 120 ? [0, 0, 0] : [255, 255, 255]));
const GRADIENT = png(200, 200, (x, y) => [255 - y, 136, y]);
const CARD = png(100, 100, () => [232, 93, 4]);
const script = (...out: Uint8Array[]) => {
  const asked: Motion[] = [];
  return { asked, draw: async (m: Motion) => (asked.push(m), out.shift() ?? UNPAINTED) };
};

test('M10-pic-1b: a picture taken before the frame was drawn (all the outer page\'s own background) is drawn again, and the first real one is sent', async () => {
  const s = script(UNPAINTED, UNPAINTED, FULL);
  assert.equal(await drawBest(s.draw), FULL);
  assert.deepEqual(s.asked, ['end', 'end', 'end']);
  const n = script();
  await assert.rejects(drawBest(n.draw), BlankPicture, 'a frame that never got drawn is refused');
  assert.deepEqual(n.asked, ['end', 'end', 'end', 'end', 'end'], 'after a few tries');
  const seen = look(UNPAINTED)!;
  assert.equal(seen.unpainted, true);
  assert.equal(look(FLAT)!.unpainted, false, 'a white page the model drew is not taken for an undrawn frame');
  assert.equal(look(png(100, 100, (x, y) => (x === 50 && y === 50 ? [0, 0, 0] : [...UNPAINTED_RGB])))!.unpainted, false, 'one pixel of the page is enough');
});

test('M10-pic-1c: a moving page still undrawn after the tries at the finished frame is drawn with motion off; still undrawn: refused, nothing is sent', async () => {
  const s = script(UNPAINTED, UNPAINTED, UNPAINTED, UNPAINTED, UNPAINTED, FULL);
  assert.equal(await drawBest(s.draw, { moving: true }), FULL);
  assert.deepEqual(s.asked, ['end', 'end', 'end', 'end', 'end', 'off']);
  const none = script();
  await assert.rejects(drawBest(none.draw, { moving: true }), BlankPicture);
  assert.deepEqual(none.asked, ['end', 'end', 'end', 'end', 'end', 'off', 'off'], 'a bounded number of tries');
});

test('M10-pic-1d: a thin picture of a moving page is compared with motion off and the fuller one is kept; a full one is sent at once', async () => {
  const thin = inkShare(THIN)!;
  assert.ok(thin > BLANK_INK && thin < 0.003, `the thin sample is thin but not blank (${thin})`);
  const thinFirst = script(THIN, FULL);
  assert.equal(await drawBest(thinFirst.draw, { moving: true }), FULL);
  const thinBoth = script(THIN, THIN);
  assert.equal(await drawBest(thinBoth.draw, { moving: true }), THIN, 'thin but not blank: it is sent');
  const full = script(FULL);
  assert.equal(await drawBest(full.draw, { moving: true }), FULL);
  assert.deepEqual(full.asked, ['end'], 'one start of the browser for a normal picture');
  const still = script(THIN);
  assert.equal(await drawBest(still.draw), THIN);
  assert.deepEqual(still.asked, ['end'], 'a page with no motion is not drawn again with motion off: it would come out the same');
});

test('M10-pic-1e: a gradient and a flat colour card are pictures, sent after one drawing; one flat colour is refused only when the page has words or draws nothing', async () => {
  for (const [name, pic] of [['gradient', GRADIENT], ['colour card', CARD], ['tiny text', THIN]] as const) {
    const s = script(pic);
    assert.equal(await drawBest(s.draw), pic, name);
    assert.deepEqual(s.asked, ['end'], `${name}: drawn once`);
  }
  const g = script(GRADIENT, GRADIENT);
  assert.equal(await drawBest(g.draw, { moving: true, content: true }), GRADIENT, 'a moving gradient page is sent too');
  const white = script(FLAT);
  await assert.rejects(drawBest(white.draw), BlankPicture, 'a page that drew nothing (one flat white) is refused');
  assert.deepEqual(white.asked, ['end'], 'at once: the frame was drawn, drawing it again shows the same');
  await assert.rejects(drawBest(script(CARD).draw, { content: true }), BlankPicture, 'words that should show came out as one flat colour');
  const hidden = script(CARD, FULL);
  assert.equal(await drawBest(hidden.draw, { moving: true, content: true }), FULL, 'a moving page whose words end hidden is drawn with motion off');
  assert.deepEqual(hidden.asked, ['end', 'off']);
});

test('M10-pic-1f: the page is read for motion and for words or images, never changed', () => {
  assert.deepEqual(pageKind('<div style="height:100%;background:linear-gradient(#f80,#08f)"></div>'), { moving: false, content: false });
  assert.deepEqual(pageKind('<html><head><title>Card</title><style>body{background:#e85d04}</style></head><body></body></html>'), { moving: false, content: false });
  assert.deepEqual(pageKind('<!-- note --><body><script>document.body.innerHTML = "RAN"</script></body>'), { moving: false, content: false });
  assert.deepEqual(pageKind('<style>.c{animation:in 1s}</style><p>Hello</p>'), { moving: true, content: true });
  assert.deepEqual(pageKind('<body><svg width="10" height="10"></svg></body>'), { moving: false, content: true });
  assert.deepEqual(pageKind('<body>&nbsp;</body>'), { moving: false, content: false });
});

test('M10-pic-2: the motion style stands in front of the model page, inside the frame; policy and sandbox are unchanged', () => {
  const model = '<html><head><style>.c{opacity:0;animation:in 1s forwards}</style></head><body><div class="c">x</div></body></html>';
  for (const motion of ['end', 'off'] as const) {
    const page = wrapHtml(model, { width: 400, height: 300 }, motion);
    const policy = page.indexOf(`content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"`);
    const frame = page.indexOf('<iframe sandbox srcdoc="');
    const style = page.indexOf('<style>:is(#a#a#a,*)');
    assert.ok(policy > 0 && frame > policy, 'the policy comes first, then the sandboxed frame');
    assert.ok(style > frame, 'the motion style is inside the frame');
    assert.ok(page.indexOf('<html><head><style>.c{opacity:0') > style, 'the model page follows the motion style, as it was written');
    assert.ok(page.includes('srcdoc="<!doctype html><style>'), 'the frame starts with a doctype, so the page stays in standards mode');
    assert.ok(!/script-src/.test(page));
  }
  assert.match(wrapHtml('<b>x</b>', { width: 400, height: 300 }), /animation-duration:0s!important/, 'by default animations are shown finished');
  assert.match(wrapHtml('<b>x</b>', { width: 400, height: 300 }, 'off'), /animation:none!important/);
});

// Real pictures. Each animated page is compared with the same page without any motion.
const cards = (n: number) => Array.from({ length: n }, (_, i) => `<div class="c" style="--i:${i}"><h2>Step ${i + 1}</h2><p>Something happens here, in large readable type.</p></div>`).join('');
const BASE = 'body{margin:0;font-family:sans-serif;background:#0b1530;color:#fff}.wrap{padding:60px}h1{font-size:64px;margin:0 0 30px}.c{background:#fff;color:#123;border-radius:24px;padding:30px;margin:24px 0;font-size:30px}';
const page = (css: string, body = `<div class="wrap"><h1>Title</h1>${cards(4)}</div>`) => `<!doctype html><html><head><meta charset="utf-8"><style>${BASE}${css}</style></head><body>${body}</body></html>`;
const STILL = page('');

const ANIMATED: Record<string, string> = {
  'fade-in with delays': page('.c{opacity:0;animation:up .8s ease forwards;animation-delay:calc(var(--i) * .6s + .4s)}h1{opacity:0;animation:up 1s ease .2s forwards}@keyframes up{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}'),
  'fill-mode both, from opacity 0': page('.c{animation:in 1s both;animation-delay:calc(var(--i) * 1s)}@keyframes in{from{opacity:0}}'),
  'the whole page fades in (the blank white picture)': `<!doctype html><html><head><style>body{margin:0;font-family:sans-serif}.page{min-height:100vh;background:#0b1530;color:#fff;padding:60px;animation:fade 1.2s ease-out both}@keyframes fade{0%{opacity:0}100%{opacity:1}}h1{font-size:64px;margin:0 0 30px}.c{background:#fff;color:#123;border-radius:24px;padding:30px;margin:24px 0;font-size:30px}</style></head><body><div class="page"><h1>Title</h1>${cards(4)}</div></body></html>`,
  'slide in from off screen': page('body{overflow:hidden}.c{transform:translateX(-120vw);animation:slide .7s cubic-bezier(.2,.8,.2,1) forwards;animation-delay:calc(var(--i) * .5s)}h1{transform:translateY(-300px);animation:slide .5s forwards}@keyframes slide{to{transform:none}}'),
  'staggered delays up to 11 s': page('.c{opacity:0;animation:up 1s ease forwards;animation-delay:calc(var(--i) * 3s + 2s)}@keyframes up{to{opacity:1}}'),
  'paused until hover': page('.c{opacity:0;animation:up 1s forwards;animation-play-state:paused}.c:hover{animation-play-state:running}@keyframes up{to{opacity:1}}'),
  'endless blink, alternate to 0': page('.c{animation:blink 1s infinite alternate}@keyframes blink{from{opacity:1}to{opacity:0}}'),
  'endless pulse that starts and ends at 0': page('.c,h1{animation:p 1.5s ease-in-out infinite}@keyframes p{0%,100%{opacity:0}50%{opacity:1}}'),
  'reverse direction': page('.c{animation:show 1s reverse forwards}@keyframes show{from{opacity:0}to{opacity:1}}'),
};

for (const [name, html] of Object.entries(ANIMATED)) {
  test(`M10-pic-3: an animated page is drawn with its content showing: ${name} (real browser)`, { skip: !HAS_BROWSER }, async () => {
    const render = browserRenderer();
    const still = inkShare(await render(STILL, 1080, 1350))!;
    const moving = inkShare(await render(html, 1080, 1350))!;
    assert.ok(still > 0.005, `the still page itself has content (${still})`);
    assert.ok(moving >= 0.8 * still, `the animated page came out (partly) blank: ink ${moving.toFixed(5)} against ${still.toFixed(5)} for the still page`);
  });
}

test('M10-pic-4: an SVG line drawn by stroke-dashoffset is shown fully drawn (real browser)', { skip: !HAS_BROWSER }, async () => {
  const svg = (css: string) => page(`path{stroke:#4af;stroke-width:12;fill:none}${css}`, '<svg width="900" height="600"><path d="M50 500 C 200 50, 400 50, 450 300 S 700 550, 850 100"/></svg>');
  const render = browserRenderer();
  const drawn = inkShare(await render(svg(''), 1080, 1350))!;
  const animated = inkShare(await render(svg('path{stroke-dasharray:2000;stroke-dashoffset:2000;animation:draw 3s ease forwards 1s}@keyframes draw{to{stroke-dashoffset:0}}'), 1080, 1350))!;
  assert.ok(animated >= 0.9 * drawn, `the line is missing: ${animated} against ${drawn}`);
});

test('M10-pic-5: a page that shows nothing is refused as blank instead of sent as a flat rectangle (real browser)', { skip: !HAS_BROWSER }, async () => {
  const render = browserRenderer();
  await assert.rejects(render('<html><body style="background:#fafafa"></body></html>', 600, 600), BlankPicture);
  // Shown only on hover: no frame of the still ever shows it.
  await assert.rejects(render(page('.c,h1{opacity:0;transition:opacity 1s}body:hover .c{opacity:1}'), 600, 600), BlankPicture);
  // The second try (motion off) does not turn scripts on: a script that would fill the page stays inert.
  await assert.rejects(render(`<html><body style="background:#fff"><script>document.body.innerHTML = '<h1 style="font-size:200px">RAN</h1>'</script></body></html>`, 600, 600), BlankPicture);
});

test('M10-pic-6: a sparse but real picture (one short line of small text) is not refused (real browser)', { skip: !HAS_BROWSER }, async () => {
  const png = await browserRenderer()('<p style="font:16px sans-serif;margin:20px">just one small line of text</p>', 1080, 1350);
  assert.ok(png.length > 100);
});

test('M10-pic-7: a stopped drawing ends at once and makes no picture', async () => {
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(browserRenderer(HAS_BROWSER ? undefined : process.execPath)('<b>x</b>', 400, 300, ctl.signal), /stopped/);
});

test('M10-pic-8: pictures drawn at the same time all show the page (the frame is not missed on a busy PC) (real browser)', { skip: !HAS_BROWSER }, async () => {
  const render = browserRenderer();
  const inks = await Promise.all(Array.from({ length: 4 }, () => render(STILL, 1080, 1350).then((p) => inkShare(p)!)));
  for (const ink of inks) assert.ok(ink > 0.005, `a picture came out empty: ${inks.join(', ')}`);
});

test('M10-pic-9: a gradient page and a flat colour card are drawn and sent; a page that draws nothing is refused (real browser)', { skip: !HAS_BROWSER }, async () => {
  const render = browserRenderer();
  const gradient = look(await render('<style>html,body{margin:0;height:100%}body{background:linear-gradient(#ff8800,#0088ff)}</style>', 600, 600))!;
  assert.equal(gradient.unpainted, false);
  assert.equal(gradient.flat, undefined, 'the gradient shows');
  const card = look(await render('<body style="margin:0;background:#e85d04"></body>', 600, 600))!;
  assert.deepEqual(card.flat, [232, 93, 4], 'the colour card is sent as it is');
  await assert.rejects(render('<html><body></body></html>', 600, 600), BlankPicture);
});

test('M10-pic-10: a page that sets no background is drawn on white, and its "prefers dark" styles stay off, as before (real browser)', { skip: !HAS_BROWSER || process.platform === 'win32' ? 'no browser, or Windows, where the browser follows the PC\'s own dark setting' : false }, async () => {
  const shot = await browserRenderer()('<style>p{font:40px sans-serif;margin:100px}@media (prefers-color-scheme: dark){body{background:#000;color:#fff}}</style><p>Hello</p>', 400, 300);
  const seen = look(shot)!;
  assert.equal(seen.unpainted, false);
  assert.ok(seen.ink > BLANK_INK);
  const corner = cornerPixel(shot);
  assert.ok(corner.every((v) => v >= 254), `the corner is ${corner.join(',')}: not white`);
});

/** The top-left pixel of an 8-bit PNG. With no row above and no pixel to the left, every filter leaves it as stored. */
function cornerPixel(p: Uint8Array): number[] {
  const buf = Buffer.from(p);
  const data: Buffer[] = [];
  for (let at = 8; at < buf.length; ) {
    const len = buf.readUInt32BE(at);
    if (buf.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(buf.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(data));
  return [raw[1]!, raw[2]!, raw[3]!];
}

test('M10-pic-11: at most two browsers draw at once; a picture waiting its turn stops at once when it is stopped', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pic-queue-'));
  try {
    const log = join(dir, 'log');
    const pic = join(dir, 'full.png');
    writeFileSync(pic, FULL);
    writeFileSync(log, '');
    const bin = join(dir, 'browser.cjs');
    // Stands in for the browser: notes its start and end, takes a while, writes the picture.
    writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const shot = process.argv.find((a) => a.startsWith('--screenshot=')).slice('--screenshot='.length);
fs.appendFileSync(${JSON.stringify(log)}, '+');
setTimeout(() => { fs.copyFileSync(${JSON.stringify(pic)}, shot); fs.appendFileSync(${JSON.stringify(log)}, '-'); }, 300);
`);
    chmodSync(bin, 0o755);
    const render = browserRenderer(bin);
    const t0 = Date.now();
    const all = Promise.all([render('<b>1</b>'), render('<b>2</b>'), render('<b>3</b>'), render('<b>4</b>')]);
    await sleep(100);
    const ctl = new AbortController();
    const waiting = render('<b>5</b>', 400, 300, ctl.signal);
    ctl.abort();
    const stoppedAt = Date.now();
    await assert.rejects(waiting, /stopped/);
    assert.ok(Date.now() - stoppedAt < 200, 'the waiting picture stopped at once');
    const pics = await all;
    assert.equal(pics.length, 4);
    const marks = readFileSync(log, 'utf8');
    let now = 0;
    let most = 0;
    for (const m of marks) {
      now += m === '+' ? 1 : -1;
      most = Math.max(most, now);
    }
    // Each picture is drawn as asked and once on a taller sheet, to see whether the page went on under the edge.
    assert.equal(marks.replace(/-/g, '').length, 8, `two starts for each of four pictures, the stopped one never started: ${marks}`);
    assert.equal(most, 2, `at most two at once: ${marks}`);
    assert.ok(Date.now() - t0 >= 550, 'four drawings of 0.3 s, two at a time');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const block = (n: number) => Array.from({ length: n }, (_v, i) => `<div style="margin:20px;height:160px;border:3px solid #123;font:40px sans-serif">Day ${i + 1}</div>`).join('');

test('M10-pic-12: a page longer than the height asked for is not cut off: the picture grows to where the page ends (real browser)', { skip: !HAS_BROWSER, timeout: 60_000 }, async () => {
  // 12 blocks with a fixed-height body: 2,252 px of page on a sheet asked for at 1,350.
  const html = `<!doctype html><html><head><style>html{background:#fff}body{margin:0;height:1350px}</style></head><body>${block(12)}</body></html>`;
  const png = await browserRenderer()(html, 1080, 1350);
  const m = rowMarks(png)!;
  const k = m.width / 1080;
  assert.ok(m.height >= 2252 * k && m.height <= 2320 * k, `height ${m.height}`);
  // The last block's bottom border is in the picture: rows near the end differ from the last row.
  assert.ok(m.marks.slice(2200 * k, 2252 * k).some((v) => v !== m.marks[m.height - 1]));
});

test('M10-pic-13: a page that fits keeps the height asked for (real browser)', { skip: !HAS_BROWSER, timeout: 60_000 }, async () => {
  const png = await browserRenderer()(`<!doctype html><html><head><style>html{background:#fff}body{margin:0}</style></head><body>${block(4)}</body></html>`, 1080, 1350);
  const m = rowMarks(png)!;
  assert.equal(m.height, (1350 * m.width) / 1080);
});

test('M10-pic-14: a page that stretches with its sheet (footer pinned to the bottom) keeps the height asked for (real browser)', { skip: !HAS_BROWSER, timeout: 60_000 }, async () => {
  const html = `<!doctype html><html><head><style>html{background:#fff}body{margin:0;min-height:100vh;display:flex;flex-direction:column;justify-content:space-between}</style></head><body><div>${block(3)}</div><footer style="background:#123;color:#fff;font:30px sans-serif;padding:20px">source: example</footer></body></html>`;
  const png = await browserRenderer()(html, 1080, 1350);
  const m = rowMarks(png)!;
  assert.equal(m.height, (1350 * m.width) / 1080);
});

test('M10-pic-15: the fitted height is the asked one unless the long picture repeats the first and goes on under it', async () => {
  const none = new Uint8Array([1, 2, 3]);
  assert.equal(fitHeight(none, none, 1350), undefined);
});

test('M10-pic-16: a browser whose first process ends at once and whose picture is written a moment later by another process still gives the picture', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pic-late-'));
  try {
    const pic = join(dir, 'full.png');
    writeFileSync(pic, FULL);
    const bin = join(dir, 'browser.cjs');
    // Stands in for the browser: hands the work to a process of its own and ends; that one writes the file in two parts, late.
    writeFileSync(bin, `#!${process.execPath}
const { spawn } = require('node:child_process');
const shot = process.argv.find((a) => a.startsWith('--screenshot=')).slice('--screenshot='.length);
const late = "const fs=require('node:fs');const b=fs.readFileSync(process.argv[1]);setTimeout(()=>{fs.writeFileSync(process.argv[2],b.subarray(0,b.length-20));setTimeout(()=>fs.appendFileSync(process.argv[2],b.subarray(b.length-20)),300)},500)";
spawn(process.execPath, ['-e', late, ${JSON.stringify(pic)}, shot], { detached: true, stdio: 'ignore' }).unref();
`);
    chmodSync(bin, 0o755);
    const t0 = Date.now();
    const png = await browserRenderer(bin)('<b>late</b>', 400, 300);
    assert.ok(Buffer.from(png).equals(Buffer.from(FULL)), 'the whole picture, not a part of it');
    assert.ok(Date.now() - t0 >= 700, 'it waited for the file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Stands in for a browser: `hang` never makes a picture; otherwise it is made after `ms`. Each start is noted in the log by its letter. */
function fakeBrowser(dir: string, letter: string, ms: number, hang = false): string {
  const pic = join(dir, 'full.png');
  writeFileSync(pic, FULL);
  const bin = join(dir, `browser-${letter}.cjs`);
  writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs');
const shot = process.argv.find((a) => a.startsWith('--screenshot=')).slice('--screenshot='.length);
fs.appendFileSync(${JSON.stringify(join(dir, 'log'))}, ${JSON.stringify(letter)} + process.pid + '\\n');
${hang ? 'setInterval(() => {}, 1000);' : `setTimeout(() => fs.copyFileSync(${JSON.stringify(pic)}, shot), ${ms});`}
`);
  chmodSync(bin, 0o755);
  return bin;
}
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('M10-pic-17: a start of the browser that hangs gets a second one beside it, in the other browser; its picture is taken and the hung one is ended', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pic-race-'));
  try {
    const said: string[] = [];
    const t0 = Date.now();
    const png = await browserRenderer(fakeBrowser(dir, 'a', 0, true), undefined, (l) => said.push(l), { other: fakeBrowser(dir, 'b', 50), afterMs: 400 })('<b>x</b>', 1080, 4000);
    assert.ok(Buffer.from(png).equals(Buffer.from(FULL)));
    assert.ok(Date.now() - t0 >= 400 && Date.now() - t0 < 10_000);
    assert.equal(said.filter((l) => /a second start of the browser runs beside the first, in the other browser$/.test(l)).length, 1, said.join('\n'));
    const starts = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n');
    assert.deepEqual(starts.map((l) => l[0]), ['a', 'b']);
    for (let i = 0; i < 50 && starts.some((l) => alive(Number(l.slice(1)))); i++) await sleep(100);
    assert.ok(starts.every((l) => !alive(Number(l.slice(1)))), 'no browser is left behind');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M10-pic-18: a slow first start still wins when it is done first, and a quick one never gets a second beside it', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pic-race-'));
  try {
    const slow = await browserRenderer(fakeBrowser(dir, 'a', 900), undefined, undefined, { other: fakeBrowser(dir, 'b', 0, true), afterMs: 300 })('<b>x</b>', 1080, 4000);
    assert.ok(Buffer.from(slow).equals(Buffer.from(FULL)));
    assert.deepEqual(readFileSync(join(dir, 'log'), 'utf8').match(/^[ab]/gm), ['a', 'b']);
    writeFileSync(join(dir, 'log'), '');
    await browserRenderer(fakeBrowser(dir, 'a', 50), undefined, undefined, { other: join(dir, 'browser-b.cjs'), afterMs: 5000 })('<b>x</b>', 1080, 4000);
    assert.deepEqual(readFileSync(join(dir, 'log'), 'utf8').match(/^[ab]/gm), ['a']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M10-pic-19: his stop ends both starts at once; a start that hangs with no other browser gets the same one again', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pic-race-'));
  try {
    const ctl = new AbortController();
    const drawing = browserRenderer(fakeBrowser(dir, 'a', 0, true), undefined, undefined, { afterMs: 300 })('<b>x</b>', 1080, 4000, ctl.signal);
    const log = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : []);
    for (let i = 0; i < 100 && log().length < 2; i++) await sleep(50);
    assert.equal(log().length, 2);
    const at = Date.now();
    ctl.abort();
    await assert.rejects(drawing, /^Error: stopped$/);
    assert.ok(Date.now() - at < 500);
    const pids = log().map((l) => Number(l.slice(1)));
    for (let i = 0; i < 50 && pids.some(alive); i++) await sleep(100);
    assert.ok(!pids.some(alive), 'both are ended');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M10-pic-20: the other browser is one of another make, and none when AGENT_BROWSER names the one to use', () => {
  const pc = { ProgramFiles: 'P', LOCALAPPDATA: 'L' };
  const edge = findBrowser(pc, (p) => /msedge|chrome\.exe/.test(p));
  assert.match(edge!, /msedge\.exe$/);
  assert.match(otherBrowser(edge, pc, (p) => /msedge|chrome\.exe/.test(p))!, /chrome\.exe$/);
  assert.equal(otherBrowser(edge, pc, (p) => /msedge/.test(p)), undefined);
  assert.equal(otherBrowser(edge, { ...pc, AGENT_BROWSER: edge }, () => true), undefined);
});
