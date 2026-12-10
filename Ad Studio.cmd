@echo off
rem Double-click to open the Ad Studio on Windows. Close this window to stop it.
cd /d "%~dp0"
call npm run build
node dist\adstudio.js
pause
