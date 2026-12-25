import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser } from '../../src/picture.js';
import { removeDir } from '../../src/temp-sweep.js';
import { ErrandBrowser, errandOpen, type ErrandOptions, type LookResult, type TestPages } from '../../src/errand/session.js';
import type { Item } from '../../src/errand/view.js';

// Checker B (behaviour and reliability), Sprint 6 milestone 1. Each probe fails on 7b79c00 and passes once the
// defect it names is fixed. Real browser; pages are fed through the session's testPages (no server, no port).

const HAS_BROWSER = findBrowser() !== undefined;
const SKIP = HAS_BROWSER ? false : 'no browser on this machine';
const T = { skip: SKIP, timeout: 120_000 } as const;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const HOME = 'https://shop.example/';

async function errand(pages: Record<string, string>, extra: Partial<ErrandOptions> = {}) {
  const reached: Array<{ url: string; method: string }> = [];
  const serve: TestPages = (url, method) => {
    reached.push({ url, method });
    const hit = pages[url] ?? pages[url.split('?')[0]!];
    return hit === undefined ? undefined : { body: hit };
  };
  const audit: string[] = [];
  const profileDir = mkdtempSync(join(tmpdir(), 'probe-m1b-'));
  const b = await ErrandBrowser.start({ profileDir, resolver: async () => ['93.184.216.34'], audit: (l) => audit.push(l), testPages: serve, ...extra });
  const done = async () => {
    await b.close();
    removeDir(profileDir);
  };
  return { b, audit, reached, done };
}

const find = (l: LookResult, label: string | RegExp): Item | undefined => l.page?.items.find((i) => (typeof label === 'string' ? i.label === label : label.test(i.label)));
const item = (l: LookResult, label: string | RegExp): Item => {
  const f = find(l, label);
  assert.ok(f, `no item ${label} in:\n${l.says}`);
  return f!;
};

test('B1: content inside a box whose children all float (a zero-height parent) is missing from look: text and items', T, async () => {
  const page = `<title>Trains</title><div class="row"><div style="float:left">Fare ₹500</div><a style="float:left" href="https://shop.example/select">Select train</a></div>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const l = await b.look();
    assert.match(l.page!.text, /Fare ₹500/, `a person sees the fare; look gave:\n${l.says}`);
    assert.ok(find(l, 'Select train'), `a person sees the link; look gave:\n${l.says}`);
  } finally {
    await done();
  }
});

test('B2: things a person clicks that are not links, buttons or ARIA roles (an autocomplete <li onclick>, a tabindex card) are not numbered, so they cannot be clicked', T, async () => {
  const page = `<title>From</title><input aria-label="From station" value="Mum"><ul><li onclick="document.title='picked Mumbai'"><span>Mumbai Central</span></li></ul><div tabindex="0" onclick="document.title='opened card'">Rajdhani Express 12951</div>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const l = await b.look();
    const pick = find(l, /Mumbai Central/);
    assert.ok(pick, `the suggestion is numbered:\n${l.says}`);
    assert.ok(find(l, /Rajdhani Express/), `the focusable card is numbered:\n${l.says}`);
    await b.click(pick!.n);
    assert.equal((await b.look()).page!.title, 'picked Mumbai');
  } finally {
    await done();
  }
});

test('B3: items past the 200 cap cannot be reached: look says "scroll", but after scrolling to the end the same first 200 are numbered', T, async () => {
  const links = Array.from({ length: 1000 }, (_, i) => `<a href="https://shop.example/p${i}">Item ${i}</a>`).join(' ');
  const { b, done } = await errand({ [HOME]: `<title>Many</title>${links}` }, { limits: { actions: 500 } });
  try {
    await b.open(HOME);
    const first = await b.look();
    assert.match(first.says, /and 800 more; scroll/);
    for (let i = 0; i < 60; i++) if (/At the end of the page/.test((await b.scroll('down')).says)) break;
    const l = await b.look();
    assert.ok(find(l, 'Item 999'), `following the look's own advice, the last link is never numbered; last numbered: ${l.page!.items.at(-1)?.label}`);
  } finally {
    await done();
  }
});

test('B4: page text past 6,000 characters cannot be reached: the cut is silent and scrolling does not move it', T, async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `<p>Result line ${i}: train ${12000 + i}, departs 06:${String(i % 60).padStart(2, '0')}.</p>`).join('');
  const { b, done } = await errand({ [HOME]: `<title>Results</title>${lines}` }, { limits: { actions: 500 } });
  try {
    await b.open(HOME);
    for (let i = 0; i < 80; i++) if (/At the end of the page/.test((await b.scroll('down')).says)) break;
    const l = await b.look();
    assert.match(l.page!.text, /Result line 399/, `at the end of the page the runner still gets only the first 6,000 characters; text ends: ${l.page!.text.slice(-80)}`);
  } finally {
    await done();
  }
});

test('B5: choose on a check box renumbers the page and then clicks whatever now has that number: here a "Pay now" button, past the final-press rule, reported as "Ticked."', T, async () => {
  const page = `<title>Stale</title><div id="top"></div><label><input type="checkbox"> Newsletter</label>
    <script>setTimeout(() => { document.getElementById('top').innerHTML = '<button onclick="document.title=\\'PAID\\'">Pay now</button>'; }, 1200)</script>`;
  const { b, audit, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const l = await b.look();
    const n = item(l, /Newsletter/).n;
    await sleep(1800); // the page added a button above the box after the look
    const r = await b.choose(n, 'yes');
    const after = await b.look();
    assert.notEqual(after.page!.title, 'PAID', `a stale number pressed a different control (and a final one): choose said ${JSON.stringify(r.says)}`);
    assert.ok(!audit.some((a) => /Pay now/.test(a) && !/refused/.test(a)), audit.join('\n'));
  } finally {
    await done();
  }
});

test('B6: type into a date or time field does nothing but answers "Typed."', T, async () => {
  const page = `<title>Book</title><label>Journey date <input type="date" name="d"></label><label>Arrive by <input type="time" name="t"></label>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    let l = await b.look();
    const d = await b.type(item(l, 'Journey date').n, '2026-12-20');
    const t = await b.type(item(l, 'Arrive by').n, '09:30');
    l = await b.look();
    assert.equal(item(l, 'Journey date').value, '2026-12-20', `type said ${JSON.stringify(d.says)} but the field holds ${JSON.stringify(item(l, 'Journey date').value)}`);
    assert.equal(item(l, 'Arrive by').value, '09:30', `type said ${JSON.stringify(t.says)}`);
  } finally {
    await done();
  }
});

test('B7: a click that changes a count on the page ("Items in cart: 0" to 1) is reported as "Nothing changed on the page."', T, async () => {
  const page = `<title>Shop</title><p id="c">Items in cart: 0</p><button onclick="document.getElementById('c').textContent = 'Items in cart: 1'">Add to cart</button>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const r = await b.click(item(await b.look(), 'Add to cart').n);
    assert.match((await b.look()).page!.text, /Items in cart: 1/);
    assert.notEqual(r.changed, 'none', `the page did change: ${r.says}`);
  } finally {
    await done();
  }
});

test('B8: inline markup inside a word splits it in the page text ("<b>Mum</b>bai" reads "Mum bai")', T, async () => {
  const page = `<title>Suggest</title><ul><li><b>Mum</b>bai Central</li><li>New <em>Del</em>hi</li><li>₹<span>1,250</span></li></ul>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const text = (await b.look()).page!.text;
    assert.match(text, /Mumbai Central/, text);
    assert.match(text, /New Delhi/, text);
  } finally {
    await done();
  }
});

test('B9: a label wrapped round a list takes in every option ("Class Sleeper AC 3 tier"), in look and on the approval card', T, async () => {
  const page = `<title>Book</title><form action="https://shop.example/b" method="post"><label>Class <select name="c"><option>Sleeper</option><option>AC 3 tier</option></select></label><label>Name <input name="n"></label><button>Book</button></form>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const l = await b.look();
    const list = l.page!.items.find((i) => i.kind === 'choice')!;
    assert.equal(list.label, 'Class', l.says);
    await b.choose(list.n, 'AC 3 tier');
    const ask = await b.askFinal(item(l, 'Book').n);
    assert.deepEqual(ask.filled?.map((f) => f.label), ['Class'], JSON.stringify(ask.filled));
  } finally {
    await done();
  }
});

test('B10: on a page with no <form> (most app-like sites), askFinal lists no filled fields, so the card would show nothing he typed', T, async () => {
  const page = `<title>Book</title><div><input aria-label="Full name"><input aria-label="Mobile" type="tel"><div role="button" onclick="document.title='booked'">Book now</div></div>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const l = await b.look();
    await b.type(item(l, 'Full name').n, 'Asha Verma');
    await b.type(item(l, 'Mobile').n, '9800000000');
    const ask = await b.askFinal(item(l, 'Book now').n);
    assert.equal(ask.final, true);
    assert.deepEqual(ask.filled?.map((f) => f.label), ['Full name', 'Mobile'], `the card would show: ${JSON.stringify(ask.filled)}`);
  } finally {
    await done();
  }
});

test('B11: choose on a custom (div) drop-down says only "That is not a list to choose from.": it does not tell the runner to click it open and click the option', T, async () => {
  const page = `<title>Pick</title><div role="combobox" aria-label="City" onclick="document.getElementById('l').hidden = false">Choose city</div><ul id="l" hidden><li role="option">Delhi</li></ul>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const l = await b.look();
    assert.equal(item(l, 'City').kind, 'choice');
    const r = await b.choose(item(l, 'City').n, 'Delhi');
    assert.equal(r.ok, false);
    assert.match(r.says, /click/i, `the runner is not told what to do instead: ${r.says}`);
  } finally {
    await done();
  }
});

test('B12: close() on a browser that does not answer takes over 20 s (its own comment says 5 s at most; /stop is meant to end it at once)', { ...T, skip: SKIP || (process.platform === 'win32' ? 'uses SIGSTOP' : false) }, async () => {
  const { b, done } = await errand({ [HOME]: '<title>a</title>' });
  const pid = b.pid!;
  try {
    await b.open(HOME);
    process.kill(pid, 'SIGSTOP'); // the browser hangs (stands in for a stuck Edge on his PC)
    const t0 = Date.now();
    await b.close();
    const took = Date.now() - t0;
    assert.equal(errandOpen(), false);
    assert.ok(took < 8000, `close took ${took} ms`);
  } finally {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone
    }
    await done();
  }
});

test('B13: harmless controls are refused as final because a committing word is matched as the start of another word or in a sorting label ("Postcode lookup", "Sort order")', T, async () => {
  const page = `<title>Find</title><p id="o">-</p><button onclick="document.getElementById('o').textContent='looked up'">Postcode lookup</button><button onclick="document.getElementById('o').textContent='sorted'">Sort order</button>`;
  const { b, done } = await errand({ [HOME]: page });
  try {
    await b.open(HOME);
    const l = await b.look();
    const p = await b.click(item(l, 'Postcode lookup').n);
    const s = await b.click(item(l, 'Sort order').n);
    assert.equal(p.ok, true, p.says);
    assert.equal(s.ok, true, s.says);
  } finally {
    await done();
  }
});

test('B14: a page that stops answering (a busy script) costs 40 s per look and is reported as "There is no page open."', T, async () => {
  const page = `<title>Busy</title><p>x</p><script>addEventListener('load', () => setTimeout(() => { for (;;) {} }, 200))</script>`;
  const { b, done } = await errand({ [HOME]: page, 'https://shop.example/2': '<title>two</title>' });
  try {
    await b.open(HOME);
    await sleep(500);
    const t0 = Date.now();
    const l = await b.look();
    const took = Date.now() - t0;
    assert.ok(!/There is no page open/.test(l.says), `wrong reason: ${l.says}`);
    assert.ok(took < 15_000, `look took ${took} ms`);
  } finally {
    await done();
  }
});
