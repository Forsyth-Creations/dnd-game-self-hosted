#!/usr/bin/env bash
# Launch The Adventurer's Table on this Linux machine.
# Serves the web app on http://localhost:8080  (open it in your browser).
# Game state + uploaded maps persist in the "sdcard" folder next to this file.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export DND_DIST="$here/dist"
export DND_SD="$here/sdcard"
export PORT="${PORT:-8080}"

echo "Starting The Adventurer's Table on http://localhost:$PORT"
echo "(players on your LAN can also reach it at http://YOUR-LAN-IP:$PORT)"
echo "Press Ctrl-C to stop."
exec "$here/dnd-table"
