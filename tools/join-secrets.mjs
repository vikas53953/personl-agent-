// Second half of tools/scan-secrets.sh: joins the four gitleaks results into one, without any key text, and says for
// each find whether its commit is in the branch being checked ("here") and whether it is dealt with ("known").
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [work, mark, knownFile, out] = process.argv.slice(2);
const json = (name) => JSON.parse(fs.readFileSync(path.join(work, name), 'utf8'));
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n');

// For a find in the messages or names: the nearest start mark above it gives the commit.
function placed(part, label) {
  const text = lines(path.join(work, `${part}.txt`));
  return json(`${part}.json`).map((x) => {
    // gitleaks may count a find's line one too low: a mark on the line itself belongs to the commit it opens.
    let i = Math.min(x.StartLine, text.length) - 1;
    while (i >= 0 && !text[i].startsWith(`${mark} `)) i--;
    return { ...x, File: label, Commit: i < 0 ? '' : text[i].slice(mark.length + 1).trim(), StartLine: x.StartLine - i };
  });
}

const branch = new Set(lines(path.join(work, 'branch.txt')));
const known = new Set(
  lines(knownFile).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/)[0]),
);
const all = [...json('files.json'), ...placed('messages', '(commit message)'), ...placed('names', '(file name)'), ...placed('merges', '(typed in a merge)')];
// A file whose name holds a key is not named: this result is shown on a public page.
const namesWithKey = new Set(all.filter((x) => x.File === '(file name)').map((x) => x.Commit));
const seen = new Map();
const finds = all.map((x) => {
  // One id for one find in one place, so that clearing it clears nothing else.
  const place = [x.Commit, x.RuleID, x.File, x.StartLine, x.StartColumn].join('\n');
  const nth = (seen.get(place) ?? 0) + 1;
  seen.set(place, nth);
  const id = crypto.createHash('sha256').update(`${place}\n${nth}`).digest('hex').slice(0, 16);
  const File = !x.File.startsWith('(') && namesWithKey.has(x.Commit) ? '[name hidden]' : x.File;
  // A find whose commit cannot be told counts as this branch: better a false stop than a missed key.
  return { id, RuleID: x.RuleID, File, Commit: x.Commit, here: !x.Commit || branch.has(x.Commit), known: known.has(id) };
});
fs.writeFileSync(out, JSON.stringify(finds));
