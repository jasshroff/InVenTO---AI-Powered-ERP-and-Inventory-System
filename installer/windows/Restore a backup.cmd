@echo off
rem Replace the InVenTO database with a backup. Asks which one and asks you to type RESTORE first.
setlocal
title InVenTO restore
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\restore.ps1" %*
echo.
pause
