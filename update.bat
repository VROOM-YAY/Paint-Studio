@echo off
setlocal
title Paint Studio - Build installer
cd /d "%~dp0"

echo.
echo  ======================================================
echo   Paint Studio  -  Build the installer
echo  ======================================================
echo.
echo  Packing the current Paint Studio files into:
echo    dist\Paint Studio Setup.exe
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0installer\build.ps1"
if errorlevel 1 goto :failed

echo.
echo  Done! Share or run:  dist\Paint Studio Setup.exe
echo  Running it on a PC that already has Paint Studio updates it.
echo.
pause
exit /b 0

:failed
echo.
echo  Building the installer FAILED - see the messages above.
echo.
pause
exit /b 1
