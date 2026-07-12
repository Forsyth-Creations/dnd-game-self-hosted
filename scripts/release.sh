#!/usr/bin/env bash
#
# Build a release firmware image (with the frontend embedded) and optionally
# flash it to a connected ESP32.
#
#   scripts/release.sh              # build frontend + firmware (no device needed)
#   scripts/release.sh --flash      # ...then flash + open a serial monitor
#   scripts/release.sh --flash --port /dev/ttyUSB0
#   scripts/release.sh --sd         # build the microSD image (default is no-SD)
#
# By default this builds the flash-only SMOKE-TEST image: no microSD needed, WiFi
# credentials persist in flash, game state lives in RAM. Pass --sd for the real
# microSD-backed product image (pins are configured in backend/firmware/sd.toml).
#
# The frontend is baked into the firmware binary at compile time
# (backend/firmware/src/assets.rs), so it MUST be built first — this script does
# that for you, in the right order.
set -euo pipefail

# --- locate repo root (works from anywhere) --------------------------------
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
FIRMWARE_DIR="$ROOT/backend/firmware"
TARGET="xtensa-esp32-none-elf"
ELF="$FIRMWARE_DIR/target/$TARGET/release/firmware"

# --- args ------------------------------------------------------------------
FLASH=0
MONITOR=1
PORT=""
FEATURE_ARGS=()
BUILD_KIND="flash-only smoke image (no SD)"
YARN="${YARN:-yarn}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --flash)       FLASH=1; shift ;;
    --sd)          FEATURE_ARGS=(--features sd); BUILD_KIND="microSD image"; shift ;;
    --no-monitor)  MONITOR=0; shift ;;
    --port)        PORT="${2:?--port needs a device path}"; shift 2 ;;
    --port=*)      PORT="${1#*=}"; shift ;;
    -h|--help)
      sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

section() { printf '\n\033[1;33m==> %s\033[0m\n' "$1"; }
die() { printf '\033[1;31merror:\033[0m %s\n' "$1" >&2; exit 1; }

# --- preflight -------------------------------------------------------------
command -v cargo >/dev/null || die "cargo not found (install Rust)"
command -v "$YARN" >/dev/null || die "yarn not found (corepack enable, or set YARN=...)"

# The firmware needs the Xtensa 'esp' toolchain from espup. rust-toolchain.toml
# in backend/firmware pins channel=esp; if it isn't installed cargo will fail
# with a confusing message, so check up front.
if ! rustup toolchain list 2>/dev/null | grep -q '^esp'; then
  die "the 'esp' Rust toolchain is not installed.
       Install it once with:
         cargo install espup espflash
         espup install
         source \$HOME/export-esp.sh   # (add to your shell profile)"
fi

# espup exports the Xtensa GCC toolchain (xtensa-esp32-elf-gcc, used as the
# firmware linker) and LIBCLANG_PATH via this script. Source it so the build
# works even from a shell that hasn't loaded it into its profile.
ESP_ENV="${ESP_ENV:-$HOME/export-esp.sh}"
if [[ -f "$ESP_ENV" ]]; then
  # shellcheck disable=SC1090
  source "$ESP_ENV"
fi
command -v xtensa-esp32-elf-gcc >/dev/null || die \
  "xtensa-esp32-elf-gcc (the firmware linker) is not on PATH.
       Run 'source \$HOME/export-esp.sh' (from 'espup install'), or set ESP_ENV to its path."

# --- 1. build the frontend (embedded into the firmware) --------------------
section "Building frontend (embedded into firmware)"
( cd "$ROOT" && "$YARN" workspace frontend build )
[[ -f "$ROOT/frontend/dist/index.html" ]] || die "frontend build produced no dist/"

# --- 2. build the firmware -------------------------------------------------
section "Building firmware ($TARGET, release) — $BUILD_KIND"
( cd "$FIRMWARE_DIR" && cargo build --release "${FEATURE_ARGS[@]}" )
[[ -f "$ELF" ]] || die "expected firmware ELF not found at $ELF"

# espflash 4.x expects an ESP-IDF app descriptor that esp-hal 0.23 doesn't emit;
# --ignore-app-descriptor skips that check for this bare-metal image.
IGNORE_DESC="--ignore-app-descriptor"

# --- 3. produce a standalone flashable image (bootloader + parts + app) -----
IMAGE="$FIRMWARE_DIR/target/$TARGET/release/firmware.bin"
if command -v espflash >/dev/null; then
  section "Building flash image"
  espflash save-image --chip esp32 --merge $IGNORE_DESC "$ELF" "$IMAGE"
  printf 'flash image: %s\n' "$IMAGE"
fi

# --- 4. optionally flash ---------------------------------------------------
if [[ "$FLASH" -eq 1 ]]; then
  command -v espflash >/dev/null || die "espflash not found (cargo install espflash)"
  PORT_ARGS=()
  [[ -n "$PORT" ]] && PORT_ARGS=(--port "$PORT")
  MONITOR_ARG=()
  if [[ "$MONITOR" -eq 1 ]]; then
    section "Flashing + monitoring"
    # esp-println logs over UART0 at 115200 (verified on this board with a baud
    # sweep). espflash's monitor defaults to 115200 too, but pin it explicitly so
    # the log is readable regardless of any MONITOR_BAUD env override.
    MONITOR_ARG=(--monitor --monitor-baud 115200)
  else
    section "Flashing"
  fi
  # espflash accepts the ELF directly and handles converting to a flash image.
  espflash flash "${MONITOR_ARG[@]}" $IGNORE_DESC "${PORT_ARGS[@]}" "$ELF"
else
  section "Done — build only"
  cat <<EOF
Firmware built ($BUILD_KIND). To flash a connected ESP32:
  scripts/release.sh --flash [--sd] [--port /dev/ttyUSB0]
Or flash the merged image directly:
  espflash write-bin 0x0 "$IMAGE"

On first boot with no saved WiFi credentials the device hosts the
'DnD-Table-Setup' AP at http://192.168.4.1/#setup. Enter your network there:
  * smoke image (default): credentials are saved to internal flash
  * --sd image: credentials + game state + maps are saved to the microSD card
    (SD GPIO pins are set in backend/firmware/sd.toml)
EOF
fi
