#!/usr/bin/env bash
# Looks for keys in every commit of every branch: file contents, file names and commit messages.
# Usage: tools/scan-secrets.sh <result.json>     (GITLEAKS names the gitleaks program if it is not on the PATH)
#
# Found keys do not change the exit code. It ends with 1 only when the scan did not cover everything: gitleaks itself
# ends with 0 even when git fails under it, so its own word is not enough.
set -euo pipefail
out=$1
bin=${GITLEAKS:-gitleaks}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rm -f "$out"

# Named here, so that a .gitleaks.toml added to the repository cannot quietly switch the scan off.
printf '[extend]\nuseDefault = true\n' > "$work/rules.toml"
common=(--config "$work/rules.toml" --ignore-gitleaks-allow --redact=100 --no-banner --no-color --exit-code 0 --report-format json)

# Merges are compared with their first parent: without this, a key added only while merging is missed.
git log --all --diff-merges=first-parent --format=%H --shortstat > "$work/log.txt"
# Commits that add text. A rename, a binary file or an empty commit has no text to scan, and gitleaks leaves it out.
expected=$(grep -cE ' [1-9][0-9]* insertions?\(\+\)' "$work/log.txt" || true)
"$bin" git "${common[@]}" --log-opts="--all --diff-merges=first-parent" --report-path "$work/files.json" . 2>&1 | tee "$work/files.log"

git log --all --diff-merges=first-parent --format=%B --name-only > "$work/words.txt"
"$bin" stdin "${common[@]}" --report-path "$work/words.json" < "$work/words.txt" 2>&1 | tee "$work/words.log"

scanned=$(sed -nE 's/.* ([0-9]+) commits scanned.*/\1/p' "$work/files.log")
if grep -qE ' (ERR|FTL) ' "$work/files.log" "$work/words.log" || [ "$expected" -eq 0 ] || [ "${scanned:-0}" -lt "$expected" ]; then
  echo "The secret scan did not cover everything: ${scanned:-0} of at least $expected commits." >&2
  exit 1
fi
node -e '
  const [files, words, out] = process.argv.slice(1);
  const read = (f) => JSON.parse(require("fs").readFileSync(f, "utf8"));
  const named = read(words).map((x) => ({ ...x, File: "(a commit message or a file name)", Commit: "" }));
  require("fs").writeFileSync(out, JSON.stringify([...read(files), ...named]));
' "$work/files.json" "$work/words.json" "$out"
echo "Covered $scanned commits."
