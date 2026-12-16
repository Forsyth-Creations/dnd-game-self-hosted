//! Integration tests for the shared router/game logic — the code that runs
//! identically on the host and the ESP32. Uses an in-memory [`MemStorage`] so
//! the full request→response behavior (auth, ACL, persistence) is exercised
//! without any hardware or filesystem.

use std::collections::BTreeMap;

use dnd_core::http::{Method, Request, Response, ResponseBody};
use dnd_core::{maps, router, AppState, Rng, Storage};
use serde_json::Value;

// --- in-memory storage ----------------------------------------------------

#[derive(Default)]
struct MemStorage {
    files: BTreeMap<String, Vec<u8>>,
    /// Simulated card capacity for the storage-info route; `None` = no card.
    capacity: Option<u64>,
}

impl Storage for MemStorage {
    type Error = ();
    fn read(&mut self, path: &str) -> Result<Vec<u8>, ()> {
        self.files.get(path).cloned().ok_or(())
    }
    fn write(&mut self, path: &str, data: &[u8]) -> Result<(), ()> {
        self.files.insert(path.to_string(), data.to_vec());
        Ok(())
    }
    fn exists(&mut self, path: &str) -> bool {
        self.files.contains_key(path)
    }
    fn remove(&mut self, path: &str) -> Result<(), ()> {
        self.files.remove(path);
        Ok(())
    }
    fn list(&mut self, dir: &str) -> Result<Vec<String>, ()> {
        let prefix = format!("{}/", dir.trim_end_matches('/'));
        Ok(self
            .files
            .keys()
            .filter_map(|k| k.strip_prefix(&prefix).map(|s| s.to_string()))
            .collect())
    }
    fn size(&mut self, path: &str) -> Result<u64, ()> {
        self.files.get(path).map(|v| v.len() as u64).ok_or(())
    }
    fn capacity_bytes(&mut self) -> Option<u64> {
        self.capacity
    }
}

// --- harness --------------------------------------------------------------

struct H {
    state: AppState,
    storage: MemStorage,
    rng: Rng,
}

impl H {
    fn new() -> Self {
        H {
            state: AppState::new(),
            storage: MemStorage::default(),
            rng: Rng::new(0xC0FFEE),
        }
    }

    fn call(&mut self, method: Method, path: &str, token: Option<&str>, body: &str) -> Response {
        let req = Request {
            method,
            path,
            token,
            body: body.as_bytes(),
        };
        router::handle(&req, &mut self.state, &mut self.storage, &mut self.rng)
    }

    /// Convenience: start a game and return the DM token.
    fn start(&mut self) -> String {
        let r = self.call(Method::Post, "/api/game", None, r#"{"game_name":"G","dm_name":"DM"}"#);
        assert_eq!(r.status, 201);
        field(&r, "token")
    }

    /// Add a player as DM, redeem the code, return the player token.
    fn add_and_join(&mut self, dm: &str, name: &str) -> String {
        let r = self.call(Method::Post, "/api/game/users", Some(dm), &format!(r#"{{"name":"{name}"}}"#));
        assert_eq!(r.status, 201, "add user: {}", text(&r));
        let code = field(&r, "join_code");
        let r = self.call(Method::Post, "/api/join", None, &format!(r#"{{"code":"{code}"}}"#));
        assert_eq!(r.status, 200, "join: {}", text(&r));
        field(&r, "token")
    }
}

fn text(r: &Response) -> String {
    match &r.body {
        ResponseBody::Json(s) | ResponseBody::Text(s) => s.clone(),
        ResponseBody::Empty => String::new(),
        _ => panic!("non-text body"),
    }
}
fn json(r: &Response) -> Value {
    serde_json::from_str(&text(r)).expect("json body")
}
fn field(r: &Response, key: &str) -> String {
    json(r)[key].as_str().expect("string field").to_string()
}

// --- tests ----------------------------------------------------------------

#[test]
fn game_lifecycle_and_conflict() {
    let mut h = H::new();
    let dm = h.start();
    assert!(!dm.is_empty());
    // A second game while one is running is a conflict.
    let r = h.call(Method::Post, "/api/game", None, "{}");
    assert_eq!(r.status, 409);
    // DM can end the game; afterwards state is gone.
    let r = h.call(Method::Delete, "/api/game", Some(&dm), "");
    assert_eq!(r.status, 204);
    let r = h.call(Method::Get, "/api/state", Some(&dm), "");
    assert_eq!(r.status, 401); // token no longer valid
}

#[test]
fn auth_is_enforced() {
    let mut h = H::new();
    let dm = h.start();
    // No token -> 401.
    assert_eq!(h.call(Method::Get, "/api/state", None, "").status, 401);
    // Player token cannot do DM-only actions -> 403.
    let player = h.add_and_join(&dm, "Alice");
    let r = h.call(Method::Post, "/api/game/users", Some(&player), r#"{"name":"X"}"#);
    assert_eq!(r.status, 403);
}

#[test]
fn join_codes_are_single_use() {
    let mut h = H::new();
    let dm = h.start();
    let r = h.call(Method::Post, "/api/game/users", Some(&dm), r#"{"name":"Bob"}"#);
    let code = field(&r, "join_code");
    assert_eq!(h.call(Method::Post, "/api/join", None, &format!(r#"{{"code":"{code}"}}"#)).status, 200);
    // Reusing the code fails (already redeemed).
    assert_eq!(h.call(Method::Post, "/api/join", None, &format!(r#"{{"code":"{code}"}}"#)).status, 403);
    // A bogus code fails too.
    assert_eq!(h.call(Method::Post, "/api/join", None, r#"{"code":"ZZZZZZ"}"#).status, 403);
}

#[test]
fn dice_rolls_are_bounded_and_validated() {
    let mut h = H::new();
    let dm = h.start();
    let player = h.add_and_join(&dm, "Alice");
    let r = h.call(Method::Post, "/api/dice", Some(&player), r#"{"expr":"2d20+5"}"#);
    assert_eq!(r.status, 200);
    let v = json(&r);
    let total = v["total"].as_i64().unwrap();
    assert!((7..=45).contains(&total), "2d20+5 total {total} out of range");
    assert_eq!(v["rolls"].as_array().unwrap().len(), 2);
    // Bad expression -> 400. Unauthenticated -> 401.
    assert_eq!(h.call(Method::Post, "/api/dice", Some(&player), r#"{"expr":"nonsense"}"#).status, 400);
    assert_eq!(h.call(Method::Post, "/api/dice", None, r#"{"expr":"d20"}"#).status, 401);
}

/// The id of a player's first (starter) bag, read from their state view.
fn first_bag(h: &mut H, token: &str) -> u64 {
    json(&h.call(Method::Get, "/api/state", Some(token), ""))["me"]["bags"][0]["id"]
        .as_u64()
        .unwrap()
}

#[test]
fn bag_crud() {
    let mut h = H::new();
    let dm = h.start();
    let player = h.add_and_join(&dm, "Alice");
    // New players start with one bag.
    let bag0 = first_bag(&mut h, &player);
    // Add an item to it.
    let r = h.call(Method::Post, &format!("/api/bags/{bag0}/items"), Some(&player), r#"{"name":"Rope","qty":2,"notes":"50ft"}"#);
    assert_eq!(r.status, 201);
    let item = json(&r)["id"].as_u64().unwrap();

    // Create a second bag and confirm both show in state.
    let r = h.call(Method::Post, "/api/bags", Some(&player), r#"{"name":"Haversack"}"#);
    assert_eq!(r.status, 201);
    let me = json(&h.call(Method::Get, "/api/state", Some(&player), ""))["me"].clone();
    assert_eq!(me["bags"].as_array().unwrap().len(), 2);
    assert_eq!(me["bags"][0]["items"][0]["name"], "Rope");

    // Rename the second bag.
    let bag1 = json(&h.call(Method::Get, "/api/state", Some(&player), ""))["me"]["bags"][1]["id"].as_u64().unwrap();
    assert_eq!(h.call(Method::Put, &format!("/api/bags/{bag1}"), Some(&player), r#"{"name":"Efficient Quiver"}"#).status, 200);

    // Delete the item, then deleting again 404s.
    assert_eq!(h.call(Method::Delete, &format!("/api/bags/{bag0}/items/{item}"), Some(&player), "").status, 204);
    assert_eq!(h.call(Method::Delete, &format!("/api/bags/{bag0}/items/{item}"), Some(&player), "").status, 404);

    // Delete the whole second bag.
    assert_eq!(h.call(Method::Delete, &format!("/api/bags/{bag1}"), Some(&player), "").status, 204);
    assert_eq!(json(&h.call(Method::Get, "/api/state", Some(&player), ""))["me"]["bags"].as_array().unwrap().len(), 1);
}

#[test]
fn map_upload_acl_and_download() {
    let mut h = H::new();
    let dm = h.start();
    let player = h.add_and_join(&dm, "Alice");
    let player_id = json(&h.call(Method::Get, "/api/state", Some(&player), ""))["me"]["id"]
        .as_u64()
        .unwrap() as u32;

    // Player can't upload (DM-only).
    assert!(maps::begin_upload(&mut h.state, Some(&player), "png").is_err());

    // DM uploads: reserve path, write bytes, commit. (`Response` isn't `Debug`,
    // so unwrap by hand.)
    let prep = match maps::begin_upload(&mut h.state, Some(&dm), "png") {
        Ok(p) => p,
        Err(_) => panic!("DM upload should be allowed"),
    };
    h.storage.write(&prep.path, b"\x89PNG fake").unwrap();
    let size = h.storage.size(&prep.path).unwrap();
    let r = maps::commit_upload(&mut h.state, prep.id, "Dungeon", &prep.ext, size);
    assert_eq!(r.status, 200);
    let map_id = json(&r)["id"].as_u64().unwrap();

    // New map is hidden: player's map list is empty, direct GET is 403.
    assert!(json(&h.call(Method::Get, "/api/maps", Some(&player), "")).as_array().unwrap().is_empty());
    assert_eq!(h.call(Method::Get, &format!("/api/maps/{map_id}"), Some(&player), "").status, 403);
    // DM can always view -> File response.
    let r = h.call(Method::Get, &format!("/api/maps/{map_id}"), Some(&dm), "");
    match &r.body {
        ResponseBody::File { path, content_type } => {
            assert_eq!(path, &prep.path);
            assert_eq!(content_type, "image/png");
        }
        _ => panic!("expected File body"),
    }

    // Reveal to the specific player, then they can see + fetch it.
    let acl = format!(r#"{{"visible_to":[{player_id}],"revealed_all":false}}"#);
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map_id}/acl"), Some(&dm), &acl).status, 204);
    assert_eq!(json(&h.call(Method::Get, "/api/maps", Some(&player), "")).as_array().unwrap().len(), 1);
    assert_eq!(h.call(Method::Get, &format!("/api/maps/{map_id}"), Some(&player), "").status, 200);

    // Deleting the map removes its file and hides it again.
    assert_eq!(h.call(Method::Delete, &format!("/api/maps/{map_id}"), Some(&dm), "").status, 204);
    assert!(!h.storage.exists(&prep.path));
    assert_eq!(h.call(Method::Get, &format!("/api/maps/{map_id}"), Some(&dm), "").status, 404);
}

/// Upload a map and reveal it to everyone, returning its id. A small helper so
/// the pin/enemy tests can get straight to the token behavior.
fn revealed_map(h: &mut H, dm: &str) -> u64 {
    let prep = match maps::begin_upload(&mut h.state, Some(dm), "png") {
        Ok(p) => p,
        Err(_) => panic!("DM upload should be allowed"),
    };
    h.storage.write(&prep.path, b"\x89PNG fake").unwrap();
    let size = h.storage.size(&prep.path).unwrap();
    let r = maps::commit_upload(&mut h.state, prep.id, "Battlefield", &prep.ext, size);
    let map_id = json(&r)["id"].as_u64().unwrap();
    assert_eq!(
        h.call(Method::Put, &format!("/api/maps/{map_id}/acl"), Some(dm), r#"{"visible_to":[],"revealed_all":true}"#).status,
        204
    );
    map_id
}

/// The pins on a map, as seen by `token` in their state view.
fn map_pins(h: &mut H, token: &str, map_id: u64) -> Value {
    json(&h.call(Method::Get, "/api/state", Some(token), ""))["maps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"].as_u64() == Some(map_id))
        .expect("map visible")["pins"]
        .clone()
}
fn map_enemies(h: &mut H, token: &str, map_id: u64) -> Value {
    json(&h.call(Method::Get, "/api/state", Some(token), ""))["maps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"].as_u64() == Some(map_id))
        .expect("map visible")["enemies"]
        .clone()
}

fn user_id(h: &mut H, token: &str) -> u32 {
    json(&h.call(Method::Get, "/api/state", Some(token), ""))["me"]["id"]
        .as_u64()
        .unwrap() as u32
}

#[test]
fn player_pins_move_propose_and_are_owner_scoped() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let bob = h.add_and_join(&dm, "Bob");
    let alice_id = user_id(&mut h, &alice);
    let bob_id = user_id(&mut h, &bob);
    let map = revealed_map(&mut h, &dm);

    // Alice places her own pin; everyone who can see the map sees it.
    let body = format!(r#"{{"user_id":{alice_id},"x":300,"y":400}}"#);
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/pins"), Some(&alice), &body).status, 204);
    let pins = map_pins(&mut h, &bob, map);
    assert_eq!(pins.as_array().unwrap().len(), 1);
    assert_eq!(pins[0]["user_id"].as_u64().unwrap() as u32, alice_id);
    assert_eq!(pins[0]["x"], 300);

    // Alice can't move Bob's pin (owner-scoped) -> 403.
    let steal = format!(r#"{{"user_id":{bob_id},"x":1,"y":1}}"#);
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/pins"), Some(&alice), &steal).status, 403);
    // The DM can move anyone's pin.
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/pins"), Some(&dm), &steal).status, 204);

    // Coordinates clamp to 0..=1000.
    let big = format!(r#"{{"user_id":{alice_id},"x":9999,"y":50}}"#);
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/pins"), Some(&alice), &big).status, 204);
    assert_eq!(map_pins(&mut h, &alice, map)[0]["x"], 1000);

    // Alice proposes a next spot; it shows as `proposed` on her pin.
    assert_eq!(
        h.call(Method::Put, &format!("/api/maps/{map}/pins/{alice_id}/proposed"), Some(&alice), r#"{"x":700,"y":700}"#).status,
        204
    );
    let alice_pin = map_pins(&mut h, &alice, map).as_array().unwrap().iter()
        .find(|p| p["user_id"].as_u64().unwrap() as u32 == alice_id).unwrap().clone();
    assert_eq!(alice_pin["proposed"]["x"], 700);

    // Committing a move clears the proposal.
    let mv = format!(r#"{{"user_id":{alice_id},"x":710,"y":690}}"#);
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/pins"), Some(&alice), &mv).status, 204);
    let alice_pin = map_pins(&mut h, &alice, map).as_array().unwrap().iter()
        .find(|p| p["user_id"].as_u64().unwrap() as u32 == alice_id).unwrap().clone();
    assert!(alice_pin["proposed"].is_null());

    // Bob can't propose for Alice; and removing a pin is owner/DM only.
    assert_eq!(
        h.call(Method::Put, &format!("/api/maps/{map}/pins/{alice_id}/proposed"), Some(&bob), r#"{"x":1,"y":1}"#).status,
        403
    );
    assert_eq!(h.call(Method::Delete, &format!("/api/maps/{map}/pins/{alice_id}"), Some(&bob), "").status, 403);
    assert_eq!(h.call(Method::Delete, &format!("/api/maps/{map}/pins/{alice_id}"), Some(&alice), "").status, 204);
}

/// At a shared-screen table players may never join from a device of their own;
/// the DM can still put them on the map.
#[test]
fn dm_can_place_a_player_who_has_not_joined() {
    let mut h = H::new();
    let dm = h.start();
    let map = revealed_map(&mut h, &dm);
    let added = json(&h.call(Method::Post, "/api/game/users", Some(&dm), r#"{"name":"Cora"}"#));
    let id = added["user_id"].as_u64().unwrap();

    let path = format!("/api/maps/{map}/pins");
    let body = format!(r#"{{"user_id":{id},"x":200,"y":300}}"#);
    assert_eq!(h.call(Method::Put, &path, Some(&dm), &body).status, 204);
    assert_eq!(map_pins(&mut h, &dm, map)[0]["user_id"].as_u64(), Some(id));

    // Someone who isn't at the table at all is still refused.
    assert_eq!(h.call(Method::Put, &path, Some(&dm), r#"{"user_id":999,"x":1,"y":1}"#).status, 404);
}

#[test]
fn enemies_are_dm_only_and_hidden_until_revealed() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let map = revealed_map(&mut h, &dm);

    // A player can't create an enemy.
    assert_eq!(
        h.call(Method::Post, &format!("/api/maps/{map}/enemies"), Some(&alice), r#"{"label":"Goblin","x":100,"y":100}"#).status,
        403
    );

    // DM creates one; it starts hidden.
    let r = h.call(Method::Post, &format!("/api/maps/{map}/enemies"), Some(&dm), r#"{"label":"Goblin","x":100,"y":100}"#);
    assert_eq!(r.status, 201);
    let eid = json(&r)["id"].as_u64().unwrap();
    assert_eq!(json(&r)["hidden"], true);

    // DM sees it; the player does not (hidden).
    assert_eq!(map_enemies(&mut h, &dm, map).as_array().unwrap().len(), 1);
    assert!(map_enemies(&mut h, &alice, map).as_array().unwrap().is_empty());

    // Move + reveal in one update; now the player sees it at the new spot.
    let body = r#"{"x":250,"y":260,"hidden":false}"#;
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/enemies/{eid}"), Some(&dm), body).status, 200);
    let seen = map_enemies(&mut h, &alice, map);
    assert_eq!(seen.as_array().unwrap().len(), 1);
    assert_eq!(seen[0]["x"], 250);
    assert_eq!(seen[0]["label"], "Goblin");

    // A blank label on a move leaves the name intact.
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/enemies/{eid}"), Some(&dm), r#"{"x":251,"y":261}"#).status, 200);
    assert_eq!(map_enemies(&mut h, &dm, map)[0]["label"], "Goblin");

    // Player can't move or delete; DM can delete.
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map}/enemies/{eid}"), Some(&alice), r#"{"x":1,"y":1}"#).status, 403);
    assert_eq!(h.call(Method::Delete, &format!("/api/maps/{map}/enemies/{eid}"), Some(&alice), "").status, 403);
    assert_eq!(h.call(Method::Delete, &format!("/api/maps/{map}/enemies/{eid}"), Some(&dm), "").status, 204);
    assert!(map_enemies(&mut h, &dm, map).as_array().unwrap().is_empty());
}

#[test]
fn party_bags_are_shared() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let bob = h.add_and_join(&dm, "Bob");
    // Alice stows an item in her starter bag.
    let bag0 = first_bag(&mut h, &alice);
    assert_eq!(
        h.call(Method::Post, &format!("/api/bags/{bag0}/items"), Some(&alice), r#"{"name":"Lantern","qty":1}"#).status,
        201
    );
    // Bob sees Alice's bag contents in the shared player list.
    let view = json(&h.call(Method::Get, "/api/state", Some(&bob), ""));
    let alice_v = view["players"].as_array().unwrap().iter()
        .find(|p| p["name"] == "Alice").unwrap();
    assert_eq!(alice_v["bags"][0]["items"][0]["name"], "Lantern");
}

#[test]
fn quotes_thread() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let bob = h.add_and_join(&dm, "Bob");

    // Alice posts a quote.
    let r = h.call(Method::Post, "/api/quotes", Some(&alice),
        r#"{"text":"I attack the darkness","said_by":"Bob"}"#);
    assert_eq!(r.status, 201);
    let qid = json(&r)["id"].as_u64().unwrap();

    // Everyone sees it in state.
    let view = json(&h.call(Method::Get, "/api/state", Some(&bob), ""));
    assert_eq!(view["quotes"].as_array().unwrap().len(), 1);
    assert_eq!(view["quotes"][0]["said_by"], "Bob");
    assert_eq!(view["quotes"][0]["posted_by"], "Alice");

    // Empty text is rejected.
    assert_eq!(h.call(Method::Post, "/api/quotes", Some(&alice), r#"{"text":"  "}"#).status, 400);

    // A non-poster player can't delete it; the DM can.
    assert_eq!(h.call(Method::Delete, &format!("/api/quotes/{qid}"), Some(&bob), "").status, 403);
    assert_eq!(h.call(Method::Delete, &format!("/api/quotes/{qid}"), Some(&dm), "").status, 204);
    assert!(json(&h.call(Method::Get, "/api/state", Some(&alice), ""))["quotes"].as_array().unwrap().is_empty());
}

#[test]
fn contacts_directory() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let bob = h.add_and_join(&dm, "Bob");

    let r = h.call(Method::Post, "/api/contacts", Some(&alice),
        r#"{"name":"Gundren","notes":"dwarf who hired us"}"#);
    assert_eq!(r.status, 201);
    let cid = json(&r)["id"].as_u64().unwrap();

    // Shared: Bob can edit the notes even though Alice added it.
    let r = h.call(Method::Put, &format!("/api/contacts/{cid}"), Some(&bob),
        r#"{"notes":"dwarf who hired us — now missing"}"#);
    assert_eq!(r.status, 200);
    assert_eq!(json(&r)["notes"], "dwarf who hired us — now missing");

    // But Bob (not the adder, not DM) can't delete it.
    assert_eq!(h.call(Method::Delete, &format!("/api/contacts/{cid}"), Some(&bob), "").status, 403);
    // Alice (the adder) can.
    assert_eq!(h.call(Method::Delete, &format!("/api/contacts/{cid}"), Some(&alice), "").status, 204);
    assert!(json(&h.call(Method::Get, "/api/state", Some(&dm), ""))["contacts"].as_array().unwrap().is_empty());

    // Name is required.
    assert_eq!(h.call(Method::Post, "/api/contacts", Some(&alice), r#"{"name":""}"#).status, 400);
}

#[test]
fn map_fog_is_dm_only_and_shared() {
    let mut h = H::new();
    let dm = h.start();
    let player = h.add_and_join(&dm, "Alice");

    let prep = match maps::begin_upload(&mut h.state, Some(&dm), "png") {
        Ok(p) => p,
        Err(_) => panic!("DM upload should be allowed"),
    };
    h.storage.write(&prep.path, b"\x89PNG fake").unwrap();
    let size = h.storage.size(&prep.path).unwrap();
    let r = maps::commit_upload(&mut h.state, prep.id, "Dungeon", &prep.ext, size);
    let map_id = json(&r)["id"].as_u64().unwrap();
    // Reveal the map to the player so it appears in their state.
    let acl = r#"{"visible_to":[],"revealed_all":true}"#;
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map_id}/acl"), Some(&dm), acl).status, 204);

    // A player can't set fog.
    let fog = r#"{"enabled":true,"w":4,"h":4,"bits":"AAA="}"#;
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map_id}/fog"), Some(&player), fog).status, 403);
    // The DM can, and it shows up in the player's view.
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map_id}/fog"), Some(&dm), fog).status, 204);
    let view = json(&h.call(Method::Get, "/api/state", Some(&player), ""));
    assert_eq!(view["maps"][0]["fog"]["w"], 4);

    // Oversized dimensions are rejected.
    let bad = r#"{"enabled":true,"w":9999,"h":9999,"bits":"AA=="}"#;
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map_id}/fog"), Some(&dm), bad).status, 400);

    // Disabling fog clears it.
    let off = r#"{"enabled":false}"#;
    assert_eq!(h.call(Method::Put, &format!("/api/maps/{map_id}/fog"), Some(&dm), off).status, 204);
    let view = json(&h.call(Method::Get, "/api/state", Some(&player), ""));
    assert!(view["maps"][0].get("fog").is_none() || view["maps"][0]["fog"].is_null());
}

#[test]
fn leaving_reissues_a_join_code_and_keeps_the_bag() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let alice_id = json(&h.call(Method::Get, "/api/state", Some(&alice), ""))["me"]["id"]
        .as_u64()
        .unwrap();
    // Alice stashes something, then leaves.
    let bag0 = first_bag(&mut h, &alice);
    h.call(Method::Post, &format!("/api/bags/{bag0}/items"), Some(&alice), r#"{"name":"Torch","qty":3}"#);
    assert_eq!(h.call(Method::Post, "/api/leave", Some(&alice), "").status, 204);
    // Her old token no longer authenticates.
    assert_eq!(h.call(Method::Get, "/api/state", Some(&alice), "").status, 401);
    // The DM sees her as not joined with a fresh join code.
    let dm_view = json(&h.call(Method::Get, "/api/state", Some(&dm), ""));
    let a = dm_view["players"].as_array().unwrap().iter()
        .find(|p| p["name"] == "Alice").unwrap();
    assert_eq!(a["joined"], serde_json::Value::Bool(false));
    let code = a["join_code"].as_str().expect("new join code").to_string();
    // Rejoining with the new code restores her seat, same id, bag intact.
    let r = h.call(Method::Post, "/api/join", None, &format!(r#"{{"code":"{code}"}}"#));
    assert_eq!(r.status, 200);
    let alice2 = field(&r, "token");
    let v = json(&h.call(Method::Get, "/api/state", Some(&alice2), ""));
    assert_eq!(v["me"]["id"].as_u64().unwrap(), alice_id);
    assert_eq!(v["me"]["bags"][0]["items"][0]["name"], "Torch");
    // The DM can't leave.
    assert_eq!(h.call(Method::Post, "/api/leave", Some(&dm), "").status, 400);
}

#[test]
fn ended_games_are_archived_and_browsable() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    h.call(Method::Post, "/api/quotes", Some(&alice), r#"{"text":"Nat 20!","said_by":"Alice"}"#);
    h.call(Method::Post, "/api/contacts", Some(&alice), r#"{"name":"Barkeep","notes":"knows rumors"}"#);
    let bag0 = first_bag(&mut h, &alice);
    h.call(Method::Post, &format!("/api/bags/{bag0}/items"), Some(&alice), r#"{"name":"Ale","qty":1}"#);

    // No archives yet; ending the game creates one.
    assert!(json(&h.call(Method::Get, "/api/archives", None, "")).as_array().unwrap().is_empty());
    assert_eq!(h.call(Method::Delete, "/api/game", Some(&dm), "").status, 204);

    // Archives are browsable without auth (the home screen is pre-login).
    let list = json(&h.call(Method::Get, "/api/archives", None, ""));
    assert_eq!(list.as_array().unwrap().len(), 1);
    let aid = list[0]["id"].as_u64().unwrap();
    assert_eq!(list[0]["name"], "G");

    let arch = json(&h.call(Method::Get, &format!("/api/archives/{aid}"), None, ""));
    assert_eq!(arch["quotes"][0]["text"], "Nat 20!");
    assert_eq!(arch["contacts"][0]["name"], "Barkeep");
    assert_eq!(arch["players"][0]["name"], "Alice");
    assert_eq!(arch["players"][0]["bags"][0]["items"][0]["name"], "Ale");

    // A missing archive 404s; deleting removes it.
    assert_eq!(h.call(Method::Get, "/api/archives/9999", None, "").status, 404);
    assert_eq!(h.call(Method::Delete, &format!("/api/archives/{aid}"), None, "").status, 204);
    assert!(json(&h.call(Method::Get, "/api/archives", None, "")).as_array().unwrap().is_empty());
}

#[test]
fn state_view_is_role_filtered() {
    let mut h = H::new();
    let dm = h.start();
    // Add a player but DON'T join them, so a pending join code exists.
    let r = h.call(Method::Post, "/api/game/users", Some(&dm), r#"{"name":"Pending"}"#);
    assert_eq!(r.status, 201);

    // DM sees the pending join code.
    let dm_view = json(&h.call(Method::Get, "/api/state", Some(&dm), ""));
    let pending = dm_view["players"].as_array().unwrap().iter().find(|p| p["name"] == "Pending").unwrap();
    assert!(pending["join_code"].is_string(), "DM should see join codes");

    // A joined player never sees anyone's join code.
    let player = h.add_and_join(&dm, "Alice");
    let p_view = json(&h.call(Method::Get, "/api/state", Some(&player), ""));
    for p in p_view["players"].as_array().unwrap() {
        assert!(p["join_code"].is_null(), "players must not see join codes");
    }
}

#[test]
fn wifi_config_roundtrip_through_storage() {
    let mut h = H::new();
    // Unconfigured initially.
    assert_eq!(json(&h.call(Method::Get, "/api/wifi", None, ""))["configured"], Value::Bool(false));
    // Saving writes the SD file and reports configured with the SSID (no password leaked).
    let r = h.call(Method::Post, "/api/wifi", None, r#"{"ssid":"Home","password":"p@ss=1"}"#);
    assert_eq!(r.status, 200);
    let status = json(&h.call(Method::Get, "/api/wifi", None, ""));
    assert_eq!(status["configured"], Value::Bool(true));
    assert_eq!(status["ssid"], "Home");
    assert!(status.get("password").is_none());
    // The raw file on "SD" is parseable and contains the password.
    let raw = String::from_utf8(h.storage.read(dnd_core::WIFI_PATH).unwrap()).unwrap();
    assert!(raw.contains("ssid=Home"));
    assert!(raw.contains("p@ss=1"));
}

#[test]
fn state_is_persisted_to_storage() {
    let mut h = H::new();
    let _dm = h.start();
    // Any mutation snapshots to STATE_PATH so a reboot can restore it.
    assert!(h.storage.exists(dnd_core::STATE_PATH));
    let restored: AppState =
        serde_json::from_slice(&h.storage.read(dnd_core::STATE_PATH).unwrap()).unwrap();
    assert!(restored.game().is_some());
}

#[test]
fn dm_can_reissue_a_join_code() {
    let mut h = H::new();
    let dm = h.start();
    // Add a player and grab their id (don't join yet).
    let r = h.call(Method::Post, "/api/game/users", Some(&dm), r#"{"name":"Bob"}"#);
    let uid = json(&r)["user_id"].as_u64().unwrap();
    let old = field(&r, "join_code");

    // DM reissues: a fresh code comes back, and the old one stops working.
    let r = h.call(Method::Post, &format!("/api/game/users/{uid}/join-code"), Some(&dm), "");
    assert_eq!(r.status, 200, "{}", text(&r));
    let new = field(&r, "join_code");
    assert_ne!(old, new);
    assert_eq!(h.call(Method::Post, "/api/join", None, &format!(r#"{{"code":"{old}"}}"#)).status, 403);
    assert_eq!(h.call(Method::Post, "/api/join", None, &format!(r#"{{"code":"{new}"}}"#)).status, 200);

    // Players can't reissue codes (DM-only).
    let player = h.add_and_join(&dm, "Alice");
    let r = h.call(Method::Post, &format!("/api/game/users/{uid}/join-code"), Some(&player), "");
    assert_eq!(r.status, 403);
}

#[test]
fn dm_sets_scene_seen_by_everyone() {
    let mut h = H::new();
    let dm = h.start();
    let player = h.add_and_join(&dm, "Alice");

    // Non-DM cannot set the scene.
    assert_eq!(h.call(Method::Put, "/api/scene", Some(&player), r#"{"scene":"battle"}"#).status, 403);

    // DM sets it; the value is echoed and both roles see it in their state view.
    let r = h.call(Method::Put, "/api/scene", Some(&dm), r#"{"scene":"battle"}"#);
    assert_eq!(r.status, 200, "{}", text(&r));
    assert_eq!(json(&r)["scene"], "battle");
    assert_eq!(json(&h.call(Method::Get, "/api/state", Some(&player), ""))["scene"], "battle");

    // Values are reduced to a safe slug (spaces/punctuation dropped, lowercased).
    let r = h.call(Method::Put, "/api/scene", Some(&dm), r#"{"scene":"Boss Fight! <x>"}"#);
    assert_eq!(json(&r)["scene"], "bossfightx");

    // Empty clears back to the default theme.
    let r = h.call(Method::Put, "/api/scene", Some(&dm), r#"{"scene":""}"#);
    assert_eq!(json(&r)["scene"], "");
}

#[test]
fn money_is_set_per_user_and_shared_in_view() {
    let mut h = H::new();
    let dm = h.start();
    let player = h.add_and_join(&dm, "Alice");
    let r = h.call(Method::Put, "/api/money", Some(&player), r#"{"pp":1,"gp":20,"sp":3,"cp":4}"#);
    assert_eq!(r.status, 200, "{}", text(&r));

    // The DM's party view shows Alice's purse.
    let v = json(&h.call(Method::Get, "/api/state", Some(&dm), ""));
    let alice = v["players"].as_array().unwrap().iter()
        .find(|p| p["name"] == "Alice").unwrap();
    assert_eq!(alice["purse"]["gp"], 20);
    assert_eq!(alice["purse"]["pp"], 1);
}

#[test]
fn factory_reset_wipes_wifi_and_game() {
    let mut h = H::new();
    let dm = h.start();
    h.call(Method::Post, "/api/wifi", None, r#"{"ssid":"Home","password":"x"}"#);
    assert!(h.storage.exists(dnd_core::WIFI_PATH));

    // Zeroize: no auth needed (a physical-device action), returns 204.
    let r = h.call(Method::Post, "/api/factory-reset", None, "");
    assert_eq!(r.status, 204, "{}", text(&r));

    // WiFi config + game state are gone; the old DM token no longer works.
    assert!(!h.storage.exists(dnd_core::WIFI_PATH));
    assert!(!h.storage.exists(dnd_core::STATE_PATH));
    assert_eq!(json(&h.call(Method::Get, "/api/wifi", None, ""))["configured"], Value::Bool(false));
    assert_eq!(h.call(Method::Get, "/api/state", Some(&dm), "").status, 401);
}

#[test]
fn games_summary_lists_active_and_archives() {
    let mut h = H::new();
    // No game yet.
    let v = json(&h.call(Method::Get, "/api/games", None, ""));
    assert!(v.get("active").is_none() || v["active"].is_null());
    assert_eq!(v["archives"].as_array().unwrap().len(), 0);

    // A running game shows up as active with its player count.
    let dm = h.start();
    h.add_and_join(&dm, "Alice");
    let v = json(&h.call(Method::Get, "/api/games", None, ""));
    assert_eq!(v["active"]["name"], "G");
    assert_eq!(v["active"]["players"], 1);
}

#[test]
fn resume_hands_back_the_dm_token() {
    let mut h = H::new();
    let dm = h.start();
    // The DM "loses" their token but the game is still running: resume returns it.
    let r = h.call(Method::Post, "/api/games/resume", None, "");
    assert_eq!(r.status, 200);
    let token = field(&r, "token");
    assert_eq!(token, dm);
    assert!(json(&r)["is_dm"].as_bool().unwrap());
    // And it actually works as the DM.
    assert_eq!(h.call(Method::Get, "/api/state", Some(&token), "").status, 200);
}

#[test]
fn archived_game_can_be_reopened_as_dm() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    // Give Alice some loot + a quote so there's progress worth keeping.
    let bag = json(&h.call(Method::Get, "/api/state", Some(&alice), ""));
    let bag_id = bag["me"]["bags"][0]["id"].as_u64().unwrap();
    h.call(Method::Post, &format!("/api/bags/{bag_id}/items"), Some(&alice), r#"{"name":"Sword","qty":1}"#);
    h.call(Method::Put, "/api/money", Some(&alice), r#"{"gp":15}"#);
    h.call(Method::Post, "/api/quotes", Some(&alice), r#"{"text":"We keep the loot"}"#);

    // End the game -> archived.
    assert_eq!(h.call(Method::Delete, "/api/game", Some(&dm), "").status, 204);
    let games = json(&h.call(Method::Get, "/api/games", None, ""));
    let arch_id = games["archives"][0]["id"].as_u64().unwrap();

    // Reopen it: new DM token, no game-already-running, progress restored.
    let r = h.call(Method::Post, &format!("/api/archives/{arch_id}/reopen"), None, "");
    assert_eq!(r.status, 200, "{}", text(&r));
    let new_dm = field(&r, "token");
    let v = json(&h.call(Method::Get, "/api/state", Some(&new_dm), ""));
    // Alice is back (as a pending seat) with her bag + loot + purse; quote kept.
    let alice_v = v["players"].as_array().unwrap().iter().find(|p| p["name"] == "Alice").unwrap();
    assert_eq!(alice_v["purse"]["gp"], 15);
    assert_eq!(alice_v["bags"][0]["items"][0]["name"], "Sword");
    assert_eq!(v["quotes"].as_array().unwrap()[0]["text"], "We keep the loot");
    // The archive was consumed by the reopen.
    let games = json(&h.call(Method::Get, "/api/games", None, ""));
    assert_eq!(games["archives"].as_array().unwrap().len(), 0);

    // Can't reopen while a game runs.
    assert_eq!(h.call(Method::Post, "/api/archives/999/reopen", None, "").status, 409);
}

#[test]
fn storage_info_reports_capacity_and_usage() {
    let mut h = H::new();

    // No card configured: has_card is false and no total/free is reported, but
    // the used figure still reflects the app's own files.
    h.storage.files.insert("/state.dat".into(), vec![0u8; 100]);
    let v = json(&h.call(Method::Get, "/api/storage", None, ""));
    assert_eq!(v["has_card"], false);
    assert!(v["total_bytes"].is_null());
    assert!(v["free_bytes"].is_null());
    assert_eq!(v["used_bytes"], 100);
    assert_eq!(v["map_count"], 0);

    // Fit a card and add some maps + an archive; used sums every stored file and
    // free is the remainder of the card.
    h.storage.capacity = Some(1000);
    h.storage.files.insert("/maps/1.png".into(), vec![0u8; 200]);
    h.storage.files.insert("/maps/2.png".into(), vec![0u8; 150]);
    h.storage.files.insert("/arch/1.dat".into(), vec![0u8; 50]);
    h.storage.files.insert("/wifi.cfg".into(), vec![0u8; 20]);
    let v = json(&h.call(Method::Get, "/api/storage", None, ""));
    assert_eq!(v["has_card"], true);
    assert_eq!(v["total_bytes"], 1000);
    assert_eq!(v["used_bytes"], 100 + 200 + 150 + 50 + 20);
    assert_eq!(v["free_bytes"], 1000 - 520);
    assert_eq!(v["map_count"], 2);
    assert_eq!(v["archive_count"], 1);
}

#[test]
fn stats_are_shared_owner_scoped_and_survive_the_archive() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let bob = h.add_and_join(&dm, "Bob");
    let id = user_id(&mut h, &alice);
    let path = format!("/api/game/users/{id}/stats");
    let body = r#"{"class":"Elf Ranger","level":3,"hp":20,"hp_max":24,"ac":15,"abilities":[10,17,12,99,14,0]}"#;

    assert_eq!(h.call(Method::Put, &path, Some(&bob), body).status, 403);
    assert_eq!(h.call(Method::Put, &path, Some(&alice), body).status, 200);
    assert_eq!(h.call(Method::Put, &path, Some(&dm), body).status, 200);

    // Everyone sees them, with scores held to 1..=30.
    let state = json(&h.call(Method::Get, "/api/state", Some(&bob), ""));
    let p = state["players"].as_array().unwrap().iter().find(|p| p["name"] == "Alice").unwrap().clone();
    assert_eq!(p["stats"]["hp"], 20);
    assert_eq!(p["stats"]["abilities"], serde_json::json!([10, 17, 12, 30, 14, 1]));

    assert_eq!(h.call(Method::Delete, "/api/game", Some(&dm), "").status, 204);
    let dm = field(&h.call(Method::Post, "/api/archives/1/reopen", None, ""), "token");
    let state = json(&h.call(Method::Get, "/api/state", Some(&dm), ""));
    let p = state["players"].as_array().unwrap().iter().find(|p| p["name"] == "Alice").unwrap().clone();
    assert_eq!(p["stats"]["class"], "Elf Ranger");
}

#[test]
fn prompts_queue_for_the_dm_and_show_one_at_a_time() {
    let mut h = H::new();
    let dm = h.start();
    let alice = h.add_and_join(&dm, "Alice");
    let seen = |h: &mut H, t: &str| json(&h.call(Method::Get, "/api/state", Some(t), ""))["prompts"].clone();
    let add = |h: &mut H, t: &str, b: &str| h.call(Method::Post, "/api/prompts", Some(t), b);

    assert_eq!(add(&mut h, &alice, r#"{"title":"x"}"#).status, 403);
    assert_eq!(add(&mut h, &dm, r#"{"title":"  "}"#).status, 400);
    assert_eq!(add(&mut h, &dm, r#"{"title":"x","ability":6}"#).status, 400);
    assert_eq!(add(&mut h, &dm, r#"{"title":"x","targets":[99]}"#).status, 400);

    // Queued: the DM sees it, players don't.
    let a = json(&add(&mut h, &dm, r#"{"title":"Stealth check","ability":1,"dc":15}"#))["id"].as_u64().unwrap();
    assert_eq!(seen(&mut h, &dm)[0]["dc"], 15);
    assert!(seen(&mut h, &alice).as_array().unwrap().is_empty());

    // Shown: players see it, but never the DC.
    let show = format!("/api/prompts/{a}/show");
    assert_eq!(h.call(Method::Put, &show, Some(&alice), "").status, 403);
    assert_eq!(h.call(Method::Put, &show, Some(&dm), "").status, 204);
    let live = seen(&mut h, &alice);
    assert_eq!(live[0]["title"], "Stealth check");
    assert!(live[0].get("dc").is_none());

    // Showing another replaces it rather than stacking.
    assert_eq!(add(&mut h, &dm, r#"{"title":"Dex save","live":true}"#).status, 201);
    let live = seen(&mut h, &alice);
    assert_eq!(live.as_array().unwrap().len(), 1);
    assert_eq!(live[0]["title"], "Dex save");

    assert_eq!(h.call(Method::Delete, &format!("/api/prompts/{a}"), Some(&dm), "").status, 204);
    assert_eq!(seen(&mut h, &dm).as_array().unwrap().len(), 1);
}
