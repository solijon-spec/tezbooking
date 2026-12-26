@echo off
setlocal
title TezBooking: SIP raqamni ulash
set WSL_UTF8=1
cd /d "%~dp0"
wsl -d Ubuntu-24.04 -u root -- bash ./raqam.sh %1
echo.
pause
