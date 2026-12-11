#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
echo "==> Thiết lập DocClone Studio (Offline OpenCV + Tesseract OCR)"

if ! command -v tesseract >/dev/null 2>&1; then
  echo "[!] Chưa tìm thấy Tesseract OCR trên máy."
  echo "    - Ubuntu/Debian: sudo apt-get install -y tesseract-ocr tesseract-ocr-vie tesseract-ocr-eng"
  echo "    - macOS:         brew install tesseract tesseract-lang"
  echo "    - Windows:       Cài Tesseract OCR từ UB-Mannheim (chọn thêm gói ngôn ngữ Vietnamese)"
fi

echo "==> Tạo môi trường Python cục bộ tại engine/.venv..."
python3 -m venv "$ROOT_DIR/engine/.venv"
"$ROOT_DIR/engine/.venv/bin/pip" install --upgrade pip
"$ROOT_DIR/engine/.venv/bin/pip" install -r "$ROOT_DIR/engine/requirements.txt"

echo "==> Cài đặt Node/Electron dependencies..."
cd "$ROOT_DIR"
npm install

echo "==> Hoàn tất! Chạy ứng dụng desktop bằng lệnh: npm run dev"
