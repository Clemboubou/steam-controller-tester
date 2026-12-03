@echo off
title Steam Controller Tester
cd /d "%~dp0"
if not exist node_modules call npm install --omit=dev
node server.mjs --open
pause
