//! The built frontend, baked into the firmware binary — **gzip-compressed**.
//!
//! The whole SPA is ~20 KB uncompressed; embedding it in flash is far simpler
//! than serving it off the SD card (no FAT 8.3 juggling, no SD read per asset,
//! and the web app can never be out-of-sync with the firmware).
//!
//! `build.rs` precompresses each asset at build time (into `OUT_DIR`) and we
//! `include_bytes!` the `.gz`, serving it with `Content-Encoding: gzip`. That
//! cuts the bytes on the wire ~4x (app.css 28 KB → 7 KB, app.js 49 KB → 14 KB)
//! for zero device CPU — a big win over a weak WiFi link. **The frontend must be
//! built first** (`yarn workspace frontend build`). Every modern browser sends
//! `Accept-Encoding: gzip`, so we always send gzip and don't keep an
//! uncompressed copy.

/// An embedded, gzip-compressed frontend asset.
pub struct Asset {
    pub content_type: &'static str,
    /// The gzip-compressed body (served with `Content-Encoding: gzip`).
    pub body: &'static [u8],
}

pub const INDEX_CT: &str = "text/html; charset=utf-8";

macro_rules! embed_gz {
    ($name:literal) => {
        include_bytes!(concat!(env!("OUT_DIR"), "/", $name))
    };
}

/// The SPA entry point, served for `/` and (as the fallback) any client-routed
/// path so hash routing works on a hard refresh.
pub fn index() -> Asset {
    Asset {
        content_type: INDEX_CT,
        body: embed_gz!("index.html.gz"),
    }
}

/// Look up an embedded asset by request path. Unknown paths return `None` so the
/// caller can fall back to [`index`] for client-side routing.
pub fn lookup(path: &str) -> Option<Asset> {
    Some(match path {
        "/" | "/index.html" => index(),
        "/assets/app.js" => Asset {
            content_type: "text/javascript",
            body: embed_gz!("app.js.gz"),
        },
        "/assets/app.css" => Asset {
            content_type: "text/css",
            body: embed_gz!("app.css.gz"),
        },
        "/favicon.svg" => Asset {
            content_type: "image/svg+xml",
            body: embed_gz!("favicon.svg.gz"),
        },
        _ => return None,
    })
}
