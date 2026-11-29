#!/bin/bash
# Set a BazzyBox account's password on this Mac (no email needed).
#   bash ~/Stowage/deploy/mac-mini/box-password.sh
# The password is typed hidden and passed on stdin, never on the command line.
cd "${STOWAGE_DIR:-$HOME/Stowage}" || { echo "✗ Can't find ~/Stowage"; exit 1; }
[ -f apps/server/dist/tools/set-password.js ] || { echo "✗ BazzyBox needs updating first: git pull --ff-only && bash deploy/mac-mini/setup.sh"; exit 1; }
export PATH="$(brew --prefix node@22 2>/dev/null)/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
read -r -p "BazzyBox account email: " EMAIL
read -r -s -p "New password (10+ characters): " PW; echo
read -r -s -p "Same password again: " PW2; echo
[ "$PW" = "$PW2" ] || { echo "✗ The two passwords don't match."; exit 1; }
printf '%s\n%s\n' "$EMAIL" "$PW" | node --env-file=.env apps/server/dist/tools/set-password.js 2>&1 | grep -v '^{"t"'
