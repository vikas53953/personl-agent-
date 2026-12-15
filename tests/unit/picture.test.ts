import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { BLANK_INK, BlankPicture, browserRenderer, drawBest, findBrowser, inkShare, wrapHtml, type Motion } from '../../src/picture.js';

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
const FULL = png(100, 100, (x, y) => ((x >> 2) % 2 === (y >> 2) % 2 ? [0, 0, 0] : [255, 255, 255]));
const THIN = png(400, 400, (x, y) => (x > 100 && x < 120 && y > 100 && y < 120 ? [0, 0, 0] : [255, 255, 255]));
const script = (...out: Uint8Array[]) => {
  const asked: Motion[] = [];
  return { asked, draw: async (m: Motion) => (asked.push(m), out.shift() ?? FLAT) };
};

test('M10-pic-1b: a flat picture (the frame was not drawn in time) is drawn again, and the first real one is sent', async () => {
  const s = script(FLAT, FLAT, FULL);
  assert.equal(await drawBest(s.draw), FULL);
  assert.deepEqual(s.asked, ['end', 'end', 'end']);
});

test('M10-pic-1c: still flat after the tries at the finished frame: drawn with motion off; still flat: refused, nothing is sent', async () => {
  const s = script(FLAT, FLAT, FLAT, FLAT, FULL);
  assert.equal(await drawBest(s.draw), FULL);
  assert.deepEqual(s.asked, ['end', 'end', 'end', 'end', 'off']);
  const none = script();
  await assert.rejects(drawBest(none.draw), BlankPicture);
  assert.deepEqual(none.asked, ['end', 'end', 'end', 'end', 'off', 'off'], 'a bounded number of tries');
});

test('M10-pic-1d: a thin picture is compared with motion off and the fuller one is kept; a full one is sent at once', async () => {
  const thin = inkShare(THIN)!;
  assert.ok(thin > BLANK_INK && thin < 0.003, `the thin sample is thin but not blank (${thin})`);
  const thinFirst = script(THIN, FULL);
  assert.equal(await drawBest(thinFirst.draw), FULL);
  const thinBoth = script(THIN, THIN);
  assert.equal(await drawBest(thinBoth.draw), THIN, 'thin but not blank: it is sent');
  const full = script(FULL);
  assert.equal(await drawBest(full.draw), FULL);
  assert.deepEqual(full.asked, ['end'], 'one start of the browser for a normal picture');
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
