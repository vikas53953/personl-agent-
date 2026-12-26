import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// S-3 / law 2: the agent dials out and never listens. This guards the source;
// the owner's PC script checks the running process as well.
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  );
}

test('S-3: no source file opens a listening socket', () => {
  const banned = [/\.listen\s*\(/, /createServer\s*\(/, /from ['"]node:(http|https|net|dgram|http2)['"]/, /WebSocketServer/];
  for (const file of sources('src')) {
    const text = readFileSync(file, 'utf8');
    for (const re of banned) assert.ok(!re.test(text), `${file} matches ${re}`);
  }
});

test('S-3 / S2-W1: the WhatsApp files are scanned too, and only one of them may load the library', () => {
  const wa = sources(join('src', 'channels', 'whatsapp'));
  assert.ok(wa.length >= 4, 'the WhatsApp adapter files are where the scan looks');
  assert.ok(sources('src').includes(join('src', 'channels', 'whatsapp', 'adapter.ts')));
  // The library is loaded by one file, with a dynamic import, never with a static one.
  for (const file of sources('src')) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!/from ['"]baileys['"]|require\(['"]baileys['"]\)|import\(['"]baileys['"]\)/.test(text), `${file} loads baileys statically`);
    if (/['"]baileys['"]/.test(text)) assert.equal(file, join('src', 'channels', 'whatsapp', 'baileys-socket.ts'));
  }
});

test('S-3 / S2-W1: the installed baileys package, when present, opens no listening socket', (t) => {
  const lib = join('node_modules', 'baileys', 'lib');
  let files: string[];
  try {
    files = readdirSync(lib, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js'));
  } catch {
    t.skip('baileys is not installed (it is optional); nothing to scan');
    return;
  }
  const banned = [/\.listen\s*\(/, /createServer\s*\(/, /WebSocketServer/];
  for (const f of files) {
    const text = readFileSync(join(lib, f), 'utf8');
    for (const re of banned) assert.ok(!re.test(text), `baileys/lib/${f} matches ${re}`);
  }
});
