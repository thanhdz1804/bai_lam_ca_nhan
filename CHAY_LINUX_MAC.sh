#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [ ! -x "$ROOT_DIR/engine/.venv/bin/python" ] || [ ! -d "$ROOT_DIR/node_modules" ]; then
  echo "==> Chưa cài đặt môi trường. Đang chạy scripts/setup-engine.sh..."
  bash "$ROOT_DIR/scripts/setup-engine.sh"
fi

echo "==> Đang khởi chạy DocClone Studio..."
npm run dev
