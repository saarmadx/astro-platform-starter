@echo off
title ClipHeist - desktop icon
cd /d "%~dp0"
rem Puts a ClipHeist icon on the desktop. Double-click it to start ClipHeist
rem (the black window starts minimised and the app opens in its own window).
powershell -NoProfile -ExecutionPolicy Bypass -Command "$d=[Environment]::GetFolderPath('Desktop'); $s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'ClipHeist.lnk')); $s.TargetPath=(Join-Path $PWD 'start-windows.bat'); $s.WorkingDirectory=$PWD.Path; $s.IconLocation=(Join-Path $PWD 'public\app\clipheist.ico'); $s.WindowStyle=7; $s.Description='ClipHeist'; $s.Save()"
if errorlevel 1 (
  echo.
  echo  Could not make the icon. You can still start ClipHeist with start-windows.bat.
  pause
  exit /b 1
)
echo.
echo  Done! There is now a ClipHeist icon on your desktop. Double-click it to start.
echo  (If you move this folder, run this file again.)
echo.
pause
