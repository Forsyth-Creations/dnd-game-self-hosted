//! Helpers for the map-upload flow, which the adapters drive directly because a
//! map image is far too large to buffer in the ESP32's RAM.
//!
//! The sequence an adapter runs for `POST /api/maps`:
//! 1. [`begin_upload`] — authenticate the DM and reserve an id + on-SD path.
//! 2. Stream the request body straight into that path via [`crate::Storage`].
//! 3. [`commit_upload`] — record the map's metadata and return its view.
//!
//! Downloads (`GET /api/maps/:id`) are small *requests*, so they go through the
//! normal [`crate::router::handle`] path, which returns a
//! [`crate::http::ResponseBody::File`] the adapter streams back.

use alloc::string::{String, ToString};

use crate::http::Response;
use crate::model::{AppState, Map, MapView};
use crate::router::require_dm;

/// Allowed image extensions (lowercased, no dot).
const ALLOWED_EXT: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg"];

pub struct PreparedUpload {
    pub id: u32,
    /// Where the adapter should stream the body.
    pub path: String,
    pub ext: String,
}

/// Authenticate the DM and reserve storage for an incoming map. Does not touch
/// the body. Returns a client error [`Response`] if unauthorized or the
/// extension is unsupported.
pub fn begin_upload(
    state: &mut AppState,
    token: Option<&str>,
    ext: &str,
) -> Result<PreparedUpload, Response> {
    require_dm(state, token)?;

    let ext = normalize_ext(ext);
    if !ALLOWED_EXT.contains(&ext.as_str()) {
        return Err(Response::bad_request("unsupported image type"));
    }

    let id = state.next_map_id();
    let mut path = crate::MAPS_DIR.to_string();
    path.push('/');
    path.push_str(&id.to_string());
    path.push('.');
    path.push_str(&ext);

    Ok(PreparedUpload { id, path, ext })
}

/// Record a fully-streamed map. `name` is the display name; `size` is the bytes
/// actually written. New maps start hidden from everyone but the DM.
pub fn commit_upload(
    state: &mut AppState,
    id: u32,
    name: &str,
    ext: &str,
    size: u64,
) -> Response {
    let Some(game) = state.game.as_mut() else {
        return Response::conflict("no active game");
    };

    let display = if name.trim().is_empty() {
        let mut n = "Map ".to_string();
        n.push_str(&id.to_string());
        n
    } else {
        name.trim().to_string()
    };

    let map = Map {
        id,
        name: display.clone(),
        ext: normalize_ext(ext),
        size,
        visible_to: alloc::vec::Vec::new(),
        revealed_all: false,
        fog: None,
        pins: alloc::vec::Vec::new(),
        enemies: alloc::vec::Vec::new(),
    };
    let view = MapView {
        id: map.id,
        name: map.name.clone(),
        url: {
            let mut u = "/api/maps/".to_string();
            u.push_str(&id.to_string());
            u
        },
        revealed_all: false,
        visible_to: Some(alloc::vec::Vec::new()),
        fog: None,
        pins: alloc::vec::Vec::new(),
        enemies: alloc::vec::Vec::new(),
    };
    game.maps.push(map);
    state.push_log("DM", "map", {
        let mut d = "uploaded ".to_string();
        d.push_str(&display);
        d
    }, None);

    Response::ok(&view)
}

fn normalize_ext(ext: &str) -> String {
    ext.trim().trim_start_matches('.').to_ascii_lowercase()
}
