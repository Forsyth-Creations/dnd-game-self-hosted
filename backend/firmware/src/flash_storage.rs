//! [`dnd_core::Storage`] backed by RAM, with the WiFi config persisted to the
//! ESP32's internal flash.
//!
//! This is the storage backend used when the firmware is built **without** the
//! `sd` feature — a hardware smoke-test image that needs no microSD card. Game
//! state, maps, and archives live only in RAM (so they reset on reboot, which is
//! fine for bring-up), but the WiFi credentials written through the setup page
//! are saved to flash so the device still comes back up on your network after a
//! power cycle. Build with `--features sd` for the real SD-backed store
//! ([`crate::sd_storage`]).
//!
//! ### Where in flash
//! We store a tiny custom blob at [`WIFI_FLASH_OFFSET`] (`0x9000`), which is the
//! `nvs` data region in the default ESP32 partition table espflash writes. The
//! bootloader, partition table (`0x8000`), and app image (`0x10000`) never touch
//! it, and this bare-metal firmware has no other flash user, so a plain
//! magic-tagged blob is enough — no ESP-IDF NVS key/value format required.

extern crate alloc;
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use dnd_core::Storage;
use embedded_storage::{ReadStorage, Storage as _};
use esp_storage::FlashStorage as Flash;

/// Flash offset of the persisted WiFi blob (`nvs` partition, see module docs).
const WIFI_FLASH_OFFSET: u32 = 0x9000;
/// Marks a valid blob and lets us ignore erased/garbage flash on first boot.
const MAGIC: [u8; 4] = *b"DWF1";
/// Header is 4-byte magic + 4-byte little-endian length.
const HEADER_LEN: usize = 8;
/// WiFi config (ssid ≤ 32, password ≤ 64, ip) serializes well under this.
const MAX_WIFI_LEN: usize = 512;

/// Total bytes the RAM-backed store will hold across all files. The ESP32 has no
/// PSRAM and shares its small heap with the WiFi/network stack, so this is a hard
/// ceiling well below the heap size: a write past it fails with
/// [`FlashError::OutOfSpace`] instead of exhausting the heap and *aborting* the
/// whole server. This smoke build isn't meant to store maps in the first place —
/// build with `--features sd` to stream them to a microSD card — so rejecting an
/// oversized upload here is the correct, graceful outcome, not a regression.
const MAX_TOTAL_BYTES: usize = 24 * 1024;

/// Failure modes of the RAM-backed store.
#[derive(Debug)]
pub enum FlashError {
    /// The requested file isn't present.
    NotFound,
    /// The store is full, or the heap couldn't satisfy the allocation. Returned
    /// (never aborted) so an over-large write — e.g. a map upload this RAM-only
    /// build can't hold — fails the request cleanly and keeps the server alive.
    OutOfSpace,
}

pub struct FlashStorage {
    files: BTreeMap<String, Vec<u8>>,
}

impl FlashStorage {
    /// Build the store, seeding it with any WiFi config persisted to flash so
    /// [`crate::read_wifi_config`] finds it exactly as it would on the SD card.
    pub fn new() -> Self {
        let mut files = BTreeMap::new();
        if let Some(cfg) = read_wifi_flash() {
            files.insert(dnd_core::WIFI_PATH.to_string(), cfg);
        }
        Self { files }
    }

    /// Bytes currently held by every file except `exclude` (the one being
    /// rewritten/appended), used to enforce [`MAX_TOTAL_BYTES`].
    fn used_excluding(&self, exclude: &str) -> usize {
        self.files
            .iter()
            .filter(|(k, _)| k.as_str() != exclude)
            .map(|(_, v)| v.len())
            .sum()
    }
}

impl Default for FlashStorage {
    fn default() -> Self {
        Self::new()
    }
}

impl Storage for FlashStorage {
    type Error = FlashError;

    fn read(&mut self, path: &str) -> Result<Vec<u8>, Self::Error> {
        self.files.get(path).cloned().ok_or(FlashError::NotFound)
    }

    fn write(&mut self, path: &str, data: &[u8]) -> Result<(), Self::Error> {
        // Mirror WiFi credentials to flash so they survive a reboot.
        if path == dnd_core::WIFI_PATH {
            if write_wifi_flash(data) {
                log::info!("wifi.cfg persisted to flash ({} bytes)", data.len());
            } else {
                log::warn!("failed to persist wifi.cfg to flash; keeping RAM copy only");
            }
        }
        // Reject before allocating if this would blow the RAM budget, then use a
        // fallible allocation so even an unexpected shortfall returns an error
        // rather than aborting via the global alloc-error handler.
        if self.used_excluding(path) + data.len() > MAX_TOTAL_BYTES {
            return Err(FlashError::OutOfSpace);
        }
        let mut buf = Vec::new();
        buf.try_reserve_exact(data.len())
            .map_err(|_| FlashError::OutOfSpace)?;
        buf.extend_from_slice(data);
        self.files.insert(path.to_string(), buf);
        Ok(())
    }

    /// Append in place with the same RAM budget + fallible allocation as
    /// [`Self::write`]. Overriding the trait default matters here: the default
    /// read-modify-writes the *entire* file each call, so streaming a multi-MB
    /// map upload chunk-by-chunk would repeatedly clone an ever-growing buffer
    /// and exhaust the heap — exactly the abort this build hit. This grows one
    /// buffer with `try_reserve`, and the budget stops the upload long before the
    /// heap runs out, so an oversized upload fails cleanly instead of crashing.
    fn append_chunk(&mut self, path: &str, chunk: &[u8], truncate: bool) -> Result<(), Self::Error> {
        if truncate {
            self.files.remove(path);
        }
        let existing = self.files.get(path).map(|v| v.len()).unwrap_or(0);
        if self.used_excluding(path) + existing + chunk.len() > MAX_TOTAL_BYTES {
            return Err(FlashError::OutOfSpace);
        }
        let entry = self.files.entry(path.to_string()).or_default();
        entry
            .try_reserve(chunk.len())
            .map_err(|_| FlashError::OutOfSpace)?;
        entry.extend_from_slice(chunk);
        Ok(())
    }

    fn exists(&mut self, path: &str) -> bool {
        self.files.contains_key(path)
    }

    fn remove(&mut self, path: &str) -> Result<(), Self::Error> {
        // If the WiFi config is cleared, invalidate the flash copy too so a
        // reboot doesn't resurrect it.
        if path == dnd_core::WIFI_PATH && self.files.remove(path).is_some() {
            erase_wifi_flash();
        } else {
            self.files.remove(path);
        }
        Ok(())
    }

    fn list(&mut self, dir: &str) -> Result<Vec<String>, Self::Error> {
        let prefix = format!("/{}/", dir.trim_matches('/'));
        let mut names = Vec::new();
        for key in self.files.keys() {
            if let Some(rest) = key.strip_prefix(&prefix) {
                if !rest.is_empty() && !rest.contains('/') {
                    names.push(rest.to_string());
                }
            }
        }
        Ok(names)
    }

    fn size(&mut self, path: &str) -> Result<u64, Self::Error> {
        self.files
            .get(path)
            .map(|d| d.len() as u64)
            .ok_or(FlashError::NotFound)
    }
}

/// Read the persisted WiFi blob, or `None` if flash holds nothing valid (first
/// boot, or the region was erased).
fn read_wifi_flash() -> Option<Vec<u8>> {
    let mut flash = Flash::new();
    let mut header = [0u8; HEADER_LEN];
    flash.read(WIFI_FLASH_OFFSET, &mut header).ok()?;
    if header[0..4] != MAGIC {
        return None;
    }
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if len == 0 || len > MAX_WIFI_LEN {
        return None;
    }
    let mut buf = vec![0u8; len];
    flash.read(WIFI_FLASH_OFFSET + HEADER_LEN as u32, &mut buf).ok()?;
    Some(buf)
}

/// Persist the WiFi blob (magic + length + bytes). `embedded_storage::Storage`
/// handles the sector erase for us. Best-effort: returns whether it stuck.
fn write_wifi_flash(data: &[u8]) -> bool {
    if data.len() > MAX_WIFI_LEN {
        return false;
    }
    let mut blob = Vec::with_capacity(HEADER_LEN + data.len());
    blob.extend_from_slice(&MAGIC);
    blob.extend_from_slice(&(data.len() as u32).to_le_bytes());
    blob.extend_from_slice(data);
    let mut flash = Flash::new();
    flash.write(WIFI_FLASH_OFFSET, &blob).is_ok()
}

/// Invalidate the persisted blob by overwriting the magic.
fn erase_wifi_flash() {
    let mut flash = Flash::new();
    let _ = flash.write(WIFI_FLASH_OFFSET, &[0u8; HEADER_LEN]);
}
