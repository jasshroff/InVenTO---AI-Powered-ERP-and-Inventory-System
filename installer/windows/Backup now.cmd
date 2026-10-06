@echo off
rem Back up the InVenTO database now (it is also backed up automatically every day).
setlocal
title InVenTO backup
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\backup.ps1"
echo.
pause
