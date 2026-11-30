@echo off
rem Double-click this file to start StoryForge.
title StoryForge
cd /d "%~dp0"

echo Checking for updates...
git pull --ff-only
if not exist node_modules (
    echo First run: installing, this takes a few minutes...
    call npm.cmd install
) else (
    call npm.cmd install --no-audit --no-fund --loglevel=error
)
if not exist .env.local copy .env.example .env.local >nul

echo.
echo StoryForge is starting. Your browser will open in a few seconds.
echo Keep this window open while you use StoryForge. Close it to stop StoryForge.
echo.
start "" cmd /c "timeout /t 8 >nul & start http://localhost:3000"
call npm.cmd run dev
pause
