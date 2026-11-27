@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22 from https://nodejs.org and run this file again.
  exit /b 1
)
node "%~dp0index.mjs"
