//! Request routing and endpoint behavior — the single source of truth both
//! adapters share.
//!
//! [`handle`] takes a buffered [`Request`] and returns a [`Response`]. It also
//! owns persistence: after any successful mutation it snapshots the game to
//! `state.json` and writes WiFi credentials for the setup flow. Map *uploads*
//! are the only route not handled here (their body is too large to buffer) — see
//! [`crate::maps`].

use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};

use crate::dice;
use crate::http::{Request, Response};
use crate::model::{AppState, ArchiveMeta, BagItem, Contact, Enemy, FogMask, Pin, Point, Prompt, Quote, Stats};
use crate::rng::Rng;
use crate::storage::Storage;
use crate::wifi::{WifiConfig, WifiScanResp, WifiStatusResp};

// --------------------------------------------------------------------------
// Auth
// --------------------------------------------------------------------------

/// The authenticated caller's identity, copied out so callers can mutate
/// `AppState` afterward without holding a borrow on it.
pub struct AuthCtx {
    pub id: u32,
    pub is_dm: bool,
    pub name: String,
}

pub fn authenticate(state: &AppState, token: Option<&str>) -> Result<AuthCtx, Response> {
    let token = token.ok_or_else(Response::unauthorized)?;
    let user = state
        .user_by_token(token)
        .ok_or_else(Response::unauthorized)?;
    Ok(AuthCtx {
        id: user.id,
        is_dm: user.is_dm,
        name: user.name.clone(),
    })
}

pub fn require_dm(state: &AppState, token: Option<&str>) -> Result<AuthCtx, Response> {
    let ctx = authenticate(state, token)?;
    if !ctx.is_dm {
        return Err(Response::forbidden("DM only"));
    }
    Ok(ctx)
}

// --------------------------------------------------------------------------
// Request/response DTOs
// --------------------------------------------------------------------------

#[derive(Deserialize)]
struct StartGameReq {
    #[serde(default)]
    game_name: String,
    #[serde(default)]
    dm_name: String,
}

#[derive(Deserialize)]
struct AddUserReq {
    name: String,
}

#[derive(Deserialize)]
struct JoinReq {
    code: String,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct RollReq {
    expr: String,
}

#[derive(Deserialize)]
struct BagReq {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct AddItemReq {
    name: String,
    #[serde(default = "one")]
    qty: u32,
    #[serde(default)]
    notes: String,
}
fn one() -> u32 {
    1
}

#[derive(Deserialize)]
struct SetWifiReq {
    ssid: String,
    #[serde(default)]
    password: String,
    /// Optional preferred static IPv4 (e.g. `"192.168.1.50"`); empty = DHCP.
    #[serde(default)]
    ip: String,
}

#[derive(Deserialize)]
struct SetSceneReq {
    #[serde(default)]
    scene: String,
}

#[derive(Serialize)]
struct SceneResp {
    scene: String,
}

#[derive(Serialize)]
struct RebootAck {
    rebooting: bool,
}

#[derive(Serialize, Default)]
struct StorageInfoResp {
    /// Whether a sized backing store could be measured. True on the SD-card
    /// build; false on the flash smoke build and the dev host, which have no
    /// card — the UI shows the used figure but no capacity in that case.
    has_card: bool,
    /// Raw card capacity in bytes, when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    total_bytes: Option<u64>,
    /// Bytes occupied by the table's own files: the game snapshot, WiFi config,
    /// uploaded maps, and archived games. This is what the app is responsible
    /// for, not the card's true FAT usage (which we can't read here).
    used_bytes: u64,
    /// `total_bytes - used_bytes` when the total is known — an estimate of the
    /// room left for more maps, assuming the card holds only the table's data.
    #[serde(skip_serializing_if = "Option::is_none")]
    free_bytes: Option<u64>,
    /// How many map images are currently stored.
    map_count: u64,
    /// How many archived games are currently stored.
    archive_count: u64,
}

#[derive(Deserialize)]
struct SetAclReq {
    #[serde(default)]
    visible_to: Vec<u32>,
    #[serde(default)]
    revealed_all: bool,
}

#[derive(Deserialize)]
struct SetFogReq {
    /// When false, fog is cleared and the whole map becomes visible (per ACL).
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    w: u16,
    #[serde(default)]
    h: u16,
    /// Base64 packed bit grid, produced by the client. Opaque to the core.
    #[serde(default)]
    bits: String,
}

/// Move a party member's pin to a committed spot. `user_id` names whose pin;
/// the DM may move anyone's, a player only their own.
#[derive(Deserialize)]
struct MovePinReq {
    user_id: u32,
    #[serde(default)]
    x: u16,
    #[serde(default)]
    y: u16,
}

/// A bare per-mille point, used for proposing a pin's next spot.
#[derive(Deserialize)]
struct PointReq {
    #[serde(default)]
    x: u16,
    #[serde(default)]
    y: u16,
}

/// Create or move a DM enemy token. `label` is optional on a move (kept as-is
/// when blank); `hidden` is optional (left unchanged when absent) so a plain
/// drag doesn't disturb the reveal state.
#[derive(Deserialize)]
struct EnemyReq {
    #[serde(default)]
    label: String,
    #[serde(default)]
    x: u16,
    #[serde(default)]
    y: u16,
    #[serde(default)]
    hidden: Option<bool>,
}

#[derive(Deserialize)]
struct AddQuoteReq {
    text: String,
    #[serde(default)]
    said_by: String,
}

#[derive(Deserialize)]
struct ContactReq {
    #[serde(default)]
    name: String,
    #[serde(default)]
    notes: String,
}

#[derive(Deserialize)]
struct SetMoneyReq {
    #[serde(default)]
    pp: u32,
    #[serde(default)]
    gp: u32,
    #[serde(default)]
    sp: u32,
    #[serde(default)]
    cp: u32,
}

#[derive(Deserialize)]
struct PromptReq {
    title: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    ability: Option<u8>,
    #[serde(default)]
    dc: Option<u8>,
    #[serde(default)]
    targets: Vec<u32>,
    /// Put it on screen right away instead of queueing it.
    #[serde(default)]
    live: bool,
}

#[derive(Serialize)]
struct TokenResp {
    token: String,
    user_id: u32,
    is_dm: bool,
}

#[derive(Serialize)]
struct AddUserResp {
    user_id: u32,
    join_code: String,
}

#[derive(Serialize)]
struct ActiveGameInfo {
    name: String,
    /// Number of non-DM seats at the table.
    players: usize,
}

#[derive(Serialize)]
struct GamesResp {
    /// The game currently running on the device, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    active: Option<ActiveGameInfo>,
    /// Ended games kept for browsing / reopening, newest last.
    archives: Vec<ArchiveMeta>,
}

// --------------------------------------------------------------------------
// Dispatch
// --------------------------------------------------------------------------

pub fn handle<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    rng: &mut Rng,
) -> Response {
    use crate::http::Method::*;

    let path = req.path;
    let m = req.method;

    // WiFi provisioning (works identically on host and device). The device
    // adapters intercept the two GETs to add live status / real scan results;
    // these are the fallbacks (and what the dev host uses for status).
    match (m, path) {
        (Get, "/api/wifi") => return Response::ok(&wifi_status_resp(storage)),
        (Post, "/api/wifi") => return set_wifi(req, storage),
        // No radio here, so an empty, "unsupported" scan. Devices override this.
        (Get, "/api/wifi/scan") => return Response::ok(&WifiScanResp::default()),
        _ => {}
    }

    // Device administration.
    if let (Post, "/api/factory-reset") = (m, path) {
        return factory_reset(state, storage);
    }
    // Reboot: the firmware intercepts a 2xx here and restarts; nothing to do in
    // the core, and the host dev server just acks (it can't restart itself).
    if let (Post, "/api/reboot") = (m, path) {
        return Response::json(200, &RebootAck { rebooting: true });
    }
    // SD-card capacity + how much of it the table's data occupies. Unauthenticated,
    // like the other device-status reads (WiFi status, games summary) — it exposes
    // only aggregate byte counts, nothing player-private.
    if let (Get, "/api/storage") = (m, path) {
        return storage_info(storage);
    }

    // Home-screen game browsing (unauthenticated): what's running, what's
    // archived, and the two ways back into a table so progress isn't lost.
    match (m, path) {
        (Get, "/api/games") => return games_summary(state),
        (Post, "/api/games/resume") => return resume_game(state),
        _ => {}
    }
    if let Some(rest) = path.strip_prefix("/api/archives/") {
        if let Some(id_str) = rest.strip_suffix("/reopen") {
            if m == Post {
                if let Ok(id) = id_str.parse::<u32>() {
                    return reopen_archive(state, storage, rng, id);
                }
            }
        }
    }

    // Game lifecycle.
    match (m, path) {
        (Post, "/api/game") => return start_game(req, state, storage, rng),
        (Delete, "/api/game") => return end_game(req, state, storage),
        (Get, "/api/state") => return get_state(req, state),
        (Post, "/api/game/users") => return add_user(req, state, storage, rng),
        (Post, "/api/join") => return join(req, state, storage),
        (Post, "/api/leave") => return leave_game(req, state, storage, rng),
        (Get, "/api/archives") => return Response::ok(&state.archives),
        (Post, "/api/dice") => return roll_dice(req, state, storage, rng),
        (Post, "/api/bags") => return create_bag(req, state, storage),
        (Put, "/api/money") => return set_money(req, state, storage),
        (Get, "/api/maps") => return list_maps(req, state),
        (Post, "/api/quotes") => return add_quote(req, state, storage),
        (Post, "/api/contacts") => return add_contact(req, state, storage),
        (Post, "/api/prompts") => return add_prompt(req, state, storage),
        (Put, "/api/scene") => return set_scene(req, state, storage),
        _ => {}
    }

    // /api/prompts/{id} and /api/prompts/{id}/show
    if let Some(rest) = path.strip_prefix("/api/prompts/") {
        if let (Put, Some(Ok(id))) = (m, rest.strip_suffix("/show").map(|s| s.parse::<u32>())) {
            return show_prompt(req, state, storage, id);
        }
        if let (Delete, Ok(id)) = (m, rest.parse::<u32>()) {
            return delete_prompt(req, state, storage, id);
        }
    }

    // /api/game/users/{id}/stats, and the DM reissuing a player's join code:
    // /api/game/users/{id}/join-code
    if let Some(rest) = path.strip_prefix("/api/game/users/") {
        if let (Put, Some(Ok(id))) = (m, rest.strip_suffix("/stats").map(|s| s.parse::<u32>())) {
            return set_stats(req, state, storage, id);
        }
        if let Some(id_str) = rest.strip_suffix("/join-code") {
            if m == Post {
                if let Ok(id) = id_str.parse::<u32>() {
                    return regen_join_code(req, state, storage, rng, id);
                }
            }
        }
    }

    // Parameterized routes: /api/bag/{id}, /api/quotes/{id}, /api/contacts/{id},
    // /api/maps/{id}, /api/maps/{id}/acl, /api/maps/{id}/fog.
    // Bag routes: /api/bags/{id}, /api/bags/{id}/items, /api/bags/{id}/items/{itemId}.
    if let Some(rest) = path.strip_prefix("/api/bags/") {
        let mut parts = rest.split('/');
        let bag_id = parts.next().and_then(|s| s.parse::<u32>().ok());
        let sub = parts.next();
        let item_id = parts.next().and_then(|s| s.parse::<u32>().ok());
        if let Some(bid) = bag_id {
            match (sub, item_id) {
                (None, _) => match m {
                    Put => return rename_bag(req, state, storage, bid),
                    Delete => return delete_bag(req, state, storage, bid),
                    _ => {}
                },
                (Some("items"), None) if m == Post => {
                    return add_bag_item(req, state, storage, bid)
                }
                (Some("items"), Some(iid)) if m == Delete => {
                    return delete_bag_item(req, state, storage, bid, iid)
                }
                _ => {}
            }
        }
    }
    if let Some(id) = path_param(path, "/api/quotes/") {
        if m == Delete {
            return delete_quote(req, state, storage, id);
        }
    }
    if let Some(id) = path_param(path, "/api/contacts/") {
        match m {
            Put => return update_contact(req, state, storage, id),
            Delete => return delete_contact(req, state, storage, id),
            _ => {}
        }
    }
    if let Some(id) = path_param(path, "/api/archives/") {
        match m {
            Get => return get_archive(state, storage, id),
            Delete => return delete_archive(state, storage, id),
            _ => {}
        }
    }
    // Map sub-routes: /api/maps/{id}, .../acl, .../fog, .../pins[...], .../enemies[...].
    if let Some(rest) = path.strip_prefix("/api/maps/") {
        let mut parts = rest.split('/');
        let map_id = parts.next().and_then(|s| s.parse::<u32>().ok());
        let sub = parts.next();
        let sub2 = parts.next();
        let sub3 = parts.next();
        if let Some(mid) = map_id {
            match (sub, sub2, sub3) {
                (None, _, _) => match m {
                    Get => return get_map(req, state, mid),
                    Delete => return delete_map(req, state, storage, mid),
                    _ => {}
                },
                (Some("acl"), None, _) if m == Put => return set_map_acl(req, state, storage, mid),
                (Some("fog"), None, _) if m == Put => return set_map_fog(req, state, storage, mid),
                // Player position pins.
                (Some("pins"), None, _) if m == Put => return move_pin(req, state, storage, mid),
                (Some("pins"), Some(uid_str), sub3) => {
                    if let Ok(uid) = uid_str.parse::<u32>() {
                        match (sub3, m) {
                            (None, Delete) => return clear_pin(req, state, storage, mid, uid),
                            (Some("proposed"), Put) => {
                                return propose_pin(req, state, storage, mid, uid)
                            }
                            (Some("proposed"), Delete) => {
                                return clear_proposal(req, state, storage, mid, uid)
                            }
                            _ => {}
                        }
                    }
                }
                // DM enemy tokens.
                (Some("enemies"), None, _) if m == Post => {
                    return create_enemy(req, state, storage, mid)
                }
                (Some("enemies"), Some(eid_str), None) => {
                    if let Ok(eid) = eid_str.parse::<u32>() {
                        match m {
                            Put => return move_enemy(req, state, storage, mid, eid),
                            Delete => return delete_enemy(req, state, storage, mid, eid),
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
        }
    }

    Response::not_found()
}

// --------------------------------------------------------------------------
// Handlers
// --------------------------------------------------------------------------

/// Build the saved-configuration part of the WiFi status (no live fields). The
/// device adapters call this and then fill in the runtime fields; the host and
/// the default route serve it as-is.
pub fn wifi_status_resp<S: Storage>(storage: &mut S) -> WifiStatusResp {
    let cfg = storage
        .read(crate::WIFI_PATH)
        .ok()
        .and_then(|b| core::str::from_utf8(&b).ok().map(|s| s.to_string()))
        .and_then(|s| WifiConfig::parse(&s));
    let (ssid, ip) = match cfg {
        Some(c) => (Some(c.ssid), c.static_ip),
        None => (None, None),
    };
    WifiStatusResp {
        configured: ssid.is_some(),
        ssid,
        ip,
        ..Default::default()
    }
}

/// Wipe every persisted artifact and return the device to its first-boot state:
/// WiFi credentials, the game snapshot, all uploaded maps, and all archived
/// games. The firmware reboots after this (coming back up hosting the setup
/// network); the host dev server just clears its storage directory.
///
/// Deliberately unauthenticated, mirroring the WiFi setup endpoints — it's a
/// physical-device action, and in setup mode there is no game or DM to auth
/// against. Best-effort per file: a failed delete leaves an orphan but never
/// fails the reset.
fn factory_reset<S: Storage>(state: &mut AppState, storage: &mut S) -> Response {
    // Delete uploaded maps and archived games first — on an SD-backed device
    // these are files the in-RAM reset below wouldn't touch.
    for name in storage.list(crate::MAPS_DIR).unwrap_or_default() {
        let _ = storage.remove(&join_path(crate::MAPS_DIR, &name));
    }
    for name in storage.list(crate::ARCHIVE_DIR).unwrap_or_default() {
        let _ = storage.remove(&join_path(crate::ARCHIVE_DIR, &name));
    }
    let _ = storage.remove(crate::STATE_PATH);
    // Erase the WiFi config last so the next boot comes up in setup mode. On the
    // flash build this also wipes the persisted copy (see `FlashStorage::remove`).
    let _ = storage.remove(crate::WIFI_PATH);
    // Drop all in-RAM state (the authoritative copy on the flash build).
    *state = AppState::new();
    Response::no_content()
}

/// Report the SD card's capacity and how much of it the table's own data uses.
///
/// The total comes from the adapter (`Storage::capacity_bytes`); the used figure
/// is summed here from the files the app persists — the game snapshot, the WiFi
/// config, every uploaded map, and every archived game — so it works identically
/// on the host, the flash smoke build, and the real card. `free` is only an
/// estimate (total minus our own usage), since `embedded-sdmmc` can't tell us the
/// FAT's true free-cluster count.
fn storage_info<S: Storage>(storage: &mut S) -> Response {
    let total = storage.capacity_bytes();

    let mut used = 0u64;

    let maps = storage.list(crate::MAPS_DIR).unwrap_or_default();
    let map_count = maps.len() as u64;
    for name in maps {
        used += storage.size(&join_path(crate::MAPS_DIR, &name)).unwrap_or(0);
    }

    let archives = storage.list(crate::ARCHIVE_DIR).unwrap_or_default();
    let archive_count = archives.len() as u64;
    for name in archives {
        used += storage.size(&join_path(crate::ARCHIVE_DIR, &name)).unwrap_or(0);
    }

    used += storage.size(crate::STATE_PATH).unwrap_or(0);
    used += storage.size(crate::WIFI_PATH).unwrap_or(0);

    let free_bytes = total.map(|t| t.saturating_sub(used));
    Response::ok(&StorageInfoResp {
        has_card: total.is_some(),
        total_bytes: total,
        used_bytes: used,
        free_bytes,
        map_count,
        archive_count,
    })
}

fn set_wifi<S: Storage>(req: &Request, storage: &mut S) -> Response {
    let body: SetWifiReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    if body.ssid.trim().is_empty() {
        return Response::bad_request("ssid is required");
    }
    // A requested static IP must be a well-formed IPv4 (optionally with /prefix).
    let static_ip = match body.ip.trim() {
        "" => None,
        ip => {
            if crate::wifi::parse_ipv4_cidr(ip).is_none() {
                return Response::bad_request("invalid IP address");
            }
            Some(ip.to_string())
        }
    };
    let cfg = WifiConfig {
        ssid: body.ssid.trim().to_string(),
        password: body.password,
        static_ip,
    };
    if let Err(e) = storage.write(crate::WIFI_PATH, cfg.serialize().as_bytes()) {
        // Surface the backend's real error (e.g. an SD mount/write failure) so a
        // provisioning problem is diagnosable from the setup page instead of a
        // generic 500. `Storage::Error` is `Debug`; on the device this is the
        // underlying `embedded-sdmmc` error.
        return Response::error(500, &alloc::format!("failed to write wifi config: {e:?}"));
    }
    // The firmware reboots into STA mode after this; the host just persists it.
    Response::ok(&WifiStatusResp {
        configured: true,
        ssid: Some(cfg.ssid),
        ip: cfg.static_ip,
        ..Default::default()
    })
}

/// The DM sets the table's scene/mood (e.g. `"battle"`, `"trade"`, `"explore"`),
/// which themes every player's screen. An empty value returns to the default
/// theme. The value is reduced to a short `[a-z0-9-]` slug so it's safe to use
/// as a CSS hook on the clients; the frontend maps known slugs to themes and
/// falls back to the default for anything it doesn't recognise.
fn set_scene<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    let ctx = match require_dm(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: SetSceneReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let scene: String = body
        .scene
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(24)
        .collect();
    if state.game.is_none() {
        return Response::not_found();
    }
    state.game.as_mut().unwrap().scene = scene.clone();
    let detail = if scene.is_empty() {
        "cleared the scene".to_string()
    } else {
        let mut d = String::from("set the scene to ");
        d.push_str(&scene);
        d
    };
    state.push_log(&ctx.name, "scene", detail, None);
    save(state, storage);
    Response::json(200, &SceneResp { scene })
}

fn start_game<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    rng: &mut Rng,
) -> Response {
    if state.game().is_some() {
        return Response::conflict("a game is already running; end it first");
    }
    let body: StartGameReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let game_name = non_empty(&body.game_name, "New Campaign");
    let dm_name = non_empty(&body.dm_name, "DM");
    let token = rng.token();
    state.start_game(&game_name, &dm_name, token.clone());
    let user_id = state.game().unwrap().users[0].id;
    save(state, storage);
    Response::json(
        201,
        &TokenResp {
            token,
            user_id,
            is_dm: true,
        },
    )
}

/// Home-screen summary: the running game (if any) plus the archive index. No
/// auth — it exposes only names and counts, nothing player-private.
fn games_summary(state: &AppState) -> Response {
    let active = state.game.as_ref().map(|g| ActiveGameInfo {
        name: g.name.clone(),
        players: g.users.iter().filter(|u| !u.is_dm).count(),
    });
    Response::ok(&GamesResp {
        active,
        archives: state.archives.clone(),
    })
}

/// Rejoin the *running* game as DM — hands back the DM's bearer token so a DM who
/// closed their browser (or is on a new device) can get back in without losing
/// progress. Trusts LAN access, like the other unauthenticated device endpoints.
fn resume_game(state: &AppState) -> Response {
    let Some(game) = state.game.as_ref() else {
        return Response::not_found();
    };
    let Some(dm) = game.users.iter().find(|u| u.is_dm) else {
        return Response::error(500, "game has no DM");
    };
    Response::json(
        200,
        &TokenResp {
            token: dm.token.clone(),
            user_id: dm.id,
            is_dm: true,
        },
    )
}

/// Reopen an archived (ended) game as the new active game, seeded from its
/// keepsakes — the party roster with their bags and purses, plus quotes and
/// contacts. Players come back as pending seats with fresh join codes so they
/// can rejoin; maps aren't archived, so they don't return. Returns the new DM
/// token. Fails with 409 if a game is already running.
fn reopen_archive<S: Storage>(
    state: &mut AppState,
    storage: &mut S,
    rng: &mut Rng,
    id: u32,
) -> Response {
    if state.game.is_some() {
        return Response::conflict("a game is already running; end it first");
    }
    let Some(pos) = state.archives.iter().position(|a| a.id == id) else {
        return Response::not_found();
    };
    let Ok(bytes) = storage.read(&archive_path(id)) else {
        return Response::not_found();
    };
    let Ok(archived) = serde_json::from_slice::<crate::model::ArchivedGame>(&bytes) else {
        return Response::error(500, "archive unreadable");
    };

    // Fresh game with just the DM (resets id counters); the archive doesn't store
    // the DM's name, so use the default.
    let dm_token = state.start_game(&archived.name, "DM", rng.token());
    let dm_id = state.game().unwrap().users[0].id;

    // Rebuild each player as a pending seat with a fresh token + join code, giving
    // their bags/items new ids so the counters stay consistent.
    let mut users = Vec::new();
    for p in archived.players {
        let uid = state.next_user_id();
        let token = rng.token();
        let code = rng.join_code();
        let mut bags = p.bags;
        for b in &mut bags {
            b.id = state.next_bag_id();
            for it in &mut b.items {
                it.id = state.next_item_id();
            }
        }
        users.push(crate::model::User {
            id: uid,
            name: p.name,
            is_dm: false,
            token,
            join_code: Some(code),
            joined: false,
            bags,
            purse: p.purse,
            stats: p.stats,
        });
    }
    // Restore quotes + contacts with fresh ids.
    let mut quotes = archived.quotes;
    for q in &mut quotes {
        q.id = state.next_quote_id();
    }
    let mut contacts = archived.contacts;
    for c in &mut contacts {
        c.id = state.next_contact_id();
    }

    let game = state.game.as_mut().unwrap();
    game.users.extend(users);
    game.quotes = quotes;
    game.contacts = contacts;

    // The archive has been promoted to the live game; drop it from the index and
    // storage so it isn't duplicated.
    state.archives.remove(pos);
    let _ = storage.remove(&archive_path(id));
    save(state, storage);

    Response::json(
        200,
        &TokenResp {
            token: dm_token,
            user_id: dm_id,
            is_dm: true,
        },
    )
}

fn end_game<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    if let Some(game) = state.game.take() {
        // Archive the keepsakes (quotes, contacts, roster) so they aren't lost,
        // then remove the game's map files to reclaim space.
        archive_game(state, storage, &game);
        for map in &game.maps {
            let _ = storage.remove(&map.stored_path());
        }
    }
    save(state, storage);
    Response::no_content()
}

/// Keep at most this many archived games; the oldest are pruned (file + index).
const MAX_ARCHIVES: usize = 20;

fn archive_game<S: Storage>(state: &mut AppState, storage: &mut S, game: &crate::model::Game) {
    let archive = game.to_archive();
    // Nothing worth keeping in a game nobody touched.
    if archive.players.is_empty() && archive.quotes.is_empty() && archive.contacts.is_empty() {
        return;
    }
    let id = state.next_archive_id();
    let Ok(json) = serde_json::to_vec(&archive) else {
        return;
    };
    if storage.write(&archive_path(id), &json).is_err() {
        return;
    }
    state.archives.push(ArchiveMeta {
        id,
        name: archive.name,
    });
    while state.archives.len() > MAX_ARCHIVES {
        let old = state.archives.remove(0);
        let _ = storage.remove(&archive_path(old.id));
    }
}

fn get_archive<S: Storage>(state: &AppState, storage: &mut S, id: u32) -> Response {
    if !state.archives.iter().any(|a| a.id == id) {
        return Response::not_found();
    }
    match storage.read(&archive_path(id)) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(s) => Response::json_str(200, s),
            Err(_) => Response::error(500, "archive unreadable"),
        },
        Err(_) => Response::not_found(),
    }
}

fn delete_archive<S: Storage>(state: &mut AppState, storage: &mut S, id: u32) -> Response {
    let Some(pos) = state.archives.iter().position(|a| a.id == id) else {
        return Response::not_found();
    };
    state.archives.remove(pos);
    let _ = storage.remove(&archive_path(id));
    save(state, storage);
    Response::no_content()
}

fn archive_path(id: u32) -> String {
    let mut p = crate::ARCHIVE_DIR.to_string();
    p.push('/');
    p.push_str(&id.to_string());
    p.push_str(".dat");
    p
}

/// A player marks themselves as having left. Their seat is kept (bag intact) and
/// a fresh join code is issued so they can rejoin later.
fn leave_game<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    rng: &mut Rng,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    if ctx.is_dm {
        return Response::bad_request("the DM can't leave; end the game instead");
    }
    let code = rng.join_code();
    let game = state.game.as_mut().unwrap();
    let user = game.users.iter_mut().find(|u| u.id == ctx.id).unwrap();
    user.joined = false;
    user.join_code = Some(code);
    let who = user.name.clone();
    state.push_log(&who, "leave", "left the party".to_string(), None);
    save(state, storage);
    Response::no_content()
}

fn get_state(req: &Request, state: &AppState) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    match state.game().and_then(|g| g.view_for(ctx.id)) {
        Some(view) => Response::ok(&view),
        None => Response::not_found(),
    }
}

fn add_user<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    rng: &mut Rng,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let body: AddUserReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    if body.name.trim().is_empty() {
        return Response::bad_request("name is required");
    }
    let id = state.next_user_id();
    let token = rng.token();
    let code = rng.join_code();
    // Give newcomers one starter bag so they can stash loot immediately.
    let starter_bag = crate::model::Bag {
        id: state.next_bag_id(),
        name: "Bag of Holding".to_string(),
        items: Vec::new(),
    };
    let game = state.game.as_mut().unwrap();
    game.users.push(crate::model::User {
        id,
        name: body.name.trim().to_string(),
        is_dm: false,
        token,
        join_code: Some(code.clone()),
        joined: false,
        bags: alloc::vec![starter_bag],
        purse: crate::model::Purse::default(),
        stats: None,
    });
    save(state, storage);
    Response::json(
        201,
        &AddUserResp {
            user_id: id,
            join_code: code,
        },
    )
}

/// DM reissues a fresh join code for a player, e.g. to let them reconnect on a
/// new device or when the old code was lost. Any previous code stops working.
/// The new code is returned so the DM can hand it over; it also appears in the
/// roster for players who haven't joined yet.
fn regen_join_code<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    rng: &mut Rng,
    user_id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let code = rng.join_code();
    let game = state.game.as_mut().unwrap();
    let Some(user) = game.users.iter_mut().find(|u| u.id == user_id) else {
        return Response::not_found();
    };
    if user.is_dm {
        return Response::bad_request("the DM has no join code");
    }
    user.join_code = Some(code.clone());
    save(state, storage);
    Response::ok(&AddUserResp {
        user_id,
        join_code: code,
    })
}

fn join<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    let body: JoinReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let code = body.code.trim().to_ascii_uppercase();
    let Some(game) = state.game.as_mut() else {
        return Response::not_found();
    };
    let Some(user) = game
        .users
        .iter_mut()
        .find(|u| u.join_code.as_deref() == Some(code.as_str()))
    else {
        return Response::forbidden("invalid or already-used join code");
    };
    user.joined = true;
    user.join_code = None;
    if !body.name.trim().is_empty() {
        user.name = body.name.trim().to_string();
    }
    let resp = TokenResp {
        token: user.token.clone(),
        user_id: user.id,
        is_dm: false,
    };
    let who = user.name.clone();
    state.push_log(&who, "join", "joined the party".to_string(), None);
    save(state, storage);
    Response::ok(&resp)
}

fn roll_dice<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    rng: &mut Rng,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: RollReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let result = match dice::roll(&body.expr, rng) {
        Ok(r) => r,
        Err(_) => return Response::bad_request("invalid dice expression"),
    };
    let detail = {
        let mut d = result.expr.clone();
        d.push_str(" \u{2192} ");
        d.push_str(&result.total.to_string());
        d
    };
    state.push_log(&ctx.name, "roll", detail, Some(result.clone()));
    save(state, storage);
    Response::ok(&result)
}

fn create_bag<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: BagReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let name = non_empty(&body.name, "Bag");
    let id = state.next_bag_id();
    let game = state.game.as_mut().unwrap();
    let user = game.users.iter_mut().find(|u| u.id == ctx.id).unwrap();
    let bag = crate::model::Bag {
        id,
        name,
        items: Vec::new(),
    };
    user.bags.push(bag.clone());
    save(state, storage);
    Response::json(201, &bag)
}

fn rename_bag<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    bag_id: u32,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: BagReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    if body.name.trim().is_empty() {
        return Response::bad_request("name is required");
    }
    let game = state.game.as_mut().unwrap();
    let user = game.users.iter_mut().find(|u| u.id == ctx.id).unwrap();
    let Some(bag) = user.bags.iter_mut().find(|b| b.id == bag_id) else {
        return Response::not_found();
    };
    bag.name = body.name.trim().to_string();
    let updated = bag.clone();
    save(state, storage);
    Response::ok(&updated)
}

fn delete_bag<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    bag_id: u32,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let game = state.game.as_mut().unwrap();
    let user = game.users.iter_mut().find(|u| u.id == ctx.id).unwrap();
    let before = user.bags.len();
    user.bags.retain(|b| b.id != bag_id);
    if user.bags.len() == before {
        return Response::not_found();
    }
    save(state, storage);
    Response::no_content()
}

fn add_bag_item<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    bag_id: u32,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: AddItemReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    if body.name.trim().is_empty() {
        return Response::bad_request("name is required");
    }
    let item_id = state.next_item_id();
    let game = state.game.as_mut().unwrap();
    let user = game.users.iter_mut().find(|u| u.id == ctx.id).unwrap();
    let Some(bag) = user.bags.iter_mut().find(|b| b.id == bag_id) else {
        return Response::not_found();
    };
    let item = BagItem {
        id: item_id,
        name: body.name.trim().to_string(),
        qty: body.qty,
        notes: body.notes,
    };
    bag.items.push(item.clone());
    save(state, storage);
    Response::json(201, &item)
}

fn delete_bag_item<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    bag_id: u32,
    item_id: u32,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let game = match state.game.as_mut() {
        Some(g) => g,
        None => return Response::not_found(),
    };
    let user = game.users.iter_mut().find(|u| u.id == ctx.id).unwrap();
    let Some(bag) = user.bags.iter_mut().find(|b| b.id == bag_id) else {
        return Response::not_found();
    };
    let before = bag.items.len();
    bag.items.retain(|i| i.id != item_id);
    if bag.items.len() == before {
        return Response::not_found();
    }
    save(state, storage);
    Response::no_content()
}

fn set_money<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: SetMoneyReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let purse = crate::model::Purse {
        pp: body.pp,
        gp: body.gp,
        sp: body.sp,
        cp: body.cp,
    };
    let game = state.game.as_mut().unwrap();
    let user = game.users.iter_mut().find(|u| u.id == ctx.id).unwrap();
    user.purse = purse.clone();
    save(state, storage);
    Response::ok(&purse)
}

/// Set a character's numbers. The DM may edit anyone's, a player only their own.
fn set_stats<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    user_id: u32,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    if !ctx.is_dm && ctx.id != user_id {
        return Response::forbidden("you can only edit your own stats");
    }
    let mut stats: Stats = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    stats.class = stats.class.trim().chars().take(60).collect();
    for score in &mut stats.abilities {
        *score = (*score).clamp(1, 30);
    }
    let game = state.game.as_mut().unwrap();
    let Some(user) = game.users.iter_mut().find(|u| u.id == user_id && !u.is_dm) else {
        return Response::not_found();
    };
    user.stats = Some(stats.clone());
    save(state, storage);
    Response::ok(&stats)
}

/// Keep the queue short — RAM is scarce on the device.
const MAX_PROMPTS: usize = 20;

/// The DM lines up a roll call for the shared screen, or shows it immediately.
fn add_prompt<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let body: PromptReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let title: String = body.title.trim().chars().take(100).collect();
    if title.is_empty() {
        return Response::bad_request("say what the players should do");
    }
    let players = &state.game().unwrap().users;
    if body.ability.is_some_and(|a| a > 5)
        || body
            .targets
            .iter()
            .any(|t| !players.iter().any(|u| u.id == *t && !u.is_dm))
    {
        return Response::bad_request("unknown ability or player");
    }
    if state.game().unwrap().prompts.len() >= MAX_PROMPTS {
        return Response::conflict("the queue is full; clear some first");
    }
    let prompt = Prompt {
        id: state.next_prompt_id(),
        title,
        note: body.note.trim().chars().take(200).collect(),
        ability: body.ability,
        dc: body.dc,
        targets: body.targets,
        live: body.live,
    };
    let prompts = &mut state.game.as_mut().unwrap().prompts;
    if prompt.live {
        prompts.iter_mut().for_each(|p| p.live = false);
    }
    prompts.push(prompt.clone());
    save(state, storage);
    Response::json(201, &prompt)
}

/// Put a queued prompt on screen. One already there goes back to the queue.
fn show_prompt<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let prompts = &mut state.game.as_mut().unwrap().prompts;
    if !prompts.iter().any(|p| p.id == id) {
        return Response::not_found();
    }
    prompts.iter_mut().for_each(|p| p.live = p.id == id);
    save(state, storage);
    Response::no_content()
}

/// Finish with a prompt: takes it off the screen and out of the queue.
fn delete_prompt<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let prompts = &mut state.game.as_mut().unwrap().prompts;
    let before = prompts.len();
    prompts.retain(|p| p.id != id);
    if prompts.len() == before {
        return Response::not_found();
    }
    save(state, storage);
    Response::no_content()
}

fn list_maps(req: &Request, state: &AppState) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    match state.game().and_then(|g| g.view_for(ctx.id)) {
        Some(view) => Response::ok(&view.maps),
        None => Response::not_found(),
    }
}

fn get_map(req: &Request, state: &AppState, map_id: u32) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let Some(game) = state.game() else {
        return Response::not_found();
    };
    let Some(map) = game.maps.iter().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    let visible = map.revealed_all || ctx.is_dm || map.visible_to.contains(&ctx.id);
    if !visible {
        return Response::forbidden("you can't see this map");
    }
    Response::file(map.content_type(), map.stored_path())
}

fn set_map_acl<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let body: SetAclReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let game = state.game.as_mut().unwrap();
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    map.visible_to = body.visible_to;
    map.revealed_all = body.revealed_all;
    save(state, storage);
    Response::no_content()
}

/// Upper bound on a fog grid's dimensions. Bits are stored packed (8 per byte),
/// so 200×200 caps one mask at 5 KB — safe for the device's limited RAM.
const MAX_FOG_DIM: u16 = 200;

fn set_map_fog<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let body: SetFogReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    // Validate before mutating so a bad request can't wedge the map.
    let fog = if body.enabled {
        if body.w == 0 || body.h == 0 || body.w > MAX_FOG_DIM || body.h > MAX_FOG_DIM {
            return Response::bad_request("invalid fog dimensions");
        }
        // The client sends standard base64 of ceil(w*h/8) packed bytes. Reject
        // anything longer than that so a malformed blob can't exhaust RAM.
        let cells = body.w as usize * body.h as usize;
        let bytes = cells.div_ceil(8);
        let max_b64 = bytes.div_ceil(3) * 4;
        if body.bits.len() > max_b64 {
            return Response::bad_request("fog mask too large");
        }
        Some(FogMask {
            w: body.w,
            h: body.h,
            bits: body.bits,
        })
    } else {
        None
    };
    let game = state.game.as_mut().unwrap();
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    map.fog = fog;
    save(state, storage);
    Response::no_content()
}

// --------------------------------------------------------------------------
// Map tokens: player pins + DM enemies
// --------------------------------------------------------------------------

/// Authenticate, then require the caller is the DM or the owner of `user_id`.
/// Players may only touch their own pin; the DM may touch anyone's.
fn require_dm_or_self(
    state: &AppState,
    token: Option<&str>,
    user_id: u32,
) -> Result<AuthCtx, Response> {
    let ctx = authenticate(state, token)?;
    if !ctx.is_dm && ctx.id != user_id {
        return Err(Response::forbidden("you can only move your own pin"));
    }
    Ok(ctx)
}

/// Clamp a coordinate to the valid per-mille range (0..=1000).
fn clamp_permille(v: u16) -> u16 {
    v.min(1000)
}

/// Reduce a free-text token label to a short, safe display string.
fn clean_label(s: &str) -> String {
    s.trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(24)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Whether `ctx` is allowed to see this map (mirrors `Map::visible_to_user`,
/// working from an [`AuthCtx`] rather than a `&User`).
fn ctx_can_see(ctx: &AuthCtx, map: &crate::model::Map) -> bool {
    ctx.is_dm || map.revealed_all || map.visible_to.contains(&ctx.id)
}

/// Move (or first place) a party member's pin at a committed spot. Placing a pin
/// clears any pending proposal for it. The DM may move anyone's pin; a player
/// only their own, and only on a map they can see.
fn move_pin<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S, map_id: u32) -> Response {
    let body: MovePinReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let ctx = match require_dm_or_self(state, req.token, body.user_id) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let x = clamp_permille(body.x);
    let y = clamp_permille(body.y);
    let game = state.game.as_mut().unwrap();
    // The pin's owner must be a real member of the table. The DM may also place
    // players who never joined from a device of their own (a shared-screen table).
    if !game
        .users
        .iter()
        .any(|u| u.id == body.user_id && (u.joined || ctx.is_dm))
    {
        return Response::not_found();
    }
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    if !ctx_can_see(&ctx, map) {
        return Response::forbidden("you can't see this map");
    }
    match map.pins.iter_mut().find(|p| p.user_id == body.user_id) {
        Some(pin) => {
            pin.x = x;
            pin.y = y;
            pin.proposed = None;
        }
        None => map.pins.push(Pin {
            user_id: body.user_id,
            x,
            y,
            proposed: None,
        }),
    }
    save(state, storage);
    Response::no_content()
}

/// Float a tentative next spot for a pin the caller owns (or, for the DM, any
/// pin). The pin must already be placed.
fn propose_pin<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
    user_id: u32,
) -> Response {
    let body: PointReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let ctx = match require_dm_or_self(state, req.token, user_id) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let x = clamp_permille(body.x);
    let y = clamp_permille(body.y);
    let game = state.game.as_mut().unwrap();
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    if !ctx_can_see(&ctx, map) {
        return Response::forbidden("you can't see this map");
    }
    let Some(pin) = map.pins.iter_mut().find(|p| p.user_id == user_id) else {
        return Response::bad_request("place your pin before proposing a move");
    };
    pin.proposed = Some(Point { x, y });
    save(state, storage);
    Response::no_content()
}

/// Clear a pin's pending proposal without moving it. Idempotent.
fn clear_proposal<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
    user_id: u32,
) -> Response {
    if let Err(e) = require_dm_or_self(state, req.token, user_id) {
        return e;
    }
    let Some(game) = state.game.as_mut() else {
        return Response::not_found();
    };
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    if let Some(pin) = map.pins.iter_mut().find(|p| p.user_id == user_id) {
        pin.proposed = None;
    }
    save(state, storage);
    Response::no_content()
}

/// Remove a pin from a map entirely. DM or the pin's owner. Idempotent.
fn clear_pin<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
    user_id: u32,
) -> Response {
    if let Err(e) = require_dm_or_self(state, req.token, user_id) {
        return e;
    }
    let Some(game) = state.game.as_mut() else {
        return Response::not_found();
    };
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    map.pins.retain(|p| p.user_id != user_id);
    save(state, storage);
    Response::no_content()
}

/// DM places a new enemy token on a map. Returns the created enemy.
fn create_enemy<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let body: EnemyReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let label = clean_label(&body.label);
    let x = clamp_permille(body.x);
    let y = clamp_permille(body.y);
    let id = state.next_enemy_id();
    let game = state.game.as_mut().unwrap();
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    // New enemies start hidden unless the DM asks otherwise, so they can be
    // positioned before the party sees them.
    let enemy = Enemy {
        id,
        label,
        x,
        y,
        hidden: body.hidden.unwrap_or(true),
    };
    map.enemies.push(enemy.clone());
    save(state, storage);
    Response::json(201, &enemy)
}

/// DM moves (and optionally relabels) an enemy token. A blank label leaves the
/// existing one unchanged.
fn move_enemy<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
    enemy_id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let body: EnemyReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let x = clamp_permille(body.x);
    let y = clamp_permille(body.y);
    let new_label = clean_label(&body.label);
    let game = state.game.as_mut().unwrap();
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    let Some(enemy) = map.enemies.iter_mut().find(|e| e.id == enemy_id) else {
        return Response::not_found();
    };
    enemy.x = x;
    enemy.y = y;
    if !new_label.is_empty() {
        enemy.label = new_label;
    }
    if let Some(hidden) = body.hidden {
        enemy.hidden = hidden;
    }
    let updated = enemy.clone();
    save(state, storage);
    Response::ok(&updated)
}

/// DM removes an enemy token from a map.
fn delete_enemy<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
    enemy_id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let game = state.game.as_mut().unwrap();
    let Some(map) = game.maps.iter_mut().find(|m| m.id == map_id) else {
        return Response::not_found();
    };
    let before = map.enemies.len();
    map.enemies.retain(|e| e.id != enemy_id);
    if map.enemies.len() == before {
        return Response::not_found();
    }
    save(state, storage);
    Response::no_content()
}

fn add_quote<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: AddQuoteReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    if body.text.trim().is_empty() {
        return Response::bad_request("quote text is required");
    }
    let id = state.next_quote_id();
    let game = state.game.as_mut().unwrap();
    let quote = Quote {
        id,
        text: body.text.trim().to_string(),
        said_by: body.said_by.trim().to_string(),
        posted_by: ctx.name.clone(),
        posted_by_id: ctx.id,
    };
    game.quotes.push(quote.clone());
    // Keep the thread bounded — RAM is scarce on the device.
    const MAX_QUOTES: usize = 200;
    if game.quotes.len() > MAX_QUOTES {
        let excess = game.quotes.len() - MAX_QUOTES;
        game.quotes.drain(0..excess);
    }
    save(state, storage);
    Response::json(201, &quote)
}

fn delete_quote<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    quote_id: u32,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let game = match state.game.as_mut() {
        Some(g) => g,
        None => return Response::not_found(),
    };
    let Some(pos) = game.quotes.iter().position(|q| q.id == quote_id) else {
        return Response::not_found();
    };
    // Only the poster or the DM may remove a quote.
    if !ctx.is_dm && game.quotes[pos].posted_by_id != ctx.id {
        return Response::forbidden("only the poster or DM can delete this quote");
    }
    game.quotes.remove(pos);
    save(state, storage);
    Response::no_content()
}

fn add_contact<S: Storage>(req: &Request, state: &mut AppState, storage: &mut S) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let body: ContactReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    if body.name.trim().is_empty() {
        return Response::bad_request("name is required");
    }
    let id = state.next_contact_id();
    let game = state.game.as_mut().unwrap();
    let contact = Contact {
        id,
        name: body.name.trim().to_string(),
        notes: body.notes.trim().to_string(),
        added_by: ctx.name.clone(),
        added_by_id: ctx.id,
    };
    game.contacts.push(contact.clone());
    const MAX_CONTACTS: usize = 200;
    if game.contacts.len() > MAX_CONTACTS {
        let excess = game.contacts.len() - MAX_CONTACTS;
        game.contacts.drain(0..excess);
    }
    save(state, storage);
    Response::json(201, &contact)
}

/// Update a contact's name and/or notes. The directory is shared, so anyone at
/// the table may edit it.
fn update_contact<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    contact_id: u32,
) -> Response {
    if let Err(e) = authenticate(state, req.token) {
        return e;
    }
    let body: ContactReq = match req.body_json() {
        Ok(b) => b,
        Err(e) => return e,
    };
    let game = match state.game.as_mut() {
        Some(g) => g,
        None => return Response::not_found(),
    };
    let Some(contact) = game.contacts.iter_mut().find(|c| c.id == contact_id) else {
        return Response::not_found();
    };
    if !body.name.trim().is_empty() {
        contact.name = body.name.trim().to_string();
    }
    contact.notes = body.notes.trim().to_string();
    let updated = contact.clone();
    save(state, storage);
    Response::ok(&updated)
}

fn delete_contact<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    contact_id: u32,
) -> Response {
    let ctx = match authenticate(state, req.token) {
        Ok(c) => c,
        Err(e) => return e,
    };
    let game = match state.game.as_mut() {
        Some(g) => g,
        None => return Response::not_found(),
    };
    let Some(pos) = game.contacts.iter().position(|c| c.id == contact_id) else {
        return Response::not_found();
    };
    if !ctx.is_dm && game.contacts[pos].added_by_id != ctx.id {
        return Response::forbidden("only the person who added this contact or the DM can delete it");
    }
    game.contacts.remove(pos);
    save(state, storage);
    Response::no_content()
}

fn delete_map<S: Storage>(
    req: &Request,
    state: &mut AppState,
    storage: &mut S,
    map_id: u32,
) -> Response {
    if let Err(e) = require_dm(state, req.token) {
        return e;
    }
    let game = state.game.as_mut().unwrap();
    let Some(pos) = game.maps.iter().position(|m| m.id == map_id) else {
        return Response::not_found();
    };
    let map = game.maps.remove(pos);
    let _ = storage.remove(&map.stored_path());
    save(state, storage);
    Response::no_content()
}

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

/// Snapshot the game state to the SD card. Best-effort: the authoritative copy
/// lives in RAM, so a failed write doesn't fail the request (it just risks
/// losing state across a reboot, which we can't do better about here).
pub fn save<S: Storage>(state: &AppState, storage: &mut S) {
    if let Ok(json) = serde_json::to_vec(state) {
        let _ = storage.write(crate::STATE_PATH, &json);
    }
}

fn non_empty(s: &str, default: &str) -> String {
    let t = s.trim();
    if t.is_empty() {
        default.to_string()
    } else {
        t.to_string()
    }
}

/// If `path` is `prefix` followed by a bare `u32`, parse and return it.
fn path_param(path: &str, prefix: &str) -> Option<u32> {
    path.strip_prefix(prefix)?.parse().ok()
}

/// Join a directory and a bare file name into a full storage path, e.g.
/// `("/maps", "a.png") -> "/maps/a.png"`.
fn join_path(dir: &str, name: &str) -> String {
    let mut p = String::from(dir);
    p.push('/');
    p.push_str(name);
    p
}
