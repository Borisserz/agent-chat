#!/bin/sh
set -e

LOCK_FILE="/app/package-lock.json"
STAMP_FILE="/app/node_modules/.package-lock.sha256"

if [ ! -f "$LOCK_FILE" ]; then
  echo "package-lock.json not found" >&2
  exit 1
fi

LOCK_HASH="$(sha256sum "$LOCK_FILE" | awk '{print $1}')"
CURRENT_HASH=""
if [ -f "$STAMP_FILE" ]; then
  CURRENT_HASH="$(cat "$STAMP_FILE")"
fi

if [ ! -x /app/node_modules/.bin/vite ] || [ "$LOCK_HASH" != "$CURRENT_HASH" ]; then
  echo "Syncing frontend dependencies from package-lock.json..."
  npm ci
  printf '%s\n' "$LOCK_HASH" > "$STAMP_FILE"
fi

exec "$@"
