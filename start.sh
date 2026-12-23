#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [ ! -f .env ] && [ -f .env.example ]; then
  echo "[milo-server] Tip: copy .env.example to .env to customize settings."
fi

if [ ! -d node_modules ]; then
  echo "[milo-server] Installing dependencies..."
  npm install --omit=dev
fi

echo "[milo-server] Starting server..."
exec node index.js
