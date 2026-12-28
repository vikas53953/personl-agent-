import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import test from 'node:test';
import { beside, fitHeight, look, sameShare, waits } from '../../src/picture-look.js';

/** A PNG as the browser writes it: a page of `end` rows with lines on it, then one flat colour. */
function png(width: number, height: number, end: number): Uint8Array {
  const raw = Buffer.alloc((width * 4 + 1) * height, 255);
  for (let y = 0; y < height; y++) {
    const at = y * (width * 4 + 1);
    raw[at] = 0;
    if (y < end) for (let x = 0; x < width; x++) raw.fill((x * 7 + y * 13) % 256, at + 1 + x * 4, at + 4 + x * 4);
  }
  const part = (type: string, body: Buffer): Buffer => {
    const b = Buffer.alloc(12 + body.length);
    b.writeUInt32BE(body.length, 0);
    b.write(type, 4, 'latin1');
    body.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + body.length)), 8 + body.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), part('IHDR', head), part('IDAT', deflateSync(raw, { level: 1 })), part('IEND', Buffer.alloc(0))]));
}

test('JIG-119 a: a finished picture is judged beside the bot, with the same answers, and the bot keeps moving', async (t) => {
  const first = png(2160, 2700, 2700);
  const long = png(2160, 5400, 3600);
  await beside('look', png(4, 4, 2)); // the thread is up
  let began = performance.now();
  const plain = [look(first), look(long), fitHeight(first, long, 1350), sameShare(first, long)];
  const here = performance.now() - began;
  assert.equal(plain[2], 1840);
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 5);
  began = performance.now();
  const got = await Promise.all([beside('look', first), beside('look', long), beside('fitHeight', first, long, 1350), beside('sameShare', first, long)]);
  const there = performance.now() - began;
  clearInterval(beat);
  assert.deepEqual(got, plain);
  t.diagnostic(`on the bot's thread ${Math.round(here)} ms in one go; beside it ${Math.round(there)} ms, longest stand-still ${Math.round(longest)} ms`);
  assert.ok(longest < here / 3, `stood still ${longest} ms of ${here}`);
  assert.equal(await beside('look', new Uint8Array(10)), undefined); // not a picture: not judged, as before
});

test('JIG-119 b: when the thread for it ends in the middle, the picture is still judged', async () => {
  const first = png(2160, 2700, 2700);
  const post = Worker.prototype.postMessage;
  let ended = 0;
  Worker.prototype.postMessage = function (this: Worker, ...a: Parameters<typeof post>) {
    post.apply(this, a);
    ended++;
    void this.terminate();
  };
  try {
    assert.deepEqual(await beside('look', first), look(first));
  } finally {
    Worker.prototype.postMessage = post;
  }
  assert.equal(ended, 1);
  await sleep(20);
  assert.deepEqual(await beside('look', first), look(first)); // and the next one has a new thread
});

test('JIG-119 c: a thread that never answers is given up after the limit, and everything asked is still judged', async () => {
  const first = png(400, 300, 300);
  const post = Worker.prototype.postMessage;
  let lost = 0;
  Worker.prototype.postMessage = () => void lost++;
  waits.answerMs = 300;
  try {
    const began = performance.now();
    assert.deepEqual(await Promise.all([beside('look', first), beside('sameShare', first, first)]), [look(first), 1]);
    const took = performance.now() - began;
    assert.ok(took >= 290 && took < 2000, `${took} ms`);
  } finally {
    Worker.prototype.postMessage = post;
    waits.answerMs = 60_000;
  }
  assert.equal(lost, 2);
  assert.deepEqual(await beside('look', first), look(first));
});
