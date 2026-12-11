# Build & Đóng gói bộ cài đặt Windows (.exe Setup + Portable .exe) cho DocClone Studio
$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $RootDir

Write-Host "==> [1/4] Kiem tra & tao moi truong Python Engine..." -ForegroundColor Cyan
if (-not (Test-Path "engine\.venv\Scripts\python.exe")) {
    python -m venv engine\.venv
}
& "engine\.venv\Scripts\python.exe" -m pip install --upgrade pip -q
& "engine\.venv\Scripts\pip.exe" install -r engine\requirements.txt pyinstaller -q

Write-Host "==> [2/4] Dong goi Python Offline Engine thanh docclone-engine.exe (PyInstaller)..." -ForegroundColor Cyan
Set-Location "$RootDir\engine"
& "$RootDir\engine\.venv\Scripts\pyinstaller.exe" --noconfirm --clean --distpath "$RootDir\dist-engine" --workpath "$RootDir\build\pyinstaller-work" build_engine.spec
Set-Location $RootDir

Write-Host "==> [3/4] Tuy chon: Gom Tesseract OCR + goi Tieng Viet (vie+eng) vao resources\tesseract..." -ForegroundColor Cyan
$TessSrc = "C:\Program Files\Tesseract-OCR"
if (Test-Path "$TessSrc\tesseract.exe") {
    New-Item -ItemType Directory -Force -Path "resources\tesseract\tessdata" | Out-Null
    Copy-Item "$TessSrc\tesseract.exe" "resources\tesseract\" -Force
    Copy-Item "$TessSrc\*.dll" "resources\tesseract\" -Force
    foreach ($langFile in @("eng.traineddata", "vie.traineddata", "osd.traineddata")) {
        if (Test-Path "$TessSrc\tessdata\$langFile") {
            Copy-Item "$TessSrc\tessdata\$langFile" "resources\tesseract\tessdata\" -Force
        }
    }
    Write-Host "    Da nhung san Tesseract OCR + Vietnamese vao bo cai .exe!" -ForegroundColor Green
} else {
    New-Item -ItemType Directory -Force -Path "resources" | Out-Null
    Write-Host "    [Luu y] Khong thay C:\Program Files\Tesseract-OCR - app se dung Tesseract cai tren may nguoi dung." -ForegroundColor Yellow
}

Write-Host "==> [4/4] Build React/Vite + Electron va dong goi file cai dat .exe..." -ForegroundColor Cyan
npm install --no-audit --no-fund
npm run build
npx electron-builder --win --x64 --publish never
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`n==> HOAN TAT! File cai dat .exe nam trong thu muc: $RootDir\release" -ForegroundColor Green
