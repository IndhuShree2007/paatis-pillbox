@echo off
title Paati's Pillbox Server (Sprintathon H-II)
cd /d "%~dp0"
echo Starting Paati's Pillbox on http://localhost:3000 ...
start "" "http://localhost:3000"
node server/server.js
pause
