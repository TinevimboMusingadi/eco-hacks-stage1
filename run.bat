@echo off
REM Double-click to run on Windows (calls run.ps1)
powershell -ExecutionPolicy Bypass -File "%~dp0run.ps1"
pause
