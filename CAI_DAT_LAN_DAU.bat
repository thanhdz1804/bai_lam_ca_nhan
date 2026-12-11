@echo off
title DocClone Studio - Cai dat lan dau (Windows)
cd /d "%~dp0"

echo ========================================================
echo   DocClone Studio - Cai dat moi truong chay Offline
echo ========================================================
echo.

where python >nul 2>nul
if errorlevel 1 (
    echo [LOI] Chua tim thay Python 3.10+. Vui long cai Python tu python.org va tich chon "Add Python to PATH".
    pause
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo [LOI] Chua tim thay Node.js 20+. Vui long cai Node.js LTS tu nodejs.org.
    pause
    exit /b 1
)

where tesseract >nul 2>nul
if errorlevel 1 (
    if not exist "C:\Program Files\Tesseract-OCR\tesseract.exe" (
        echo [LUU Y] Chua thay Tesseract OCR. Dang thu cai qua winget...
        where winget >nul 2>nul
        if not errorlevel 1 (
            winget install -e --id UB-Mannheim.TesseractOCR
        ) else (
            echo Hay tai va cai Tesseract OCR (UB-Mannheim), nho chon goi ngon ngu Vietnamese.
        )
    )
)

echo.
echo [1/2] Dang tao moi truong Python Offline (OpenCV + OCR + Office)...
if not exist "engine\.venv\Scripts\python.exe" (
    python -m venv engine\.venv
)
"engine\.venv\Scripts\python.exe" -m pip install --upgrade pip
"engine\.venv\Scripts\pip.exe" install -r engine\requirements.txt
if errorlevel 1 (
    echo [LOI] Cai dat thu vien Python that bai.
    pause
    exit /b 1
)

echo.
echo [2/2] Dang cai dat Electron & React (npm install)...
call npm install --no-audit --no-fund
if errorlevel 1 (
    echo [LOI] npm install that bai.
    pause
    exit /b 1
)

echo.
echo ========================================================
echo   HOAN TAT! Nhan dup vao CHAY_UNG_DUNG.bat de mo app.
echo ========================================================
pause
