@echo off
rem Waits until Ocean Flow is running, then opens it in its own window, like an app
rem (Edge or Chrome "app" window: no tabs or address bar). Falls back to the normal browser.
set "URL=http://localhost:4321/studio"
for /l %%i in (1,1,120) do (
  curl -s -o nul "%URL%" >nul 2>nul && goto ready
  timeout /t 1 /nobreak >nul
)
:ready
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" >nul 2>nul && (start "" msedge --app=%URL% & exit /b 0)
reg query "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" >nul 2>nul && (start "" msedge --app=%URL% & exit /b 0)
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>nul && (start "" chrome --app=%URL% & exit /b 0)
reg query "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" >nul 2>nul && (start "" chrome --app=%URL% & exit /b 0)
start "" "%URL%"
