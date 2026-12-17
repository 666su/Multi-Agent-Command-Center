@echo off
setlocal
cd /d "%~dp0.."
if "%MCC_PORT%"=="" set MCC_PORT=47321
node src\server.js
