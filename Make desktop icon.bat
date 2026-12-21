@echo off
title ClipHeist - desktop icon
cd /d "%~dp0"
rem Puts a ClipHeist icon on the desktop. Double-click it to start ClipHeist
rem (the black window starts minimised and the app opens in its own window).
powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=New-Object -ComObject WScript.Shell; $cmd=Join-Path $env:SystemRoot 'System32\cmd.exe'; $bat=Join-Path $PWD 'start-windows.bat'; $start=Join-Path ([Environment]::GetFolderPath('Programs')) 'ClipHeist.lnk'; foreach($f in @((Join-Path ([Environment]::GetFolderPath('Desktop')) 'ClipHeist.lnk'), $start)){ $s=$w.CreateShortcut($f); $s.TargetPath=$cmd; $q=[char]34; $s.Arguments='/c '+$q+$bat+$q; $s.WorkingDirectory=$PWD.Path; $s.IconLocation=(Join-Path $PWD 'public\app\clipheist.ico'); $s.WindowStyle=7; $s.Description='ClipHeist'; $s.Save() }"
if errorlevel 1 (
  echo.
  echo  Could not make the icon. You can still start ClipHeist with start-windows.bat.
  pause
  exit /b 1
)
echo.
echo  Done! There is now a ClipHeist icon on your desktop and in the Start menu.
echo  Double-click it to start. To pin it: right-click the desktop icon, then
echo  "Show more options" (Windows 11), then "Pin to taskbar".
echo  (If you move this folder, run this file again.)
echo.
pause
