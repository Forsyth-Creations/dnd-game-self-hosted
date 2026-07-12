# firmware — ESP32 target

Serves the DnD app from an ESP32-WROOM (ELEGOO board) over its own WiFi, storing
everything on a microSD card. All routing, game rules, and storage semantics live
in [`dnd-core`](../core) and are shared byte-for-byte with the host dev server, so
you can develop against [`host`](../host) in a browser and only flash hardware to
test the physical bring-up.

> **Status: hardware init written, not yet compiled.** SD-over-SPI, WiFi AP+STA
> (with a DHCP server for the setup AP), the hardware-RNG seed, HTTP parsing,
> dispatch, and map streaming are all implemented in `src/`. Because this
> environment has no `esp` toolchain, it hasn't been compiled — the HAL/WiFi call
> sites target esp-hal 0.23 / esp-wifi 0.12 and are marked `VERIFY:` where a
> resolved minor-version mismatch is most likely to need a small edit. The whole
> layer above the HAL is shared with the host and already tested.

## One-time toolchain setup

The ESP32 core is Xtensa and needs Espressif's LLVM fork:

```bash
cargo install espup espflash
espup install          # installs the `esp` Rust toolchain + xtensa target
. $HOME/export-esp.sh  # exports env for this shell (add to your profile)
```

`rust-toolchain.toml` here pins `channel = "esp"`, and `.cargo/config.toml` sets
the `xtensa-esp32-none-elf` target plus `espflash` as the `cargo run` runner.

## Build & flash

The frontend is **embedded into the firmware binary** at compile time
(`src/assets.rs` `include_str!`s `frontend/dist`), so it must be built first.

**Easiest:** from the repo root, `scripts/release.sh` builds the frontend and
firmware in the right order (add `--flash` to flash a connected board):

```bash
yarn release            # build only  (alias for scripts/release.sh)
scripts/release.sh --flash [--port /dev/ttyUSB0]
```

**Manual equivalent:**

```bash
yarn workspace frontend build   # produces frontend/dist (embedded below)

cd backend/firmware
cargo build --release           # compile (embeds the frontend)
cargo run --release             # flash + open serial monitor (device on USB)
```

The crate is **excluded from the workspace** (root `Cargo.toml`) so `cargo` at
the repo root keeps building `core`/`host` on stable for your PC. Always build the
firmware from this directory so its `.cargo/config.toml` applies.

## microSD card layout

The web app is in flash, so the SD card only holds data. Format it **FAT32**;
everything is created automatically except the optional pre-seeded WiFi file:

```
/maps/           <- uploaded map images (created on first upload)
/state.dat       <- game snapshot (created automatically)
/wifi.cfg        <- optional: pre-seed WiFi instead of using the setup page
```

All names are FAT 8.3-safe by design (see `dnd_core::STATE_PATH`).

### Pre-seeding WiFi by hand

Instead of the on-device setup page, drop a `wifi.cfg` on the card:

```
ssid=MyHomeNetwork
password=hunter2
```

(Lines with `#` are comments; an empty `password` means an open network.)

## First boot

- **No valid `wifi.cfg`** → the device starts a WiFi access point named
  `DnD-Table-Setup` (its own DHCP server hands you an address). Join it, open
  `http://192.168.4.1/#setup`, and enter your network. Credentials are written to
  `/wifi.cfg` and the device reconnects.
- **Valid `wifi.cfg`** → the device joins your network and serves the app on its
  LAN IP (printed to the serial monitor).

## Why hand-rolled HTTP instead of picoserve

`src/http.rs` is a ~300-line HTTP/1.1 parser + response writer. Since `dnd-core`
already owns routing and behavior, the adapter only has to move bytes between the
socket and the SD card — streaming map images in 512-byte chunks so a multi-MB
map never lands in the ESP32's PSRAM-less RAM. A focused parser keeps the
dependency surface (and version churn) smaller than a framework would.
