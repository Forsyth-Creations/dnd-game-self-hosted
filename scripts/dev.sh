#!/usr/bin/env bash
#
# Local development on Linux: run the Rust host backend and the Vite dev server
# together. The frontend gets hot-module reload on http://localhost:5173 and its
# /api calls are proxied to the backend (see frontend/vite.config.ts), so you
# edit TS/CSS and see changes instantly while hitting the real API.
#
#   scripts/dev.sh                 # backend :8080 + frontend :5173 (open :5173)
#   API_PORT=9000 scripts/dev.sh   # run the backend on a different port
#
# The backend's local "SD card" is ./sdcard (override with DND_SD). Ctrl-C stops
# both processes.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT"

API_PORT="${API_PORT:-8080}"
YARN="${YARN:-yarn}"
export DND_API="http://localhost:${API_PORT}"

command -v cargo >/dev/null || { echo "cargo not found" >&2; exit 1; }
command -v "$YARN" >/dev/null || { echo "yarn not found" >&2; exit 1; }

# Start the backend in the background; make sure it dies with this script.
echo "==> Starting host backend on :$API_PORT (SD: ${DND_SD:-./sdcard})"
PORT="$API_PORT" cargo run -p host &
BACKEND_PID=$!
cleanup() {
  echo
  echo "==> Stopping backend ($BACKEND_PID)"
  kill "$BACKEND_PID" 2>/dev/null || true
  wait "$BACKEND_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Give cargo a moment (first run compiles); the frontend proxy tolerates the
# backend not being up yet and will connect once it is.
echo "==> Starting Vite dev server on :5173  →  open http://localhost:5173"
"$YARN" workspace frontend dev --host

# When Vite exits (Ctrl-C), the trap stops the backend.
