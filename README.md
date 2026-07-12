# The Adventurer's Table

A self-hosted, interactive D&D companion that runs **on an ESP32**. The device
serves its own web app over WiFi: the Dungeon Master starts a game and adds
players, uploads battle maps and reveals them selectively, everyone rolls dice,
and each player tracks their bag of holding. Maps and game state live on a
microSD card.

## Architecture

The trick to keeping this developable is a shared, target-agnostic core:

```
frontend/          Vite + TypeScript SPA (the web app)
backend/
  core/    (dnd-core)  #![no_std] + alloc — ALL logic: routing, game rules,
                       dice, WiFi config, storage trait. No hardware deps.
  host/    (host)      std dev server (axum). Runs the app in a browser on your
                       PC with a local dir standing in for the SD card.
  firmware/(firmware)  ESP32 target (esp-hal/esp-wifi/embassy/embedded-sdmmc).
                       A thin socket adapter around dnd-core. Excluded from the
                       cargo workspace (different toolchain/target).
```

`host` and `firmware` are both thin adapters: they parse HTTP and call
`dnd_core::router::handle`, then write the response. Identical behavior on both,
so you iterate fast on the host and only flash hardware for physical bring-up.

This is a **cargo workspace** (`core` + `host`) and a **yarn workspace**
(`frontend`).

## Develop on your PC (no hardware needed)

```bash
yarn install    # install frontend deps (yarn 4 workspace)
yarn dev        # backend on :8080 + Vite dev server (HMR) on :5173
```

Open **http://localhost:5173**. Edit anything in `frontend/src` and it hot-reloads
instantly; the app's `/api` calls are proxied to the Rust host backend
(`frontend/vite.config.ts`), so you develop against the real API. Start a campaign
as DM, note a player's join code, open a second browser/incognito window, join
with it, and try maps + dice + bags.

`yarn dev` runs [`scripts/dev.sh`](scripts/dev.sh) (both processes, Ctrl-C stops
both). To run them separately:

```bash
yarn dev:api    # just the backend  (cargo run -p host, :8080)
yarn dev:web    # just Vite          (:5173, proxies /api -> :8080)
```

The backend's "SD card" is `./sdcard/` by default (`DND_SD` to override); game
state persists there across restarts. `API_PORT=9000 yarn dev` moves the backend
(the proxy follows via `DND_API`).

**Production-like check:** to serve the *built* SPA from the backend itself (as
the device does), run `yarn build` then `cargo run -p host` and open
http://localhost:8080.

### Test

```bash
cargo test -p dnd-core     # dice parser, WiFi config, ACL, etc.
```

## Deploy to the ESP32

See [`backend/firmware/README.md`](backend/firmware/README.md) for the Xtensa
toolchain setup (`espup`), SD card layout, flashing, and the WiFi provisioning
flow (device AP + setup page, or a hand-written `wifi.cfg`).

## HTTP API (served by both targets)

| Method | Path | Who | Purpose |
| ------ | ---- | --- | ------- |
| GET / POST | `/api/wifi` | anyone | Read status / save credentials (setup) |
| POST | `/api/game` | anyone | DM starts a game → DM token |
| DELETE | `/api/game` | DM | End game, delete maps |
| GET | `/api/state` | player | Role-filtered game view (polled) |
| POST | `/api/game/users` | DM | Add a player → join code |
| POST | `/api/join` | anyone | Redeem a join code → player token |
| POST | `/api/dice` | player | Roll (`2d20+5`) → shared log |
| GET / POST `/api/bag`, DELETE `/api/bag/:id` | | player | Bag of holding |
| POST | `/api/maps` | DM | Upload a map (streamed to SD) |
| GET | `/api/maps` | player | List maps visible to caller |
| GET | `/api/maps/:id` | player | Stream a map image (ACL-checked) |
| PUT | `/api/maps/:id/acl` | DM | Set who can see a map |
| DELETE | `/api/maps/:id` | DM | Delete a map |

Auth is a bearer token from start/join (`Authorization: Bearer …`, or `?token=`
for `<img>` map loads).
