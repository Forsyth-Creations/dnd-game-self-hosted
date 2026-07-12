//! `dnd-core` — all business logic for the DnD companion server.
//!
//! This crate is `#![no_std]` (with `alloc`) so the identical logic compiles for
//! both the std **host** dev server and the no_std **esp32** firmware. The binary
//! crates are thin socket adapters: they parse HTTP, hand a [`http::Request`] to
//! [`router::handle`], and write the returned [`http::Response`] back. Large map
//! files never pass through here — the adapters stream those to/from [`Storage`],
//! guided by the helpers in [`maps`].
#![cfg_attr(not(test), no_std)]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod dice;
pub mod http;
pub mod maps;
pub mod model;
pub mod rng;
pub mod router;
pub mod storage;
pub mod wifi;

pub use http::{Method, Request, Response, ResponseBody};
pub use model::AppState;
pub use rng::Rng;
pub use storage::Storage;

/// On-SD path where the game state snapshot is persisted. Kept FAT 8.3-safe
/// (name ≤ 8, ext ≤ 3) so `embedded-sdmmc` can create it on the ESP32's SD card.
pub const STATE_PATH: &str = "/state.dat";
/// On-SD path where WiFi credentials live (user- or setup-page-written).
pub const WIFI_PATH: &str = "/wifi.cfg";
/// On-SD directory holding uploaded map images.
pub const MAPS_DIR: &str = "/maps";
/// On-SD directory holding archived (ended) games, one JSON file per game.
pub const ARCHIVE_DIR: &str = "/arch";
