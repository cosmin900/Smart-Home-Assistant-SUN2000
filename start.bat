@echo off
cd /d %~dp0
echo Pornesc Home Hub pe http://localhost:8787 ...
start /min "Home Hub" cmd /c "node dist\index.js > hub.log 2>&1"
timeout /t 3 >nul
start http://localhost:8787
