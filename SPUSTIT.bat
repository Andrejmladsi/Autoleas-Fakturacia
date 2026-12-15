@echo off
chcp 65001 >nul
title Autoleas Fakturacia
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Chyba: Node.js nie je nainstalovany.
  echo  Stiahnite verziu LTS zo stranky https://nodejs.org a po instalacii spustite tento subor znova.
  echo.
  start "" https://nodejs.org
  pause
  exit /b 1
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo.
  echo  Vytvoril som subor .env. Otvori sa v Poznamkovom bloku.
  echo  Vlozte don SUPABASE_URL a SUPABASE_SECRET_KEY, ulozte ho a zatvorte.
  echo.
  notepad ".env"
)

node src\server.js --otvorit
pause
