#!/usr/bin/env bash
#
# Build a Docker image of the D&D host server for a Raspberry Pi and package it
# so you can drop it onto the Pi and run it.
#
#   ./build_pi.sh                     # build linux/arm64 -> dnd-pi.tar
#   ./build_pi.sh --arch armv7        # 32-bit Pi OS (Pi 2/3 on 32-bit, Zero 2)
#   ./build_pi.sh --load              # also `docker load` it into THIS machine
#   ./build_pi.sh --push registry/dnd:latest   # build + push to a registry
#   ./build_pi.sh --tag dnd:pi --out /tmp/dnd-pi.tar
#
# Default output is an image tarball (dnd-pi.tar). Copy it to the Pi and:
#
#     docker load -i dnd-pi.tar
#     docker run -d --name dnd --restart unless-stopped \
#       -p 8080:8080 -v dnd-data:/data dnd:pi
#
# ...or use the bundled docker-compose.yml (copy it + the tar to the Pi):
#
#     docker load -i dnd-pi.tar && docker compose up -d
#
# 64-bit Raspberry Pi OS (Pi 3/4/5 / Zero 2 W) -> arm64 (the default).
# 32-bit Raspberry Pi OS -> armv7.  Check with `uname -m` on the Pi:
#   aarch64 => arm64,  armv7l/armv6l => armv7.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# --- defaults --------------------------------------------------------------
ARCH="arm64"          # arm64 | armv7
TAG="dnd:pi"
OUT="dnd-pi.tar"
MODE="tar"            # tar | load | push
PUSH_REF=""

die() { printf '\033[1;31merror:\033[0m %s\n' "$1" >&2; exit 1; }
info() { printf '\033[1;36m==>\033[0m %s\n' "$1"; }

# --- args ------------------------------------------------------------------
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch)     ARCH="${2:?--arch needs arm64|armv7}"; shift 2 ;;
    --arch=*)   ARCH="${1#*=}"; shift ;;
    --tag)      TAG="${2:?--tag needs a value}"; shift 2 ;;
    --tag=*)    TAG="${1#*=}"; shift ;;
    --out)      OUT="${2:?--out needs a path}"; shift 2 ;;
    --out=*)    OUT="${1#*=}"; shift ;;
    --load)     MODE="load"; shift ;;
    --push)     MODE="push"; PUSH_REF="${2:?--push needs registry/name:tag}"; shift 2 ;;
    --push=*)   MODE="push"; PUSH_REF="${1#*=}"; shift ;;
    -h|--help)  sed -n '2,32p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1  (try --help)" ;;
  esac
done

case "$ARCH" in
  arm64|aarch64)      PLATFORM="linux/arm64" ;;
  armv7|armv7l|arm)   PLATFORM="linux/arm/v7" ;;
  *) die "unsupported --arch '$ARCH' (use arm64 or armv7)" ;;
esac

command -v docker >/dev/null || die "docker not found on PATH"
docker buildx version >/dev/null 2>&1 || \
  die "docker buildx is required (Docker 19.03+ / Docker Desktop). Install the buildx plugin."

# --- cross-build prerequisites --------------------------------------------
# Building a Pi (arm) image on an x86 host runs the arm build steps under QEMU
# emulation. Register the emulators (harmless/no-op if already present, and a
# no-op when you're already building on an arm host such as the Pi itself).
HOST_ARCH="$(uname -m)"
if [[ "$HOST_ARCH" != "aarch64" && "$HOST_ARCH" != "armv7l" ]]; then
  info "registering QEMU emulators for cross-build ($HOST_ARCH -> $PLATFORM)"
  docker run --privileged --rm tonistiigi/binfmt --install all >/dev/null 2>&1 || \
    info "could not auto-register QEMU (may already be set up) — continuing"
fi

# A dedicated buildx builder that can target other platforms.
BUILDER="dnd-pi-builder"
if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  info "creating buildx builder '$BUILDER'"
  docker buildx create --name "$BUILDER" --driver docker-container --bootstrap >/dev/null
fi

info "building $TAG for $PLATFORM"

case "$MODE" in
  push)
    info "pushing to $PUSH_REF"
    docker buildx build --builder "$BUILDER" \
      --platform "$PLATFORM" \
      --tag "$PUSH_REF" \
      --push .
    info "pushed $PUSH_REF ($PLATFORM). On the Pi:  docker pull $PUSH_REF && docker run -d -p 8080:8080 -v dnd-data:/data $PUSH_REF"
    ;;
  load)
    docker buildx build --builder "$BUILDER" \
      --platform "$PLATFORM" \
      --tag "$TAG" \
      --load .
    info "loaded $TAG into local docker"
    ;;
  tar)
    docker buildx build --builder "$BUILDER" \
      --platform "$PLATFORM" \
      --tag "$TAG" \
      --output "type=docker,dest=$OUT" .
    SIZE="$(du -h "$OUT" | cut -f1)"
    info "wrote $OUT ($SIZE) for $PLATFORM"
    cat <<EOF

Next steps — copy the image to your Raspberry Pi and run it:

  scp $OUT docker-compose.yml pi@raspberrypi.local:~/

  # then on the Pi:
  docker load -i $(basename "$OUT")
  docker compose up -d          # or the plain 'docker run' below

  docker run -d --name dnd --restart unless-stopped \\
    -p 8080:8080 -v dnd-data:/data $TAG

The server will be at  http://<pi-ip>:8080
EOF
    ;;
esac
