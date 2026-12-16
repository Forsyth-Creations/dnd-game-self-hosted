//! The in-memory game model and the JSON views returned to clients.
//!
//! One [`AppState`] holds at most one active [`Game`] (a single device runs one
//! table at a time). It is snapshotted to `state.json` on the SD card so a reboot
//! doesn't lose the session. Clients never receive the raw model — they get
//! role-filtered [`StateView`]s so players can't see each other's tokens, hidden
//! maps, or the DM's private data.

use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};

use crate::dice::DiceRoll;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppState {
    pub game: Option<Game>,
    #[serde(default)]
    counters: Counters,
    /// Index of ended games kept for browsing from the home screen. The full
    /// contents live in a per-archive file on storage (see `ARCHIVE_DIR`); only
    /// this lightweight index stays in RAM.
    #[serde(default)]
    pub archives: Vec<ArchiveMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct Counters {
    user: u32,
    map: u32,
    item: u32,
    log: u32,
    #[serde(default)]
    bag: u32,
    #[serde(default)]
    quote: u32,
    #[serde(default)]
    contact: u32,
    #[serde(default)]
    archive: u32,
    #[serde(default)]
    enemy: u32,
    #[serde(default)]
    prompt: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Game {
    pub name: String,
    pub users: Vec<User>,
    pub maps: Vec<Map>,
    pub log: Vec<LogEntry>,
    /// Memorable lines the party wants to remember — a shared thread anyone can
    /// post to. Everyone (DM and players) can read them.
    #[serde(default)]
    pub quotes: Vec<Quote>,
    /// A shared directory of people the party has met, with notes anyone can
    /// add to or edit.
    #[serde(default)]
    pub contacts: Vec<Contact>,
    /// The current scene/mood the DM has set (e.g. `"battle"`, `"trade"`,
    /// `"explore"`). Drives a table-wide theme on every player's screen. Empty
    /// means the default parchment theme.
    #[serde(default)]
    pub scene: String,
    /// Roll calls the DM has lined up for the shared screen, oldest first.
    #[serde(default)]
    pub prompts: Vec<Prompt>,
}

/// A pop-up the DM puts on the shared screen, e.g. "Make a Stealth check". The
/// rules text is composed by the client; the core only stores and filters it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Prompt {
    pub id: u32,
    pub title: String,
    #[serde(default)]
    pub note: String,
    /// Index into [`Stats::abilities`] of the ability being rolled, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ability: Option<u8>,
    /// Difficulty class. For the DM's eyes only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dc: Option<u8>,
    /// Who has to roll; empty means everyone.
    #[serde(default)]
    pub targets: Vec<u32>,
    /// On screen now. At most one prompt is live; the rest are queued.
    #[serde(default)]
    pub live: bool,
}

/// A character's numbers, shown to the whole table.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Stats {
    /// Free text, e.g. `"Elf Ranger"`.
    #[serde(default)]
    pub class: String,
    #[serde(default)]
    pub level: u8,
    #[serde(default)]
    pub hp: u16,
    #[serde(default)]
    pub hp_max: u16,
    #[serde(default)]
    pub ac: u8,
    /// Scores in the usual order: STR, DEX, CON, INT, WIS, CHA.
    pub abilities: [u8; 6],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct User {
    pub id: u32,
    pub name: String,
    pub is_dm: bool,
    /// Bearer token; never sent to anyone but this user.
    pub token: String,
    /// Present until the player redeems it; `None` for the DM and joined players.
    pub join_code: Option<String>,
    pub joined: bool,
    /// The player's bags of holding — they can keep as many as they like.
    #[serde(default)]
    pub bags: Vec<Bag>,
    /// The player's coin purse.
    #[serde(default)]
    pub purse: Purse,
    /// The character's numbers; `None` until someone fills them in.
    #[serde(default)]
    pub stats: Option<Stats>,
}

/// One named container holding items. A player may own several.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bag {
    pub id: u32,
    pub name: String,
    #[serde(default)]
    pub items: Vec<BagItem>,
}

/// A coin purse in the standard D&D denominations.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Purse {
    #[serde(default)]
    pub pp: u32,
    #[serde(default)]
    pub gp: u32,
    #[serde(default)]
    pub sp: u32,
    #[serde(default)]
    pub cp: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Map {
    pub id: u32,
    pub name: String,
    /// File extension without the dot, e.g. `"png"`. Determines content type.
    pub ext: String,
    pub size: u64,
    /// User ids explicitly allowed to view (the DM can always view).
    pub visible_to: Vec<u32>,
    /// If true, every joined player may view regardless of `visible_to`.
    pub revealed_all: bool,
    /// Optional fog-of-war: when present, only the painted-in area of the image
    /// is shown to players; the rest is covered. `None` means the whole image is
    /// visible to anyone the ACL above lets in.
    #[serde(default)]
    pub fog: Option<FogMask>,
    /// Where each party member is standing on this map. Shared with everyone who
    /// can see the map. At most one pin per user (keyed by `user_id`).
    #[serde(default)]
    pub pins: Vec<Pin>,
    /// DM-placed enemy/NPC tokens on this map. Only the DM creates, moves, and
    /// removes them; everyone who can see the map sees them.
    #[serde(default)]
    pub enemies: Vec<Enemy>,
}

/// A DM-controlled token on a map — a monster, NPC, or hazard. Unlike a player
/// [`Pin`] it has no owner and no proposal: only the DM moves it. Position is in
/// per-mille of the image (0..=1000), like a pin.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Enemy {
    pub id: u32,
    /// Short display label, e.g. `"Goblin"` or `"Boss"`.
    #[serde(default)]
    pub label: String,
    pub x: u16,
    pub y: u16,
    /// Hidden from players until the DM reveals it (like a map's ACL). New
    /// enemies start hidden so the DM can position them before the party sees.
    /// The DM always sees every enemy regardless.
    #[serde(default = "default_true")]
    pub hidden: bool,
}

fn default_true() -> bool {
    true
}

/// A player's marker on a map: where they are now, plus an optional "might move
/// here next" spot they've floated for the table to see.
///
/// Positions are stored in per-mille of the image (x and y each 0..=1000) rather
/// than pixels, so a marker lands in the same spot regardless of the display
/// size — and it keeps the model integer-only, avoiding float serialization on
/// the no_std firmware.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pin {
    /// Whose marker this is.
    pub user_id: u32,
    /// Committed position, per-mille of image width/height (0..=1000).
    pub x: u16,
    pub y: u16,
    /// A tentative next position the owner has proposed, shown as a ghost marker
    /// until it's committed (which clears it) or cleared.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposed: Option<Point>,
}

/// A per-mille point on a map (see [`Pin`]).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Point {
    pub x: u16,
    pub y: u16,
}

/// A low-resolution fog-of-war mask for one map, shared by all players.
///
/// The DM paints the revealed area with a brush in the browser; the client
/// rasterizes it to a `w × h` grid of bits (1 = revealed, 0 = hidden), packs
/// them row-major LSB-first, and base64-encodes the result into `bits`. The
/// core treats `bits` as an **opaque blob** — it only stores and forwards it,
/// never decodes it — so no base64 dependency is pulled into the no_std
/// firmware. Dimensions are bounded on write to protect the ESP32's scarce RAM.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FogMask {
    pub w: u16,
    pub h: u16,
    pub bits: String,
}

/// A single entry in the shared quotes thread.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Quote {
    pub id: u32,
    /// The memorable line itself.
    pub text: String,
    /// Who is credited with saying it (free text; may be empty).
    #[serde(default)]
    pub said_by: String,
    /// Display name of the player who posted it.
    pub posted_by: String,
    /// User id of the poster, so they (or the DM) may delete it later.
    pub posted_by_id: u32,
}

/// A person the party has met — a shared address book of NPCs and allies.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Contact {
    pub id: u32,
    pub name: String,
    /// Shared notes; anyone at the table can extend or edit them.
    #[serde(default)]
    pub notes: String,
    /// Display name of whoever first added the contact.
    pub added_by: String,
    /// User id of that person, so they (or the DM) may delete it later.
    pub added_by_id: u32,
}

/// Lightweight home-screen index entry for an ended game.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveMeta {
    pub id: u32,
    pub name: String,
}

/// The keepsake contents of an ended game, stored to disk so quotes, contacts,
/// and the party roster survive after the table wraps up. Map images are not
/// archived (they're deleted with the game to reclaim space).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchivedGame {
    pub name: String,
    pub players: Vec<ArchivedPlayer>,
    pub quotes: Vec<Quote>,
    pub contacts: Vec<Contact>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchivedPlayer {
    pub name: String,
    #[serde(default)]
    pub bags: Vec<Bag>,
    #[serde(default)]
    pub purse: Purse,
    #[serde(default)]
    pub stats: Option<Stats>,
}

impl Map {
    pub fn stored_path(&self) -> String {
        let mut p = crate::MAPS_DIR.to_string();
        p.push('/');
        p.push_str(&self.id.to_string());
        p.push('.');
        p.push_str(&self.ext);
        p
    }

    pub fn content_type(&self) -> &'static str {
        match self.ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "svg" => "image/svg+xml",
            _ => "application/octet-stream",
        }
    }

    pub fn visible_to_user(&self, user: &User) -> bool {
        user.is_dm || self.revealed_all || self.visible_to.contains(&user.id)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagItem {
    pub id: u32,
    pub name: String,
    pub qty: u32,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    pub id: u32,
    /// Display name of the actor.
    pub who: String,
    /// e.g. `"roll"`, `"join"`, `"map"`.
    pub kind: String,
    pub detail: String,
    /// Roll breakdown when `kind == "roll"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roll: Option<DiceRoll>,
}

impl AppState {
    pub fn new() -> Self {
        Self::default()
    }

    // --- lookup helpers -------------------------------------------------

    pub fn game(&self) -> Option<&Game> {
        self.game.as_ref()
    }

    /// Find the user owning `token`, if a game is running and the user has joined
    /// (the DM counts as joined). Pending players (with an unredeemed join code)
    /// are not authenticated yet.
    pub fn user_by_token(&self, token: &str) -> Option<&User> {
        self.game
            .as_ref()?
            .users
            .iter()
            .find(|u| u.joined && u.token == token)
    }

    pub fn user_by_token_mut(&mut self, token: &str) -> Option<&mut User> {
        self.game
            .as_mut()?
            .users
            .iter_mut()
            .find(|u| u.joined && u.token == token)
    }

    pub fn user_index_by_token(&self, token: &str) -> Option<usize> {
        self.game
            .as_ref()?
            .users
            .iter()
            .position(|u| u.joined && u.token == token)
    }

    // --- mutation helpers ----------------------------------------------

    /// Start a new game with a DM. Returns the DM's token.
    pub fn start_game(&mut self, game_name: &str, dm_name: &str, token: String) -> String {
        self.counters = Counters::default();
        let dm = User {
            id: self.next_user_id(),
            name: dm_name.to_string(),
            is_dm: true,
            token: token.clone(),
            join_code: None,
            joined: true,
            bags: Vec::new(),
            purse: Purse::default(),
            stats: None,
        };
        self.game = Some(Game {
            name: game_name.to_string(),
            users: alloc::vec![dm],
            maps: Vec::new(),
            log: Vec::new(),
            quotes: Vec::new(),
            contacts: Vec::new(),
            scene: String::new(),
            prompts: Vec::new(),
        });
        token
    }

    pub fn next_user_id(&mut self) -> u32 {
        self.counters.user += 1;
        self.counters.user
    }
    pub fn next_map_id(&mut self) -> u32 {
        self.counters.map += 1;
        self.counters.map
    }
    pub fn next_item_id(&mut self) -> u32 {
        self.counters.item += 1;
        self.counters.item
    }
    pub fn next_bag_id(&mut self) -> u32 {
        self.counters.bag += 1;
        self.counters.bag
    }
    pub fn next_quote_id(&mut self) -> u32 {
        self.counters.quote += 1;
        self.counters.quote
    }
    pub fn next_contact_id(&mut self) -> u32 {
        self.counters.contact += 1;
        self.counters.contact
    }
    pub fn next_archive_id(&mut self) -> u32 {
        self.counters.archive += 1;
        self.counters.archive
    }
    pub fn next_enemy_id(&mut self) -> u32 {
        self.counters.enemy += 1;
        self.counters.enemy
    }
    pub fn next_prompt_id(&mut self) -> u32 {
        self.counters.prompt += 1;
        self.counters.prompt
    }

    pub fn push_log(&mut self, who: &str, kind: &str, detail: String, roll: Option<DiceRoll>) {
        self.counters.log += 1;
        let id = self.counters.log;
        if let Some(game) = self.game.as_mut() {
            game.log.push(LogEntry {
                id,
                who: who.to_string(),
                kind: kind.to_string(),
                detail,
                roll,
            });
            // Keep the log bounded — RAM is scarce on the device.
            const MAX_LOG: usize = 100;
            if game.log.len() > MAX_LOG {
                let excess = game.log.len() - MAX_LOG;
                game.log.drain(0..excess);
            }
        }
    }
}

// --------------------------------------------------------------------------
// Role-filtered views returned to clients.
// --------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct StateView {
    pub game_name: String,
    /// The requesting user's own info.
    pub me: UserView,
    /// All players (DM sees join codes; players see just names/status).
    pub players: Vec<PlayerView>,
    /// Maps the requester is allowed to see.
    pub maps: Vec<MapView>,
    /// Recent shared events (rolls, joins).
    pub log: Vec<LogEntry>,
    /// The shared quotes thread — visible to everyone at the table.
    pub quotes: Vec<Quote>,
    /// The shared contacts directory — visible to everyone at the table.
    pub contacts: Vec<Contact>,
    /// The DM's current scene/mood, themed table-wide on every screen.
    #[serde(default)]
    pub scene: String,
    /// The DM sees the whole queue; players only the live one, without its DC.
    pub prompts: Vec<Prompt>,
}

#[derive(Debug, Serialize)]
pub struct UserView {
    pub id: u32,
    pub name: String,
    pub is_dm: bool,
    pub bags: Vec<Bag>,
    pub purse: Purse,
}

#[derive(Debug, Serialize)]
pub struct PlayerView {
    pub id: u32,
    pub name: String,
    pub is_dm: bool,
    pub joined: bool,
    /// Only populated for the DM, and only for players who haven't joined yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub join_code: Option<String>,
    /// This player's bags of holding — shared so the whole party can see each
    /// other's inventory.
    pub bags: Vec<Bag>,
    /// This player's coin purse, likewise shared with the party.
    pub purse: Purse,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<Stats>,
}

#[derive(Debug, Serialize)]
pub struct MapView {
    pub id: u32,
    pub name: String,
    /// URL the client can GET to stream the image.
    pub url: String,
    pub revealed_all: bool,
    /// Only populated for the DM: who can currently see this map.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visible_to: Option<Vec<u32>>,
    /// Fog-of-war mask, if the DM has hidden part of the map. Sent to everyone
    /// who can see the map: players render it as opaque fog, the DM as a
    /// translucent shade over what's currently hidden.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fog: Option<FogMask>,
    /// Party position markers on this map, shared with everyone who can see it.
    pub pins: Vec<Pin>,
    /// DM-placed enemy/NPC tokens on this map, shared with everyone who sees it.
    pub enemies: Vec<Enemy>,
}

impl Game {
    /// Snapshot the keepsake parts of this game for the archive.
    pub fn to_archive(&self) -> ArchivedGame {
        ArchivedGame {
            name: self.name.clone(),
            players: self
                .users
                .iter()
                .filter(|u| !u.is_dm)
                .map(|u| ArchivedPlayer {
                    name: u.name.clone(),
                    bags: u.bags.clone(),
                    purse: u.purse.clone(),
                    stats: u.stats.clone(),
                })
                .collect(),
            quotes: self.quotes.clone(),
            contacts: self.contacts.clone(),
        }
    }

    /// Build the view for the user identified by `viewer_id`.
    pub fn view_for(&self, viewer_id: u32) -> Option<StateView> {
        let me = self.users.iter().find(|u| u.id == viewer_id)?;
        let is_dm = me.is_dm;

        let players = self
            .users
            .iter()
            .map(|u| PlayerView {
                id: u.id,
                name: u.name.clone(),
                is_dm: u.is_dm,
                joined: u.joined,
                join_code: if is_dm && !u.joined {
                    u.join_code.clone()
                } else {
                    None
                },
                bags: u.bags.clone(),
                purse: u.purse.clone(),
                stats: u.stats.clone(),
            })
            .collect();

        let maps = self
            .maps
            .iter()
            .filter(|m| m.visible_to_user(me))
            .map(|m| MapView {
                id: m.id,
                name: m.name.clone(),
                url: {
                    let mut u = "/api/maps/".to_string();
                    u.push_str(&m.id.to_string());
                    u
                },
                revealed_all: m.revealed_all,
                visible_to: if is_dm {
                    Some(m.visible_to.clone())
                } else {
                    None
                },
                fog: m.fog.clone(),
                pins: m.pins.clone(),
                // The DM sees every enemy; players see only revealed ones.
                enemies: m
                    .enemies
                    .iter()
                    .filter(|e| is_dm || !e.hidden)
                    .cloned()
                    .collect(),
            })
            .collect();

        Some(StateView {
            game_name: self.name.clone(),
            me: UserView {
                id: me.id,
                name: me.name.clone(),
                is_dm: me.is_dm,
                bags: me.bags.clone(),
                purse: me.purse.clone(),
            },
            players,
            maps,
            log: self.log.clone(),
            quotes: self.quotes.clone(),
            contacts: self.contacts.clone(),
            scene: self.scene.clone(),
            prompts: self
                .prompts
                .iter()
                .filter(|p| is_dm || p.live)
                .cloned()
                .map(|mut p| {
                    if !is_dm {
                        p.dc = None;
                    }
                    p
                })
                .collect(),
        })
    }
}
