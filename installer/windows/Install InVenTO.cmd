@echo off
rem Double-click to install or update InVenTO on this PC (no need to "Run as administrator":
rem Windows asks for permission only for the steps that need it).
setlocal
cd /d "%~dp0"
title InVenTO installer
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1" %*
set RC=%ERRORLEVEL%
echo.
if not "%RC%"=="0" echo The installer stopped. A log is in %TEMP%\invento-install.log
pause
exit /b %RC%
