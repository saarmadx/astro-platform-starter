@echo off
title Ocean Flow - desktop icon
cd /d "%~dp0"
rem Puts an Ocean Flow icon on the desktop. Double-click it to start Ocean Flow
rem (the black window starts minimised and the app opens in its own window).
powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=New-Object -ComObject WScript.Shell; $cmd=Join-Path $env:SystemRoot 'System32\cmd.exe'; $bat=Join-Path $PWD 'start-windows.bat'; $start=Join-Path ([Environment]::GetFolderPath('Programs')) 'Ocean Flow.lnk'; foreach($f in @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Ocean Flow.lnk'), $start)){ $s=$w.CreateShortcut($f); $s.TargetPath=$cmd; $q=[char]34; $s.Arguments='/c '+$q+$bat+$q; $s.WorkingDirectory=$PWD.Path; $s.IconLocation=(Join-Path $PWD 'public\app\ocean-flow.ico'); $s.WindowStyle=7; $s.Description='Ocean Flow'; $s.Save(); Remove-Item -LiteralPath (Join-Path (Split-Path $f) 'ClipHeist.lnk') -ErrorAction SilentlyContinue }; if(Test-Path -LiteralPath $start){exit 0}else{exit 1}"
if errorlevel 1 (
  echo.
  echo  Could not make the icon. You can still start Ocean Flow with start-windows.bat.
  pause
  exit /b 1
)
echo.
echo  Done! There is now an Ocean Flow icon on your desktop and in the Start menu.
echo  Double-click it to start. To pin it: right-click the desktop icon, then
echo  "Show more options" (Windows 11), then "Pin to taskbar".
echo  (If you move this folder, run this file again.)
echo.
pause
