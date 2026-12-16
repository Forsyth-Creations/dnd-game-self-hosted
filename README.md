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
ciabatta dev      # backend on :8080 + Vite dev server (HMR) on :5173
ciabatta build    # web app -> frontend/dist, host server -> target/release/host
ciabatta list     # everything there is to run
```

These are [Ciabatta](https://github.com/forsyth-creations/ciabatta) workflows
(`cargo install ciabatta`), defined in the `.ciabatta/` folders at the root and in
`frontend/` and `backend/`. Both install the JS dependencies for you.

Open **http://localhost:5173**. Edit anything in `frontend/src` and it hot-reloads
instantly; the app's `/api` calls are proxied to the Rust host backend
(`frontend/vite.config.ts`), so you develop against the real API. Start a campaign
as DM, note a player's join code, open a second browser/incognito window, join
with it, and try maps + dice + bags.

Ctrl-C stops both servers (`yarn dev` is the same command). To run them
separately:

```bash
yarn dev:api    # just the backend  (cargo run -p host, :8080)
yarn dev:web    # just Vite          (:5173, proxies /api -> :8080)
```

The backend's "SD card" is `./sdcard/` by default (`DND_SD` to override); game
state persists there across restarts. `API_PORT=9000 ciabatta dev` moves the backend
(the proxy follows via `DND_API`).

**Production-like check:** to serve the *built* SPA from the backend itself (as
the device does), run `ciabatta build` then `target/release/host` and open
http://localhost:8080.

Plain `yarn build` still bundles just the web app. The Docker image, the desktop
bundles and the release CI use it, so none of them need Ciabatta installed.

## Running a session with a projector

One computer can run the DM's screen and a projector showing the board:

1. Set the projector up as an extended (not mirrored) display.
2. On the DM dashboard, click **Open board window**. Chrome asks for permission
   to place windows on your other display; if it doesn't land on the projector,
   drag it there.
3. Click **Full screen board**, or press `F` (or double-click) on the board itself.
4. Click **Show on board** on a map. **Hide map** returns to the title screen.

### Projecting onto the table

**Open spectate window** shows the same map with every character's HP, AC and
ability scores on cards around it (enter those with **Stats** beside each
player). On that window:

- Drag a card to where its player sits. It turns to face the nearest edge.
- Drag a card's ⟳ handle to turn it freely, or click it for a quarter turn.
- Press `F` or double-click the background for full screen.

Map size, card size and **Reset layout** are in the **Game Board** card on the
DM dashboard and apply live.

The layout is remembered per campaign in that browser. **Show party on board**
puts the party's stats on the ordinary board instead of a map;
the spectate window keeps its map.

**Call for a Roll** shows a pop-up such as "Make a Stealth check": in the middle
of the board, and on the card of each player who has to roll in the spectate window. Describe what's happening and it suggests the roll, or browse by type.
Show it straight away or queue several and step through them. The DC stays on the
DM's dashboard. **DM Toolkit** has an initiative tracker, encounter check, secret
dice, rules, conditions, improv ideas and private notes; these stay in the DM's
browser.

All these windows must be in the same browser, since they share the DM's session.
The board keeps fog opaque and leaves out unrevealed enemies. A map shown there
is visible to the room whatever its "Reveal to everyone" setting, so paint the
fog first. Players don't need their own device: open **Positions & tokens** and
use **Place …** to put each party member on the map.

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
| PUT | `/api/game/users/:id/stats` | DM or that player | Set a character's stats |
| POST | `/api/prompts` | DM | Queue or show a roll call |
| PUT | `/api/prompts/:id/show` | DM | Put a queued roll call on screen |
| DELETE | `/api/prompts/:id` | DM | Finish or remove a roll call |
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
