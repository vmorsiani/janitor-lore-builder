@echo off
title Lore Builder
if not exist "%~dp0app\runtime\node.exe" (
  echo Please extract the whole zip first, then run start.bat from the extracted folder.
  pause
  exit /b 1
)
"%~dp0app\runtime\node.exe" "%~dp0app\lib\cli.js" start --config "%~dp0config.yaml" %*
if errorlevel 1 pause
