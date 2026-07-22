@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Node.js 20 or newer is required.
  pause
  exit /b 1
)
where pnpm >nul 2>nul || (
  echo pnpm is required.
  pause
  exit /b 1
)
pnpm dist
