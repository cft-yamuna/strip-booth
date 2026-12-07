@echo off
setlocal

set "PROJECT_DIR=%~dp0"
cd /d "%PROJECT_DIR%"

where npm >nul 2>nul
if errorlevel 1 (
  echo Node/npm is not installed or not available in PATH.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing photo booth npm dependencies...
  call npm install
  if errorlevel 1 (
    echo Failed to install photo booth npm dependencies.
    pause
    exit /b 1
  )
)

echo Starting photo booth app...
call npm run dev -- --port 5173

endlocal
