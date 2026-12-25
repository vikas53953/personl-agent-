// Turns a scanner's JSON result into a short summary: printed, and added to the run's summary page on GitHub.
// Usage: node tools/report.mjs <lint|deps|secrets|code> <result.json>
// Two kinds of finding end with exit code 1, so that the check goes red: a key in this branch, and a package with a
// high or critical weakness. Lint and code findings are only reported. A result that is missing or unreadable also
// ends with 1, because that means the scan did not run. It never prints the text of a secret.
import fs from 'node:fs';
import path from 'node:path';

const [kind, file] = process.argv.slice(2);
const lines = [];
let stop = false;
const say = (s = '') => lines.push(s);

function read() {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function table(head, rows) {
  say(`| ${head.join(' | ')} |`);
  say(`| ${head.map(() => '---').join(' | ')} |`);
  for (const r of rows) say(`| ${r.join(' | ')} |`);
  say();
}

const top = (counts, n = 15) => Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n);
const rel = (p) => path.relative(process.cwd(), p).split(path.sep).join('/');
// A key can sit in a file's name too: long runs of mixed letters and digits are hidden.
const hide = (s) => String(s).replace(/[A-Za-z0-9_-]{20,}/g, (w) => (/\d/.test(w) && /[A-Za-z]/.test(w) ? '[hidden]' : w));

// The shape each scanner writes when it really ran. Anything else counts as not run.
const ran = {
  lint: (d) => Array.isArray(d) && d.length > 0,
  secrets: (d) => Array.isArray(d),
  deps: (d) => !d.error && d.metadata?.vulnerabilities !== undefined && d.metadata.dependencies?.total > 0,
  code: (d) => Array.isArray(d.runs) && d.runs.length > 0 && d.runs.every((r) => Array.isArray(r.results)),
};
const raw = read();
const data = raw !== null && ran[kind]?.(raw) ? raw : null;

if (data === null) {
  say(`## ${kind}: NOT RUN`);
  say(`No usable result at \`${file}\`. Read this as "not run", never as "nothing found".`);
} else if (kind === 'lint') {
  const byRule = {};
  const byFile = {};
  let total = 0;
  let broken = 0;
  for (const f of data) {
    for (const m of f.messages) {
      total++;
      if (m.fatal) broken++;
      const rule = m.ruleId ?? 'file could not be read';
      byRule[rule] = (byRule[rule] ?? 0) + 1;
      byFile[rel(f.filePath)] = (byFile[rel(f.filePath)] ?? 0) + 1;
    }
  }
  say(`## Lint: ${total} finding${total === 1 ? '' : 's'} in ${data.length} files`);
  if (broken) say(`${broken} of them are files the linter could not read at all.`);
  if (total) {
    table(['Rule', 'Count'], top(byRule, 30));
    table(['File', 'Count'], top(byFile));
  }
} else if (kind === 'deps') {
  const v = data.metadata?.vulnerabilities ?? {};
  const total = v.total ?? 0;
  say(`## Packages: ${total} with a known weakness`);
  say(`Critical ${v.critical ?? 0}, high ${v.high ?? 0}, moderate ${v.moderate ?? 0}, low ${v.low ?? 0}. ` +
    `Checked ${data.metadata?.dependencies?.total ?? '?'} packages from package-lock.json.`);
  say();
  stop = (v.critical ?? 0) + (v.high ?? 0) > 0;
  if (stop) say('**Do not merge:** update the packages marked high or critical first.\n');
  const rows = Object.values(data.vulnerabilities ?? {}).map((x) => [
    x.name, x.severity, x.isDirect ? 'ours' : 'pulled in by another package', x.fixAvailable ? 'yes' : 'no',
  ]);
  if (rows.length) table(['Package', 'Severity', 'Whose', 'Fix available'], rows);
} else if (kind === 'secrets') {
  say(`## Secrets: ${data.length} possible key${data.length === 1 ? '' : 's'} in the history`);
  if (data.length) {
    say('The text of each one is hidden on purpose. This repository is public: treat a real one as leaked and change it.');
    say();
    stop = data.some((x) => x.here && !x.known);
    if (stop) say('**Do not merge:** this branch holds a key. Change the key first; docs/CHECKS.md says what to do next.\n');
    const seen = {};
    for (const x of data) {
      const k = `${x.RuleID} | ${hide(x.File)} | ${String(x.Commit ?? '').slice(0, 7)} | ${x.known ? 'dealt with' : x.here ? 'this branch' : 'another branch'} | ${x.id}`;
      seen[k] = (seen[k] ?? 0) + 1;
    }
    table(['Kind', 'File', 'Commit', 'Where', 'Id', 'Count'], top(seen, 1000).map(([k, n]) => [...k.split(' | '), n]));
  }
} else if (kind === 'code') {
  const found = (data.runs ?? []).flatMap((x) => x.results ?? []);
  const byRule = {};
  for (const x of found) byRule[x.ruleId] = (byRule[x.ruleId] ?? 0) + 1;
  say(`## Code: ${found.length} finding${found.length === 1 ? '' : 's'}`);
  if (found.length) {
    say("Where each one is: the repository's Security tab.");
    say();
    table(['Kind', 'Count'], top(byRule, 30));
  }
}

const out = lines.join('\n') + '\n';
process.stdout.write(out);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out);
if (data === null || stop) process.exitCode = 1;
