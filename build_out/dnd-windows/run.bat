@echo off
REM Launch The Adventurer's Table on this Windows machine.
REM Serves the web app on http://localhost:8080  (open it in your browser).
REM Game state + uploaded maps persist in the "sdcard" folder next to this file.

cd /d "%~dp0"
set "DND_DIST=%~dp0dist"
set "DND_SD=%~dp0sdcard"
if not defined PORT set "PORT=8080"

echo Starting The Adventurer's Table on http://localhost:%PORT%
echo (players on your LAN can also reach it at http://YOUR-LAN-IP:%PORT%)
echo Close this window to stop the server.
echo.
start "" "http://localhost:%PORT%"
"%~dp0dnd-table.exe"
pause
