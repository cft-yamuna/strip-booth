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

if not exist "certs\strip-booth.pfx" (
  echo Creating the offline HTTPS certificate...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_DIR%scripts\create-https-cert.ps1"
  if errorlevel 1 (
    echo Could not create the HTTPS certificate.
    pause
    exit /b 1
  )
)

echo.
echo Starting the booth over HTTPS for the iPad...
echo Open the https:// address shown above on the iPad.
echo.

call npm run dev:https -- --port 5173

endlocal
