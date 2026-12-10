#!/usr/bin/env bash
# Installs the personal agent as an always-on service on a Linux server with systemd.
#
#   sudo bash scripts/install-linux.sh
#
# Run it from the agent's folder (the copy of the repository on the server).
# What it does, and nothing else:
#   1. makes a system user "saathi" (home /home/saathi, for the Claude Code sign-in)
#   2. copies the app to /opt/saathi and builds it there (owned by root, read-only for saathi)
#   3. makes the data folder /var/lib/saathi (mode 0700, owned by saathi)
#   4. makes an empty settings file /etc/saathi/env (mode 0600, owned by root) if there is none
#   5. writes /etc/systemd/system/saathi.service and enables it at boot (it does not start it)
# It installs no packages, opens no port, and never prints the settings file.
# Running it a second time changes nothing unless the app's files changed.

set -euo pipefail
umask 022

NAME=saathi
APP_DIR=/opt/saathi
DATA_DIR=/var/lib/saathi
ENV_DIR=/etc/saathi
ENV_FILE=/etc/saathi/env
HOME_DIR=/home/saathi
UNIT_FILE=/etc/systemd/system/saathi.service
NODE=/usr/bin/node
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_PARTS=(package.json package-lock.json tsconfig.json src tests)

say() { printf '%s\n' "$*"; }
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die 'run it with sudo: sudo bash scripts/install-linux.sh'
command -v systemctl >/dev/null 2>&1 || die 'this machine has no systemd (systemctl not found).'
[ -f "$REPO/package.json" ] && [ -d "$REPO/src" ] || die "run it from the agent's folder; $REPO does not look like one."
[ -x "$NODE" ] || die "Node.js was not found at $NODE. Install Node.js 22.13 or newer first (see docs/SETUP-SERVER.md)."
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' \
  || die "Node.js at $NODE is $("$NODE" --version); version 22.13 or newer is needed."
command -v npm >/dev/null 2>&1 || die 'npm was not found. It comes with Node.js; install Node.js again.'

# 1. The user.
if id -u "$NAME" >/dev/null 2>&1; then
  say "User $NAME: already there."
else
  useradd --system --create-home --home-dir "$HOME_DIR" --shell /bin/bash --user-group "$NAME"
  say "User $NAME: made."
fi
# Claude Code keeps its sign-in in ~/.claude. The unit lets the service write only there and in the data folder,
# and systemd refuses to start the service if that folder is missing.
install -d -m 0700 -o "$NAME" -g "$NAME" "$HOME_DIR/.claude"

# 2. The app. Copied and built only when its files differ from what is installed.
changed=0
for part in "${APP_PARTS[@]}"; do
  [ -e "$REPO/$part" ] || die "$REPO/$part is missing."
  diff -rq "$REPO/$part" "$APP_DIR/$part" >/dev/null 2>&1 || changed=1
done
[ -f "$APP_DIR/dist/src/main.js" ] || changed=1
if [ "$changed" -eq 1 ]; then
  say "App: copying to $APP_DIR and building (this takes a minute)..."
  install -d -m 0755 -o root -g root "$APP_DIR"
  for part in "${APP_PARTS[@]}"; do
    rm -rf "${APP_DIR:?}/$part"
    cp -R "$REPO/$part" "$APP_DIR/$part"
  done
  rm -rf "${APP_DIR:?}/dist" "${APP_DIR:?}/node_modules"
  (
    cd "$APP_DIR"
    npm ci --no-audit --no-fund --loglevel=error
    npm run --silent build
    npm prune --omit=dev --no-audit --no-fund --loglevel=error
  ) || die 'the build failed. Nothing was started.'
  chown -R root:root "$APP_DIR"
  chmod -R u=rwX,go=rX "$APP_DIR"
  say "App: installed in $APP_DIR."
else
  say "App: already up to date."
fi

# 3. The data folder: the database, the lock file and the WhatsApp session.
install -d -m 0700 -o "$NAME" -g "$NAME" "$DATA_DIR"
chmod 0700 "$DATA_DIR"
say "Data folder: $DATA_DIR (only $NAME can open it)."

# 4. The settings file. An existing one is never overwritten or shown.
install -d -m 0700 -o root -g root "$ENV_DIR"
if [ -f "$ENV_FILE" ]; then
  say "Settings file: $ENV_FILE already there, left as it is."
else
  install -m 0600 -o root -g root /dev/null "$ENV_FILE"
  say "Settings file: $ENV_FILE made, empty. Put your .env lines in it."
fi
chmod 0600 "$ENV_FILE"
chown root:root "$ENV_FILE"

# 5. The service. The text below is the unit from docs/sprint2/spec.md, word for word.
unit_tmp="$(mktemp)"
trap 'rm -f "$unit_tmp"' EXIT
cat > "$unit_tmp" <<'UNIT'
[Unit]
Description=Saathi personal agent
After=network-online.target
Wants=network-online.target
[Service]
User=saathi
WorkingDirectory=/opt/saathi
EnvironmentFile=/etc/saathi/env
Environment=AGENT_DATA_DIR=/var/lib/saathi
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning dist/src/main.js
Restart=always
RestartSec=10
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/var/lib/saathi /home/saathi/.claude
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
UNIT
if cmp -s "$unit_tmp" "$UNIT_FILE"; then
  say "Service: $UNIT_FILE already there."
else
  install -m 0644 -o root -g root "$unit_tmp" "$UNIT_FILE"
  systemctl daemon-reload
  say "Service: $UNIT_FILE written."
fi
if systemctl is-enabled --quiet "$NAME" 2>/dev/null; then
  say "Service: already starts at boot."
else
  systemctl enable --quiet "$NAME"
  say "Service: starts at boot from now on (not started yet)."
fi

say 'Installed. Next: sign in Claude Code as saathi.'
