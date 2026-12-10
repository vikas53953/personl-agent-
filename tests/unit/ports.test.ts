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
