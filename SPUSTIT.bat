@echo off
chcp 65001 >nul
title Autoleas Fakturacia
cd /d "%~dp0"

rem Node.js sa hlada v tomto poradi (netreba administratora):
rem   1. node.exe priamo v tomto priecinku
rem   2. priecinok "node" v tomto priecinku (node\node.exe)
rem   3. rozbaleny ZIP zo stranky nodejs.org, napr. "node-v26.15.0-win-x64\node.exe"
rem   4. Node.js nainstalovany v pocitaci
set "NODE="
if exist "%~dp0node.exe" set "NODE=%~dp0node.exe"
if not defined NODE if exist "%~dp0node\node.exe" set "NODE=%~dp0node\node.exe"
if not defined NODE for /d %%D in ("%~dp0node-v*-win-x64") do if exist "%%~fD\node.exe" set "NODE=%%~fD\node.exe"
rem (ak sa ZIP rozbalil "do priecinka", vznikne priecinok v priecinku)
if not defined NODE for /d %%D in ("%~dp0node-v*-win-x64") do for /d %%E in ("%%~fD\node-v*-win-x64") do if exist "%%~fE\node.exe" set "NODE=%%~fE\node.exe"
if not defined NODE (
  where node >nul 2>nul && set "NODE=node"
)
if not defined NODE goto chyba_node

"%NODE%" -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>20||(a===20&&b>=12)?0:1)"
if errorlevel 1 goto stara_verzia

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo.
  echo  Vytvoril som subor .env. Otvori sa v Poznamkovom bloku.
  echo  Vlozte don SUPABASE_URL a SUPABASE_SECRET_KEY, ulozte ho a zatvorte.
  echo.
  notepad ".env"
)

"%NODE%" src\server.js --otvorit
pause
exit /b 0

:chyba_node
echo.
echo  Chyba: nenasiel som Node.js.
echo.
echo  Bez administratora:
echo   1. Na stranke https://nodejs.org/en/download stiahnite "Windows Binary .zip" - verzia LTS, x64.
echo   2. ZIP rozbalte priamo do tohto priecinka:
echo      %~dp0
echo      Vznikne priecinok napr. node-v26.15.0-win-x64 - nechajte ho tak, ako je.
echo   3. Spustite tento subor znova.
echo.
echo  Podrobnosti su v subore README.md.
echo.
start "" https://nodejs.org/en/download
pause
exit /b 1

:stara_verzia
echo.
echo  Chyba: Node.js je prilis stary. Treba verziu 20.12 alebo novsiu - najlepsie aktualnu LTS.
echo  Stiahnite "Windows Binary .zip" zo stranky https://nodejs.org/en/download a rozbalte ho do tohto priecinka.
echo.
pause
exit /b 1
