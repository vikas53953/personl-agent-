import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Guard, REFUSED, addressRefused, checkAddress, hostRefused, onSite, resolverRules, v6Groups } from '../../src/errand/guard.js';

// Sprint 6, milestone 1 "the locked browser": docs/sprint6/spec.md S6-B2, test contract rows B2-a to B2-g.
// The guard's address rules as pure functions, with many spellings of the same address. No network: names are
// looked up by an injected resolver.

const refused = (a: string) => checkAddress(a);

test('B2-a: only http and https; every other scheme is refused, about:blank passes', () => {
  for (const a of ['file:///etc/passwd', 'file://C:/Windows/win.ini', 'chrome://settings', 'edge://settings', 'about:srcdoc', 'about:config', 'data:text/html,<b>x</b>', 'javascript:alert(1)', 'view-source:https://shop.example/', 'ftp://files.example/', 'blob:https://shop.example/0b5c', 'ws://shop.example/', 'wss://shop.example/', 'chrome-extension://abc/x.html', 'filesystem:https://shop.example/temporary/x', 'mailto:a@b.example', 'intent://x']) {
    const v = refused(a);
    assert.equal(v.ok, false, a);
  }
  assert.deepEqual(refused('about:blank'), { ok: true });
  assert.deepEqual(refused('https://shop.example/a?b=c'), { ok: true });
  assert.deepEqual(refused('http://shop.example:8080/'), { ok: true });
  assert.deepEqual(refused('not an address'), { ok: false, why: 'bad' });
  assert.deepEqual(refused('file:///etc/passwd'), { ok: false, why: 'scheme' });
});

test('B2-b: this PC and his network are refused in every spelling (names, decimal, hex, octal, short IPv4, IPv6, mapped, brackets, trailing dot, case, userinfo)', () => {
  const local = [
    'http://localhost/', 'http://LOCALHOST/', 'http://localhost./', 'http://LocalHost.:8080/', 'http://app.localhost/', 'http://router/', 'http://nas/', 'http://printer.local/', 'http://box.internal/',
    'http://nas.lan/', 'http://tv.home/', 'http://wiki.corp/', 'http://hr.intranet/', 'http://pc.localdomain/', 'http://hub.home.arpa/', 'http://1.0.0.127.in-addr.arpa/',
    'http://127.0.0.1/', 'http://127.1/', 'http://127.0.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0x7f.0.0.1/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://017700000001/', 'http://0/', 'http://0.0.0.0/',
    'http://10.0.0.1/', 'http://10.255.255.255/', 'http://167772161/', 'http://0xa.0.0.1/', 'http://012.0.0.1/', 'http://172.16.0.1/', 'http://172.31.255.254/', 'http://192.168.1.1/', 'http://3232235777/', 'http://0xc0a80101/',
    'http://100.64.0.1/', 'http://100.127.255.254/', 'http://169.254.169.254/latest/meta-data/', 'http://0xa9fea9fe/', 'http://2852039166/', 'http://168.63.129.16/', 'http://192.0.0.170/', 'http://198.18.0.1/', 'http://224.0.0.251/', 'http://239.255.255.250/', 'http://255.255.255.255/', 'http://240.0.0.1/',
    'http://[::1]/', 'http://[0:0:0:0:0:0:0:1]/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[0:0:0:0:0:ffff:a00:1]/', 'http://[::ffff:192.168.1.1]/', 'http://[::127.0.0.1]/',
    'http://[fe80::1]/', 'http://[FE80::abcd]/', 'http://[fc00::1]/', 'http://[fd00:ec2::254]/', 'http://[fd12:3456::1]/', 'http://[ff02::fb]/', 'http://[fec0::1]/', 'http://[64:ff9b::a00:1]/', 'http://[64:ff9b::808:808]/', 'http://[2002:c0a8:101::1]/', 'http://[2001:db8::1]/', 'http://[2001:0:4136:e378::1]/', 'http://[100::1]/',
    'http://shop.example@127.0.0.1/', 'http://127.0.0.1#@shop.example/', 'http://127.0.0.1\\@shop.example/', 'https://xn--localhost-/', 'http://%6c%6fcalhost/', 'http://127.0.0.1.nip/'.replace('.nip', ''),
  ];
  for (const a of local) {
    const v = refused(a);
    assert.equal(v.ok, false, a);
  }
  // A name and a password in an address are refused, whatever the host.
  assert.deepEqual(refused('https://user:pw@shop.example/'), { ok: false, why: 'userinfo' });
  assert.deepEqual(refused('https://user@shop.example/'), { ok: false, why: 'userinfo' });
  // The public internet passes, also next to a refused range and in punycode.
  for (const a of ['http://8.8.8.8/', 'http://172.15.255.255/', 'http://172.32.0.1/', 'http://100.63.255.255/', 'http://100.128.0.1/', 'http://169.253.1.1/', 'http://11.0.0.1/', 'http://[2606:4700:4700::1111]/', 'http://[2a00:1450:4001::200e]/', 'https://xn--bcher-kva.example/', 'https://bücher.example/', 'https://SHOP.Example./', 'https://www.irctc.co.in/', 'https://10times.com/', 'https://a.b.c.example/']) {
    assert.deepEqual(refused(a), { ok: true }, a);
  }
});

test('B2-b2: the address functions on their own (resolver answers, response addresses)', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '::1', '::', '::ffff:10.0.0.1', 'fe80::1%eth0', '[fd00::1]', 'not-an-ip', '', '1.2.3', '999.1.1.1']) assert.equal(addressRefused(ip), true, ip);
  for (const ip of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946', '[2606:2800:220:1:248:1893:25c8:1946]', '::ffff:93.184.216.34', '2002:5db8:d822::1']) assert.equal(addressRefused(ip), false, ip);
  assert.deepEqual(v6Groups('::ffff:1.2.3.4'), [0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
  assert.deepEqual(v6Groups('1:2:3:4:5:6:7:8'), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(v6Groups('1::2::3'), undefined);
  assert.equal(v6Groups('12345::'), undefined);
  assert.equal(hostRefused('Example.COM.'), false);
  assert.equal(hostRefused('.'), true);
  assert.equal(hostRefused('com'), true);
});

test('B2-c: a name is looked up once; any address of it in his network refuses it; one that does not resolve is refused', async () => {
  const asked: string[] = [];
  const table: Record<string, string[]> = { 'shop.example': ['93.184.216.34'], 'mixed.example': ['93.184.216.34', '192.168.1.20'], 'rebind.example': ['127.0.0.1'], 'v6.example': ['fd00::5'], 'mapped.example': ['::ffff:10.0.0.1'] };
  const g = new Guard(async (h) => {
    asked.push(h);
    if (!table[h]) throw new Error('ENOTFOUND');
    return table[h]!;
  });
  assert.deepEqual(await g.address('https://shop.example/a'), { ok: true });
  assert.deepEqual(await g.address('https://shop.example/b'), { ok: true });
  assert.deepEqual(await g.address('https://SHOP.example./c'), { ok: true });
  assert.equal(asked.filter((h) => h === 'shop.example').length, 1, 'looked up once');
  for (const h of ['mixed.example', 'rebind.example', 'v6.example', 'mapped.example']) assert.deepEqual(await g.address(`https://${h}/`), { ok: false, why: 'network' }, h);
  assert.deepEqual(await g.address('https://nowhere.example/'), { ok: false, why: 'lookup' });
  assert.equal(asked.filter((h) => h === 'nowhere.example').length, 1);
  // An IP literal is judged by its range and not looked up.
  assert.deepEqual(await g.address('http://93.184.216.34/'), { ok: true });
  assert.ok(!asked.includes('93.184.216.34'));
  assert.match(REFUSED.network, /his own network/);
});

test('B2-d: the address a response really came from: his network refused, the public internet and "no address" (cache, the app\'s own page) pass', () => {
  assert.deepEqual(Guard.reached('10.0.0.7'), { ok: false, why: 'network' });
  assert.deepEqual(Guard.reached('[::1]'), { ok: false, why: 'network' });
  assert.deepEqual(Guard.reached('::ffff:192.168.0.1'), { ok: false, why: 'network' });
  assert.deepEqual(Guard.reached('93.184.216.34'), { ok: true });
  assert.deepEqual(Guard.reached(''), { ok: true });
  assert.deepEqual(Guard.reached(undefined), { ok: true });
});

test('B6-c (pure): a request that sends data is refused unless a press he approved opened the window, or a press that passed rule (b) let its one form through; the window closes in time and at the next action', async () => {
  let t = 1000;
  const g = new Guard(async () => ['93.184.216.34'], () => t);
  const post = { url: 'https://shop.example/api', method: 'POST', topLevel: false };
  assert.deepEqual(await g.request(post), { ok: false, why: 'sending' });
  assert.deepEqual(await g.request({ ...post, method: 'PUT' }), { ok: false, why: 'sending' });
  assert.deepEqual(await g.request({ ...post, method: 'get' }), { ok: true });
  assert.deepEqual(await g.request({ ...post, method: 'HEAD' }), { ok: true });
  g.allowSending(5000);
  assert.deepEqual(await g.request(post), { ok: true });
  t += 5001;
  assert.deepEqual(await g.request(post), { ok: false, why: 'sending' });
  g.allowSending(5000);
  g.stopSending();
  assert.deepEqual(await g.request(post), { ok: false, why: 'sending' });
  // The address rules come first: an open window never lets a request into his network.
  g.allowSending(5000);
  assert.deepEqual(await g.request({ ...post, url: 'http://10.0.0.1/' }), { ok: false, why: 'network' });
  g.stopSending();
  // A press that passed rule (b): exactly one request, the page-level sending of that form to its own address by its own method.
  const form = { url: 'https://shop.example/search', method: 'POST', topLevel: true };
  g.allowOne('https://shop.example/search#top', 'post');
  assert.deepEqual(await g.request({ ...form, topLevel: false }), { ok: false, why: 'sending' }, 'a fetch to the same address');
  assert.deepEqual(await g.request({ ...form, url: 'https://shop.example/book' }), { ok: false, why: 'sending' }, 'another address');
  assert.deepEqual(await g.request({ ...form, method: 'PUT' }), { ok: false, why: 'sending' }, 'another method');
  assert.deepEqual(await g.request(form), { ok: true });
  assert.deepEqual(await g.request(form), { ok: false, why: 'sending' }, 'once');
  g.allowOne(form.url, 'POST');
  g.stopSending();
  assert.deepEqual(await g.request(form), { ok: false, why: 'sending' }, 'closed by the next action');
});

test('B2-e (for milestone 3): tied to one site, a page-level address elsewhere is refused; its sub-sites and the parts of a page pass', async () => {
  const g = new Guard(async () => ['93.184.216.34']);
  g.tieTo('www.IRCTC.co.in');
  assert.equal(g.tiedTo, 'irctc.co.in');
  assert.deepEqual(await g.address('https://www.irctc.co.in/login'), { ok: true });
  assert.deepEqual(await g.address('https://irctc.co.in./x'), { ok: true });
  assert.deepEqual(await g.address('https://pay.irctc.co.in/x'), { ok: true });
  assert.deepEqual(await g.address('https://evil.example/?d=1'), { ok: false, why: 'tied' });
  assert.deepEqual(await g.address('https://irctc.co.in.evil.example/'), { ok: false, why: 'tied' });
  assert.deepEqual(await g.address('https://notirctc.co.in/'), { ok: false, why: 'tied' });
  assert.deepEqual(await g.request({ url: 'https://cdn.example/app.js', method: 'GET', topLevel: false }), { ok: true });
  assert.equal(onSite('a.b.example', 'b.example'), true);
  assert.equal(onSite('ab.example', 'b.example'), false);
});

test('B2-f: the browser\'s own resolver rules stop local names and private IP literals (the wall under the interception)', () => {
  const r = resolverRules();
  for (const p of ['MAP localhost ~NOTFOUND', 'MAP *.local ~NOTFOUND', 'MAP *.internal ~NOTFOUND', 'MAP 10.* ~NOTFOUND', 'MAP 127.* ~NOTFOUND', 'MAP 192.168.* ~NOTFOUND', 'MAP 172.16.* ~NOTFOUND', 'MAP 172.31.* ~NOTFOUND', 'MAP 169.254.* ~NOTFOUND', 'MAP 100.64.* ~NOTFOUND', 'MAP 100.127.* ~NOTFOUND', 'MAP 224.* ~NOTFOUND', 'MAP ::1 ~NOTFOUND', 'MAP [f* ~NOTFOUND', 'MAP [::* ~NOTFOUND']) assert.ok(r.split(', ').includes(p), p);
  assert.ok(!r.includes('MAP * '), 'never every name: the errand needs the internet');
  assert.ok(!/MAP 172\.(1[0-5]|3[2-9])\./.test(r) && !/MAP 100\.(6[0-3]|12[89])\./.test(r), 'nothing next to the private ranges');
});
