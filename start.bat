@echo off
cd /d "%~dp0"
node src\cli.mjs %*
if %ERRORLEVEL% NEQ 0 pause
