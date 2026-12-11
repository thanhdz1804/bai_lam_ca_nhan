@echo off
title DocClone Studio - Dang khoi dong...
cd /d "%~dp0"

if not exist "engine\.venv\Scripts\python.exe" (
    echo Chua cai dat moi truong. Dang chay CAI_DAT_LAN_DAU.bat...
    call CAI_DAT_LAN_DAU.bat
)

if not exist "node_modules\electron" (
    echo Chua cai Electron. Dang chay CAI_DAT_LAN_DAU.bat...
    call CAI_DAT_LAN_DAU.bat
)

echo Dang khoi dong DocClone Studio (Offline OpenCV + OCR + Electron)...
call npm run dev
if errorlevel 1 (
    echo.
    echo [LOI] Ung dung dung dot ngot. Xem chi tiet loi phia tren.
    pause
)
