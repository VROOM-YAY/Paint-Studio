@echo off
setlocal
title Paint Studio
cd /d "%~dp0"
:: Always load the app code from this folder (works even if .venv was made somewhere else)
set "PYTHONPATH=%~dp0src"

echo.
echo  ======================================================
echo   Paint Studio  (Desktop Application)
echo  ======================================================
echo.

:: 1. Locate or bootstrap uv
set "UV_BIN="
if exist "%~dp0tools\uv.exe" (
    set "UV_BIN=%~dp0tools\uv.exe"
    goto :uv_found
)
where uv >nul 2>nul
if %errorlevel% equ 0 (
    set "UV_BIN=uv"
    goto :uv_found
)
if exist "%LOCALAPPDATA%\bin\uv.exe" (
    set "UV_BIN=%LOCALAPPDATA%\bin\uv.exe"
    goto :uv_found
)
if exist "%USERPROFILE%\.cargo\bin\uv.exe" (
    set "UV_BIN=%USERPROFILE%\.cargo\bin\uv.exe"
    goto :uv_found
)

echo [1/3] Package engine (uv) not found. Downloading it...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression"
if exist "%LOCALAPPDATA%\bin\uv.exe" set "UV_BIN=%LOCALAPPDATA%\bin\uv.exe"
if exist "%USERPROFILE%\.cargo\bin\uv.exe" set "UV_BIN=%USERPROFILE%\.cargo\bin\uv.exe"
if not defined UV_BIN (
    echo.
    echo  ERROR: Could not download uv. Please check your internet connection.
    echo.
    pause
    exit /b 1
)

:uv_found
echo [1/3] Package engine ready.

:: 2. Make sure .venv belongs to this folder (it breaks when the folder is copied or moved)
if not exist "%~dp0.venv\Scripts\python.exe" goto :do_sync
"%~dp0.venv\Scripts\python.exe" -c "import sys; p = r'%~dp0.venv'; sys.exit(0 if sys.prefix.rstrip(r'\/').lower() == p.rstrip(r'\/').lower() else 1)" >nul 2>nul
if %errorlevel% neq 0 goto :moved
:: Point the editable install at this folder's src (it breaks when the folder is copied or moved)
set "PTH=%~dp0.venv\Lib\site-packages\paint_studio.pth"
if exist "%PTH%" del /f /q "%PTH%" >nul 2>nul
if exist "%~dp0.venv\Lib\site-packages\" >"%PTH%" echo %~dp0src
"%~dp0.venv\Scripts\python.exe" -c "import webview, paint_studio" >nul 2>nul
if %errorlevel% equ 0 goto :venv_ok
echo [!] Some of the app's packages are missing - repairing the Python environment...
goto :do_sync

:moved
echo [!] This folder was moved or copied - rebuilding the Python environment...

:do_sync
echo [2/3] Setting up Python 3.11 and the app's packages (first start only, needs internet)...
"%UV_BIN%" sync
if %errorlevel% neq 0 (
    echo.
    echo  ERROR: Failed to set up the environment.
    echo.
    pause
    exit /b 1
)
echo       Environment ready.
goto :launch_app

:venv_ok
echo [2/3] Environment verified.

:launch_app
:: Started from the start-up window (launcher\Splash.cs): it starts the app itself
if defined PAINT_STUDIO_SETUP_ONLY (
    echo [3/3] Ready to start.
    endlocal
    exit /b 0
)
echo [3/3] Starting Paint Studio...
echo.
if exist "%~dp0.venv\Scripts\pythonw.exe" (
    start "" "%~dp0.venv\Scripts\pythonw.exe" -m paint_studio %*
    endlocal
    exit /b 0
)
"%UV_BIN%" run python -m paint_studio %*
set "APP_EXIT_CODE=%errorlevel%"
if %APP_EXIT_CODE% neq 0 (
    echo.
    echo  Paint Studio exited with error code %APP_EXIT_CODE%.
    echo.
    pause
)
endlocal
