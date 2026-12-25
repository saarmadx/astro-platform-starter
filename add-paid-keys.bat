@echo off
title Ocean Flow - optional paid keys
cd /d "%~dp0"
echo.
echo  OPTIONAL. Ocean Flow works for free without any keys.
echo  Keys only unlock the paid options (OpenAI captions, Claude API clip picking).
echo  To paste in this window: RIGHT-CLICK, then press Enter. Press Enter alone to skip one
echo  (a key you saved before stays). Type a minus sign - to remove a saved key.
echo.
set "OKEY="
set "AKEY="
set "CODE="
rem keys saved before are kept when you press Enter
if exist ".env" for /f "usebackq tokens=1,* delims==" %%a in (".env") do (
  if "%%a"=="OPENAI_API_KEY" set "OKEY=%%b"
  if "%%a"=="ANTHROPIC_API_KEY" set "AKEY=%%b"
  if "%%a"=="APP_ACCESS_CODE" set "CODE=%%b"
)
set /p OKEY=  OpenAI key (starts with sk-): 
set /p AKEY=  Anthropic key (starts with sk-ant-): 
if "%OKEY%"=="-" set "OKEY="
if "%AKEY%"=="-" set "AKEY="
> ".env" echo OPENAI_API_KEY=%OKEY%
>> ".env" echo ANTHROPIC_API_KEY=%AKEY%
>> ".env" echo APP_ACCESS_CODE=%CODE%
echo.
echo  Saved. Close Ocean Flow and start it again for the keys to take effect.
pause
