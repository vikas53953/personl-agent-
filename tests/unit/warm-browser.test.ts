import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WarmBrowser, warmArgs } from '../../src/warm-browser.js';
import { browserArgs, browserRenderer, findBrowser, look } from '../../src/picture.js';

// 18 Dec 2026 (page v10, G5): one browser kept running for pictures.

test('WB-1: the kept browser is started with every safety switch of a single drawing, and speaks through a pipe, not a port', () => {
  const kept = warmArgs('/p');
  const single = browserArgs('/x.html', '/x.png', '/p', { width: 1080, height: 1350 });
  const perDrawing = (a: string): boolean => /^--(screenshot|window-size|virtual-time-budget|force-device-scale-factor)=/.test(a) || a.startsWith('file:');
  for (const a of single.filter((x) => !perDrawing(x))) assert.ok(kept.includes(a), `missing: ${a}`);
  assert.ok(kept.includes('--remote-debugging-pipe'));
  assert.ok(!kept.some((a) => a.startsWith('--remote-debugging-port')), 'no port is opened');
});

test('WB-2: a browser that cannot be driven is marked broken and the drawing falls back, never hangs', async () => {
  const w = new WarmBrowser(process.execPath); // not a browser: it ends at once
  await assert.rejects(w.shot('file:///nothing.html', { width: 200, height: 200 }));
  assert.equal(w.broken, true);
  w.close();
});

const bin = findBrowser();
test('WB-3: with a browser on this machine, the kept browser draws the page and a second picture reuses it', { skip: !bin }, async () => {
  const w = new WarmBrowser(bin!);
  try {
    const draw = browserRenderer(bin, w);
    const html = '<div style="background:#0b1e3f;color:#fff;font:60px Arial;padding:60px;height:600px">Firewall vs WAF</div>';
    for (let i = 0; i < 2; i++) {
      const png = await draw(html, 800, 800);
      const seen = look(png);
      assert.ok(seen && !seen.unpainted && seen.ink > 0.0005, 'the page shows in the picture');
    }
    assert.equal(w.broken, false);
  } finally {
    w.close();
  }
});
