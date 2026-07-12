#!/usr/bin/env bash
#
# One-shot deploy: build the firmware (frontend embedded), flash it to a
# connected ESP32, and open a serial monitor so you can see the boot log — in
# particular the banner naming the WiFi network to join.
#
#   scripts/deploy.sh                 # smoke image (no SD), auto-detect port
#   scripts/deploy.sh --sd            # microSD image (pins in backend/firmware/sd.toml)
#   scripts/deploy.sh --port /dev/ttyUSB0
#   scripts/deploy.sh --no-monitor    # flash only, don't attach the monitor
#
# This is a thin wrapper around scripts/release.sh --flash that auto-detects the
# serial port and defaults to the no-SD smoke image. Use release.sh directly for
# build-only / image-saving options.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# --- args ------------------------------------------------------------------
PASS_ARGS=()   # forwarded to release.sh (e.g. --sd)
PORT=""
MONITOR=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sd)          PASS_ARGS+=(--sd); shift ;;
    --port)        PORT="${2:?--port needs a device path}"; shift 2 ;;
    --port=*)      PORT="${1#*=}"; shift ;;
    --no-monitor)  MONITOR=0; shift ;;
    -h|--help)     sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

die() { printf '\033[1;31merror:\033[0m %s\n' "$1" >&2; exit 1; }

# --- auto-detect the serial port if not given ------------------------------
# A CP210x/CH340/FTDI USB-UART bridge shows up as /dev/ttyUSB* (or /dev/ttyACM*
# for native-USB boards). Pick the first one unless the caller named a port.
if [[ -z "$PORT" ]]; then
  mapfile -t CANDIDATES < <(ls /dev/ttyUSB* /dev/ttyACM* 2>/dev/null || true)
  case "${#CANDIDATES[@]}" in
    0) die "no serial device found (looked for /dev/ttyUSB* and /dev/ttyACM*).
       Plug in the ESP32, or pass --port /dev/ttyXXX." ;;
    1) PORT="${CANDIDATES[0]}" ;;
    *) die "multiple serial devices found: ${CANDIDATES[*]}
       Pick one with --port <device>." ;;
  esac
  echo "==> auto-detected serial port: $PORT"
fi

[[ -e "$PORT" ]] || die "serial port $PORT does not exist"
# A non-writable port is almost always a missing 'dialout' group membership.
if [[ ! -w "$PORT" ]]; then
  die "no write access to $PORT — add yourself to the 'dialout' group:
       sudo usermod -aG dialout \"\$USER\"   # then log out and back in"
fi

# --- hand off to release.sh ------------------------------------------------
RELEASE_ARGS=(--flash --port "$PORT" "${PASS_ARGS[@]}")
[[ "$MONITOR" -eq 0 ]] && RELEASE_ARGS+=(--no-monitor)

exec "$SCRIPT_DIR/release.sh" "${RELEASE_ARGS[@]}"
