@echo off
cd /d "%~dp0"
echo ==== vbs engine check ==== > "%~dp0diag.log"
cscript //nologo //E:vbscript "%~dp0_vbtest.vbs" >> "%~dp0diag.log" 2>&1
echo cscript exit %errorlevel% >> "%~dp0diag.log"
echo ==== app start ==== >> "%~dp0diag.log"
set PYTHONUNBUFFERED=1
"%~dp0.venv\Scripts\python.exe" -X faulthandler -m paint_studio >> "%~dp0diag.log" 2>&1
echo app exit %errorlevel% >> "%~dp0diag.log"
