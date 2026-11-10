@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 24 LTS, then run this launcher again.
  pause
  exit /b 1
)

node "%~dp0scripts\launch.mjs" %*
if errorlevel 1 pause
