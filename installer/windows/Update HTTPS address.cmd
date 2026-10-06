@echo off
rem Run after this PC's IP address changed, so phones can keep using https://<ip>:5443
setlocal
title InVenTO HTTPS
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-https.ps1" %*
echo.
pause
