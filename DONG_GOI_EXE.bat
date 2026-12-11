@echo off
title DocClone Studio - Dong goi bo cai dat .EXE
cd /d "%~dp0"

echo Dang chay script dong goi Windows .exe (NSIS Installer + Portable)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build-windows.ps1"
if errorlevel 1 (
    echo.
    echo [LOI] Dong goi that bai. Kiem tra lai thong bao phia tren.
    pause
    exit /b 1
)

echo.
echo Thanh cong! Mo thu muc release\ de lay file .exe cai dat.
explorer "%~dp0release"
pause
