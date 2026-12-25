#!/usr/bin/env bash
# Looks for keys in the commits of every branch: file contents, file names and commit messages.
# Usage: tools/scan-secrets.sh <result.json>     (GITLEAKS names the gitleaks program if it is not on the PATH)
#
# Found keys do not change the exit code (tools/report.mjs decides). It ends with 1 only when the scan did not cover
# everything: gitleaks itself ends with 0 even when git fails under it, so its own word is not enough.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$(dirname "$1")"
out=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
bin=${GITLEAKS:-gitleaks}
repo=$(git rev-parse --absolute-git-dir)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rm -f "$out"
if [ "$(git rev-parse --is-shallow-repository)" != false ]; then
  echo "The secret scan needs the whole history, and this copy holds only a part of it (git fetch --unshallow)." >&2
  exit 1
fi

# The rules are named here and gitleaks runs in an empty folder, so that a .gitleaks.toml or .gitleaksignore added to
# the repository cannot quietly switch the scan off. The added rule: gitleaks' own one sees a Telegram bot token only
# when the word "telegram" stands just before it.
cat > "$work/rules.toml" <<'RULES'
[extend]
useDefault = true
[[rules]]
id = "telegram-token-bare"
description = "Telegram bot token"
regex = '''\b([0-9]{8,10}:AA[A-Za-z0-9_-]{33})'''
secretGroup = 1
keywords = [":aa"]
RULES
common=(--config "$work/rules.toml" --ignore-gitleaks-allow --redact=100 --no-banner --no-color --exit-code 0 --report-format json)
# --text: a file marked or guessed as binary is read too. Merges are read on their own, below.
which=(--all --no-merges --text)
mkdir "$work/empty"
cd "$work/empty"

git --git-dir="$repo" log "${which[@]}" --format=%H --shortstat > "$work/log.txt"
# Commits that add text. A rename or an empty commit has no text to scan, and gitleaks leaves it out.
expected=$(grep -cE ' [1-9][0-9]* insertions?\(\+\)' "$work/log.txt" || true)
"$bin" git "${common[@]}" --log-opts="${which[*]}" --report-path "$work/files.json" "$repo" 2>&1 | tee "$work/files.log"

# A line nobody can have written into a message beforehand marks where each commit starts.
mark="commit-$(node -p 'crypto.randomUUID()')"
git --git-dir="$repo" log --all --format="$mark %H%n%B" > "$work/messages.txt"
# In names, dots and slashes become spaces: a key followed by ".txt" is not seen as one.
git --git-dir="$repo" log --all --remerge-diff --format="$mark %H" --name-only | sed 's#[./]# #g' > "$work/names.txt"
# Of a merge, the lines that were typed while merging (a find that came in with a branch is reported there). Git can
# work that out for two parents only: a merge of more is compared with its first parent.
{
  git --git-dir="$repo" log --all --min-parents=2 --max-parents=2 --remerge-diff --text --format="$mark %H"
  git --git-dir="$repo" log --all --min-parents=3 --diff-merges=first-parent --text --format="$mark %H"
} | sed -n -e "/^$mark /p" -e 's/^+//p' > "$work/merges.txt"
for part in messages names merges; do
  "$bin" stdin "${common[@]}" --report-path "$work/$part.json" < "$work/$part.txt" 2>&1 | tee "$work/$part.log"
done

scanned=$(sed -nE 's/.* ([0-9]+) commits scanned.*/\1/p' "$work/files.log")
if grep -qE ' (ERR|FTL) ' "$work"/*.log || [ "$expected" -eq 0 ] || [ "${scanned:-0}" -lt "$expected" ]; then
  echo "The secret scan did not cover everything: ${scanned:-0} of at least $expected commits." >&2
  exit 1
fi
git --git-dir="$repo" rev-list HEAD > "$work/branch.txt"
node "$here/join-secrets.mjs" "$work" "$mark" "$here/known-secrets.txt" "$out"
echo "Covered $scanned commits."
