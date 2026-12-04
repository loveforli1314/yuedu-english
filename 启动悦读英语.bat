@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Yuedu English

if not exist node_modules (
  echo Installing dependencies...
  call npm install
)

if not exist "dist\index.html" (
  echo Building frontend...
  call npm run build
)

node server\index.js --open

echo.
echo Server stopped. Press any key to close.
pause >nul
