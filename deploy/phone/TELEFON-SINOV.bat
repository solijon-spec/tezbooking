@echo off
setlocal
title TezBooking telefon sinovi
set WSL_UTF8=1
set D=Ubuntu-24.04
cd /d "%~dp0"

netstat -ano | findstr /c:":3100 " | findstr LISTENING >nul
if %errorlevel%==0 (
  echo.
  echo  3100-port band: TezBooking boshqa oynada ishlab turibdi.
  echo  O'sha oynada Ctrl+C bosing va shu faylni qayta oching.
  echo.
  pause
  exit /b 1
)
wsl -d %D% -u root -- true
if not %errorlevel%==0 (
  echo.
  echo  Ubuntu topilmadi. Avval tezbooking-ovoz papkasidagi ISHGA-TUSHIR.bat ni oching.
  echo.
  pause
  exit /b 1
)
:ishga
wsl -d %D% -u root -- bash ./sinov.sh
if %errorlevel%==10 (
  wsl --terminate %D% >nul 2>&1
  goto ishga
)
echo.
pause
