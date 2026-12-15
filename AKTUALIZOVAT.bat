@echo off
chcp 65001 >nul
title Autoleas Fakturacia - aktualizacia
cd /d "%~dp0"
rem Stiahne najnovsiu verziu z GitHubu, ponecha .env a Node.js a spusti aplikaciu.
rem Cely postup je na jednom riadku, lebo tento subor sa pocas aktualizacie prepise.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\aktualizovat.ps1" -Ciel "%~dp0." & if errorlevel 1 (echo. & echo  Aktualizacia sa nepodarila. Pozrite spravu vyssie, alebo stiahnite aplikaciu ako ZIP podla README. & echo. & pause) & exit /b
