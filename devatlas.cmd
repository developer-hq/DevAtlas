@echo off
chcp 65001 >nul
node "%~dp0bin\devatlas.js" %*
if errorlevel 1 pause
