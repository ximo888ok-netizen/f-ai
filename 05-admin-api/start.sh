#!/usr/bin/env sh
set -eu
if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi
if [ ! -d node_modules ]; then
  echo "node_modules missing, run: npm ci --omit=dev" >&2
  exit 1
fi
exec node src/server-admin.js
