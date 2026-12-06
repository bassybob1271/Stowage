#!/bin/bash
# BazzyBox auto-update for the Mac mini: when something new is merged into main on GitHub,
# pull it, rebuild and restart BazzyBox (and Bazzy Live, which runs beside it). Merge a pull
# request from your phone and box.bazzy.tv updates within about 5 minutes.
#
#   deploy/mac-mini/auto-update.sh install    # once (./update does this for you): checks every 5 minutes
#   deploy/mac-mini/auto-update.sh now        # check and update right now
#   deploy/mac-mini/auto-update.sh status     # on/off, what's running, last log lines
#   deploy/mac-mini/auto-update.sh uninstall  # stop checking
#
# Safe by design:
#   - Only code from main. Never touches .env, mounts.yaml, the database or anyone's files.
#   - Skips (and logs why) if this copy has local edits, isn't on main, or can't fast-forward.
#   - Waits while a Bazzy Live show is on air: the restart would cut the stream.
#   - If a build fails, the running version stays up and the next check tries again.
set -uo pipefail

LABEL="io.bazzy.box.autoupdate"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/bazzybox-auto-update.log"
DEPLOYED="$HOME/Library/Application Support/bazzybox-deployed-commit"
SCRIPT="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
NODE_BIN="$(brew --prefix node@22 2>/dev/null)/bin"; [ -d "$NODE_BIN" ] && export PATH="$NODE_BIN:$PATH"

mkdir -p "$(dirname "$LOG")" "$(dirname "$DEPLOYED")"
log() { printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"; }

install() {
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$SCRIPT</string><string>check</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  git -C "$ROOT" rev-parse HEAD > "$DEPLOYED"
  log "installed: checking GitHub every 5 minutes ($ROOT)"
  echo "✓ Auto-update is on: merges to main reach box.bazzy.tv within about 5 minutes."
}

uninstall() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  log "uninstalled"
  echo "✓ Auto-update is off."
}

status() {
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then echo "Auto-update: ON"; else echo "Auto-update: OFF"; fi
  echo "Checked out: $(git -C "$ROOT" log -1 --format='%h %s (%cr)')"
  echo "Running:     $(cut -c1-7 "$DEPLOYED" 2>/dev/null || echo unknown)"
  echo "--- last log lines ---"
  tail -n 12 "$LOG" 2>/dev/null || echo "(no log yet)"
}

on_air() {
  # Bazzy Live in this repo (apps/live) and on the bazzy-tv platform.
  curl -s -m 4 http://127.0.0.1:8790/api/streams | grep -q '"status":"live"' && return 0
  curl -s -m 4 http://localhost:8000/api/v1/live/home-rails | grep -q '"live_state": *"on_air"' && return 0
  return 1
}

check() {
  LOCK="/tmp/$LABEL.lock"
  if ! mkdir "$LOCK" 2>/dev/null; then
    if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then rm -rf "$LOCK"; mkdir "$LOCK"; else exit 0; fi
  fi
  trap 'rm -rf "$LOCK"' EXIT

  cd "$ROOT" || { log "repo not found at $ROOT"; exit 1; }
  git fetch --quiet origin main 2>>"$LOG" || { log "couldn't reach GitHub; will try again"; exit 0; }
  local here there built
  here=$(git rev-parse HEAD); there=$(git rev-parse origin/main); built=$(cat "$DEPLOYED" 2>/dev/null)
  [ "$here" = "$there" ] && [ "$built" = "$here" ] && exit 0

  if [ "$here" != "$there" ]; then
    [ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || { log "skipped: this copy is on branch $(git rev-parse --abbrev-ref HEAD), not main"; exit 0; }
    [ -z "$(git status --porcelain --untracked-files=no)" ] || { log "skipped: this copy has local edits; run 'git status' to see them"; exit 0; }
    git merge-base --is-ancestor HEAD origin/main || { log "skipped: this copy and GitHub have split; run 'git pull' by hand once"; exit 0; }
  fi
  if on_air; then log "waiting: a Bazzy Live show is on air; will update after it ends"; exit 0; fi

  if [ "$here" != "$there" ]; then
    git merge --ff-only --quiet origin/main 2>>"$LOG" || { log "pull failed (an untracked file in the way?); will try again"; exit 0; }
    log "updated $(git rev-parse --short "$here") → $(git rev-parse --short "$there"): $(git log -1 --format=%s)"
  fi
  here=$(git rev-parse HEAD)

  { pnpm install --frozen-lockfile --prefer-offline \
    && pnpm --filter @stowage/web build \
    && pnpm --filter "@stowage/server..." build; } >>"$LOG" 2>&1 \
    || { log "build failed: BazzyBox keeps running the previous version; will try again"; exit 0; }
  launchctl kickstart -k "gui/$(id -u)/io.bazzy.stack"
  sleep 10
  if curl -fs -m 5 http://127.0.0.1:8787/api/health >/dev/null; then
    echo "$here" > "$DEPLOYED"; log "live: $(git log -1 --format='%h %s')"
  else
    log "restarted, but BazzyBox didn't answer yet: see ~/Library/Logs/bazzy.log"
  fi
}

case "${1:-status}" in
  install) install ;;
  uninstall) uninstall ;;
  status) status ;;
  now|check) check ;;
  *) echo "usage: $0 install|now|status|uninstall"; exit 1 ;;
esac
