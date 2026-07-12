# syntax=docker/dockerfile:1

# Multi-stage build for the D&D LAN-party host server.
#
# The final image runs the Rust `host` binary (backend/host) — the exact same
# HTTP API the ESP32 firmware exposes — and serves the built Vite frontend from
# disk. Persistent game state + uploaded maps live under /data (the "SD card"),
# which you should mount as a volume so they survive container restarts.
#
# It builds for whatever platform buildx targets, so `build_pi.sh` can produce a
# linux/arm64 image for a 64-bit Raspberry Pi from an x86 dev machine.

# ---------------------------------------------------------------------------
# Stage 1: build the frontend (Vite → frontend/dist)
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS frontend
WORKDIR /src

# Enable the pinned Yarn (package.json: packageManager yarn@4.5.0) via corepack.
RUN corepack enable

# Copy just the files needed to resolve + install dependencies first, so the
# (slow) install layer is cached until one of them actually changes.
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/ .yarn/
COPY frontend/package.json frontend/
RUN yarn install --immutable

# Now the frontend sources, and build. Output lands in frontend/dist.
COPY frontend/ frontend/
COPY turbo.json ./
RUN yarn workspace frontend build

# ---------------------------------------------------------------------------
# Stage 2: build the Rust host binary (backend/host)
# ---------------------------------------------------------------------------
FROM rust:1-bookworm AS backend
WORKDIR /src

# The `firmware` crate is excluded from the workspace (it targets xtensa and
# needs the esp toolchain), so we only need the workspace manifest + core/host.
COPY Cargo.toml Cargo.lock ./
COPY backend/core/ backend/core/
COPY backend/host/ backend/host/

# Build the release binary. A cache mount keeps the registry + target dir warm
# across rebuilds so only changed crates recompile.
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release -p host && \
    cp target/release/host /usr/local/bin/host

# ---------------------------------------------------------------------------
# Stage 3: slim runtime
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim AS runtime

# CA certs are handy if anything ever reaches out; tini reaps zombies and
# forwards signals so Ctrl-C / `docker stop` shut the server down cleanly.
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates tini && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=backend  /usr/local/bin/host        /app/host
COPY --from=frontend /src/frontend/dist         /app/frontend/dist

# Where the host looks for the built frontend and the persistent "SD card".
ENV DND_DIST=/app/frontend/dist \
    DND_SD=/data \
    PORT=8080 \
    RUST_LOG=info,tower_http=info

# Persist game state (state.dat) + uploaded maps here — mount a volume on it.
RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 8080

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/host"]
