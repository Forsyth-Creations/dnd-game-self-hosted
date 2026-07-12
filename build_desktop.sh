#!/usr/bin/env bash
#
# Build standalone desktop bundles of the D&D host server so you can run the
# app on a regular PC — no toolchain, no Docker on the target machine.
#
#   ./build_desktop.sh                # build BOTH windows + linux -> build_out/
#   ./build_desktop.sh --windows      # just the Windows bundle
#   ./build_desktop.sh --linux        # just the Linux bundle
#   ./build_desktop.sh --zip          # also zip each bundle for easy transfer
#   ./build_desktop.sh --out dist_pc  # write bundles under a different dir
#
# Each bundle is a self-contained folder holding the server binary, the built
# web app (dist/), and a launcher:
#
#   build_out/dnd-windows/  dnd-table.exe  dist/  run.bat
#   build_out/dnd-linux/    dnd-table      dist/  run.sh
#
# Copy the folder to the target machine and run the launcher; it serves the app
# on http://localhost:8080 and persists game state + maps in a "sdcard" folder
# created next to the launcher.
#
# Prerequisites:
#   * yarn                 (frontend build)
#   * cargo                (Linux build — native x86_64 host)
#   * cross + Docker       (Windows build — cross-compiles x86_64-pc-windows-gnu)
# The Windows build uses Cross.toml at the repo root, which pins the newer cross
# image whose mingw-w64 provides GetHostNameW (the default image's is too old).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# --- defaults --------------------------------------------------------------
OUT="build_out"
DO_WINDOWS=0
DO_LINUX=0
DO_ZIP=0
WIN_TARGET="x86_64-pc-windows-gnu"

die()  { printf '\033[1;31merror:\033[0m %s\n' "$1" >&2; exit 1; }
info() { printf '\033[1;36m==>\033[0m %s\n' "$1"; }

# --- args ------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --windows)  DO_WINDOWS=1; shift ;;
    --linux)    DO_LINUX=1; shift ;;
    --zip)      DO_ZIP=1; shift ;;
    --out)      OUT="${2:?--out needs a path}"; shift 2 ;;
    --out=*)    OUT="${1#*=}"; shift ;;
    -h|--help)  sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1  (try --help)" ;;
  esac
done

# No target flag given -> build both.
if [[ $DO_WINDOWS -eq 0 && $DO_LINUX -eq 0 ]]; then
  DO_WINDOWS=1
  DO_LINUX=1
fi

# --- frontend (shared by both bundles) -------------------------------------
command -v yarn >/dev/null || die "yarn not found on PATH"
info "building frontend (yarn build)"
yarn build

[[ -f frontend/dist/index.html ]] || die "frontend build produced no dist/index.html"

mkdir -p "$OUT"

# --- Linux bundle ----------------------------------------------------------
if [[ $DO_LINUX -eq 1 ]]; then
  command -v cargo >/dev/null || die "cargo not found on PATH (needed for the Linux build)"
  info "building Linux binary (cargo build -p host --release)"
  cargo build -p host --release
  [[ -f target/release/host ]] || die "expected target/release/host but it wasn't produced"

  dest="$OUT/dnd-linux"
  rm -rf "$dest"; mkdir -p "$dest"
  cp target/release/host "$dest/dnd-table"
  cp -r frontend/dist "$dest/dist"
  cat > "$dest/run.sh" <<'RUNSH'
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
RUNSH
  chmod +x "$dest/run.sh" "$dest/dnd-table"
  info "Linux bundle -> $dest/"
fi

# --- Windows bundle --------------------------------------------------------
if [[ $DO_WINDOWS -eq 1 ]]; then
  command -v cross >/dev/null || die "cross not found on PATH (cargo install cross) — needed for the Windows build"
  command -v docker >/dev/null || die "docker not found on PATH (cross uses it to cross-compile)"
  info "cross-building Windows binary ($WIN_TARGET)"
  cross build -p host --release --target "$WIN_TARGET"

  local_exe="target/$WIN_TARGET/release/host.exe"
  [[ -f "$local_exe" ]] || die "expected $local_exe but it wasn't produced"

  dest="$OUT/dnd-windows"
  rm -rf "$dest"; mkdir -p "$dest"
  cp "$local_exe" "$dest/dnd-table.exe"
  cp -r frontend/dist "$dest/dist"
  cat > "$dest/run.bat" <<'RUNBAT'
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
RUNBAT
  info "Windows bundle -> $dest/"
fi

# --- optional: zip each bundle ---------------------------------------------
if [[ $DO_ZIP -eq 1 ]]; then
  command -v zip >/dev/null || die "zip not found on PATH (needed for --zip)"
  ( cd "$OUT"
    [[ $DO_LINUX   -eq 1 ]] && { info "zipping dnd-linux";   zip -qr dnd-linux.zip   dnd-linux; }
    [[ $DO_WINDOWS -eq 1 ]] && { info "zipping dnd-windows"; zip -qr dnd-windows.zip dnd-windows; }
  )
fi

info "done. Bundles in $OUT/"
[[ $DO_WINDOWS -eq 1 ]] && echo "  Windows: copy $OUT/dnd-windows to the PC and double-click run.bat"
[[ $DO_LINUX   -eq 1 ]] && echo "  Linux:   run  $OUT/dnd-linux/run.sh"
exit 0
