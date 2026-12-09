@echo off
setlocal
cd /d G:\work\packhub
set WORKBENCH_PORT=4520
start "PackHub Workbench" cmd /c "cd /d G:\work\packhub && set WORKBENCH_PORT=4520 && node scripts/workbench.mjs tmp/studio"
timeout /t 5 /nobreak >nul
start "" http://127.0.0.1:4520
endlocal
