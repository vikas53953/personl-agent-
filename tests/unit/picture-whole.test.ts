import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WarmBrowser } from '../../src/warm-browser.js';
import { PICTURE_MAX, browserArgs, browserRenderer, findBrowser, rowMarks, wrapHtml } from '../../src/picture.js';

// 26 Dec 2026: an infographic arrived with the lower edge of its lowest box missing.

const bin = findBrowser();
const size = { width: 1080, height: 1350 };
const LOOK = '*{box-sizing:border-box}body{margin:0;background:#0b1020;color:#fff;font:26px/1.5 Arial}.b{background:#357;border:4px solid #fff;border-radius:20px;padding:20px}';

/** Per row of the picture: whether it differs from the row at the very bottom (plain background). */
function drawn(png: Uint8Array): { height: number; last: number } {
  const m = rowMarks(png)!;
  let last = m.height - 1;
  while (last >= 0 && m.marks[last] === m.marks[m.height - 1]) last--;
  return { height: m.height, last };
}

test('CUT-1: the browser is told to paint the page in one piece, the largest picture included', () => {
  const args = browserArgs('/x.html', '/x.png', '/p', size);
  for (const [side, most] of [['width', PICTURE_MAX.width], ['height', PICTURE_MAX.height]] as const) {
    const got = Number(args.find((a) => a.startsWith(`--max-untiled-layer-${side}=`))?.split('=')[1]);
    assert.ok(got >= most * 2, `${side}: ${got}`);
  }
});

test('CUT-2: the lowest strip is there every time, four drawings at once, 16 in all', { skip: !bin, timeout: 180_000 }, async () => {
  // The last box ends at 1316, in the strip that starts at 1270 (pixel row 2541).
  const html = `<style>${LOOK}.p{padding:60px;height:1350px}.b{height:232px;margin-bottom:24px}</style><div class=p>${'<div class=b><h3>Head</h3><p>line</p></div>'.repeat(5)}</div>`;
  const draw = browserRenderer(bin);
  const whole: boolean[] = [];
  for (let i = 0; i < 4; i++) whole.push(...(await Promise.all([1, 2, 3, 4].map(() => draw(html, 1080, 1350)))).map((p) => {
      // Two rows of that box with nothing but its colour in them, one on each side of the edge of the strip. Often only a part of the strip is missing.
      const { marks } = rowMarks(p)!;
      return marks[2535] === marks[2560] && drawn(p).last === 2631;
    }));
  assert.deepEqual(whole, whole.map(() => true));
});

for (const together of ['0', '1'])
  test(`CUT-3 (side by side ${together}): a box that hides part of its own text gets the room it needs, and the picture grows with it`, { skip: !bin, timeout: 120_000 }, async () => {
    const was = process.env.AGENT_DRAW_TOGETHER;
    process.env.AGENT_DRAW_TOGETHER = together;
    try {
      const box = '<div class=b><h3>Head</h3><p>one</p><p>two</p></div>';
      const page = (css: string) => `<style>${LOOK}.p{padding:60px}.b{margin-bottom:24px}${css}</style><div class=p>${box.repeat(6)}</div>`;
      const whole = await browserRenderer(bin)(page(''), 1080, 1350);
      const cut = await browserRenderer(bin)(page('.p{height:1350px;overflow:hidden}.b{height:150px;overflow:hidden}'), 1080, 1350);
      assert.ok(drawn(whole).height > 2700);
      assert.equal(drawn(cut).last, drawn(whole).last);
    } finally {
      if (was === undefined) delete process.env.AGENT_DRAW_TOGETHER;
      else process.env.AGENT_DRAW_TOGETHER = was;
    }
  });

test('CUT-4: a page that is not cut is drawn as before: badges, bars, charts, a grid over the full height', { skip: !bin, timeout: 120_000 }, async () => {
  const pages = [
    `<style>${LOOK}.i{width:52px;height:52px;border-radius:50%;background:#f60;font-size:40px;text-align:center}.t{height:14px;background:#456;overflow:hidden}.t i{display:block;height:100%;width:60%;background:#0f8}</style><div class=b><div class=i>A</div><div class=i><svg width=60 height=60><g><circle cx=30 cy=30 r=20 /></g></svg></div><div class=t><i></i></div></div>`,
    `<style>${LOOK}html,body{height:100%}.p{height:100%;display:grid;grid-template-rows:auto 1fr 1fr auto;gap:20px;padding:50px}.c{display:flex;align-items:flex-end;gap:20px}.c div{flex:1;background:#4af}</style><div class=p><h1>T</h1><div class=b><h3>A</h3><p>x</p></div><div class="b c"><div style="height:40%"></div><div style="height:90%"></div></div><footer>end</footer></div>`,
  ];
  const kept = new WarmBrowser(bin!);
  try {
    for (const html of pages) {
      const now = await browserRenderer(bin, kept)(html, 1080, 1350);
      // The page's own rule takes the least height away again: the drawing as it was before.
      const before = await browserRenderer(bin, kept)(html.replace('<style>', '<style>*{min-height:auto}'), 1080, 1350);
      assert.deepEqual(rowMarks(now), rowMarks(before));
    }
  } finally {
    kept.close();
  }
  assert.match(wrapHtml('<p>x</p>', size), /min-height:min-content/);
});

test('CUT-5: the log says what the look below the edge found, sizes only', { skip: !bin, timeout: 120_000 }, async () => {
  const said: string[] = [];
  const draw = browserRenderer(bin, undefined, (line) => said.push(line));
  await draw(`<style>${LOOK}</style><div class=b>short</div>`, 1080, 1350);
  await draw(`<style>${LOOK}</style>${'<div class=b><h3>Head</h3><p>line</p></div>'.repeat(9)}`, 1080, 1350);
  const looks = said.filter((l) => /below/.test(l));
  assert.equal(looks.length, 2);
  assert.equal(looks[0], 'no more of the page found below 1080x1350');
  assert.match(looks[1]!, /^the page goes on below its edge: drawn 1080x\d+ in place of 1080x1350$/);
});
