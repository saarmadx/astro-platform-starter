@echo off
title Ocean Flow
cd /d "%~dp0"

rem after a Windows reset Node.js is gone: say so clearly instead of a confusing install error
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed on this PC ^(a Windows reset removes it^).
  echo  Ocean Flow needs it. It is free and installs in a minute:
  echo.
  echo    1. The Node.js download page opens now. Click the big "Windows Installer" button.
  echo    2. Open the downloaded file and click Next until it is finished.
  echo    3. Restart your PC, then double-click start-windows.bat again.
  echo.
  start "" https://nodejs.org/en/download
  pause
  exit /b 1
)

rem the app needs a recent Node.js: explain it instead of failing with a confusing error
node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]*1e6+v[1]*1e3+v[2]<22023004?1:0)"
if errorlevel 1 (
  echo.
  echo  Your Node.js is too old for this version of Ocean Flow. Updating is free and takes a minute:
  echo.
  echo    1. The Node.js download page opens now. Click the big "Windows Installer" button.
  echo    2. Open the downloaded file and click Next until it is finished.
  echo    3. Double-click start-windows.bat again. Your projects are not touched.
  echo.
  start "" https://nodejs.org/en/download
  pause
  exit /b 1
)

rem already running (this file was opened twice): just show the app
curl -s --max-time 3 http://localhost:4321/studio 2>nul | findstr /c:"Ocean Flow" /c:"ClipHeist" >nul 2>nul
if not errorlevel 1 if not exist "node_modules" (
  echo.
  echo  An older Ocean Flow from another folder is still running, so this new one can't start yet.
  echo.
  echo    1. Close the Ocean Flow app and its black window ^(look in the taskbar, it may be minimised^).
  echo    2. Double-click start-windows.bat in this folder again. Your projects are not touched.
  echo.
  pause
  exit /b 1
)
curl -s --max-time 3 http://localhost:4321/studio 2>nul | findstr /c:"Ocean Flow" /c:"ClipHeist" >nul 2>nul
if not errorlevel 1 (
  echo  Ocean Flow is already running. Opening it...
  call "%~dp0scripts\open-app.bat"
  exit /b 0
)

if not exist "node_modules" (
  echo  Installing, this takes a few minutes the first time...
) else (
  echo  Checking for updates to what Ocean Flow needs...
)
rem runs every time so a new version's extra parts get installed (takes seconds when nothing changed)
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo  Installing failed. Check your internet connection and run this file again.
  echo  If it keeps failing: delete the "node_modules" folder next to this file and try again.
  pause
  exit /b 1
)
echo.
echo  Starting Ocean Flow. It opens in its own window as soon as it is ready.
echo  Keep this window open (you can minimise it) while you use the app. Close it to stop.
echo.
start "" /min cmd /c call "%~dp0scripts\open-app.bat"
node "%~dp0scripts\run.mjs"
pause
