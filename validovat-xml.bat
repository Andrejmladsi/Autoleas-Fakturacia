@echo off
rem Autoleas Fakturacia - XSD validacia XML pre POHODU.
rem Pouzitie: pretiahnite XML subor na tento .bat, alebo ho spustite a subor vyberte.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\validate-xsd.ps1" -Path "%~1"
echo.
pause
