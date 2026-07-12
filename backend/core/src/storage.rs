//! Persistent storage abstraction (the SD card on device, a local directory on
//! the host).
//!
//! Only small whole-file operations live here — game-state snapshots and the
//! WiFi config. Multi-megabyte map images are streamed by the adapters using
//! their native file APIs (`std::fs` / `embedded-sdmmc`) rather than buffered
//! through these methods, since the ESP32 has no PSRAM to hold them.

use alloc::string::String;
use alloc::vec::Vec;

pub trait Storage {
    type Error: core::fmt::Debug;

    /// Read an entire file into memory. Only use for known-small files.
    fn read(&mut self, path: &str) -> Result<Vec<u8>, Self::Error>;

    /// Write (creating or truncating) an entire file.
    fn write(&mut self, path: &str, data: &[u8]) -> Result<(), Self::Error>;

    /// Whether a file exists.
    fn exists(&mut self, path: &str) -> bool;

    /// Delete a file. Deleting a missing file should succeed (idempotent).
    fn remove(&mut self, path: &str) -> Result<(), Self::Error>;

    /// List file names (not full paths) directly within `dir`.
    fn list(&mut self, dir: &str) -> Result<Vec<String>, Self::Error>;

    /// Size in bytes of a file, if it exists.
    fn size(&mut self, path: &str) -> Result<u64, Self::Error>;

    /// Total capacity of the backing store in bytes, when the adapter can report
    /// it. `None` means "unknown" — the RAM/flash smoke build and the host dev
    /// directory have no fixed-size card to measure. The SD-card backend returns
    /// the card's raw size (block count × block size). Used-space is derived by
    /// the router from the app's own files rather than the FAT, because
    /// `embedded-sdmmc` doesn't expose free-cluster counts.
    fn capacity_bytes(&mut self) -> Option<u64> {
        None
    }

    /// Read up to `buf.len()` bytes from `path` starting at `offset`, returning
    /// the number read (0 at EOF). Adapters serve map images by calling this in a
    /// loop so a multi-megabyte file streams in constant memory.
    ///
    /// The default implementation reads the whole file and copies the requested
    /// slice — fine for small/RAM-backed stores. Backends over a real filesystem
    /// (the SD card) override it to `seek` instead of re-reading each time.
    fn read_at(&mut self, path: &str, offset: u64, buf: &mut [u8]) -> Result<usize, Self::Error> {
        let data = self.read(path)?;
        let off = offset as usize;
        if off >= data.len() {
            return Ok(0);
        }
        let n = core::cmp::min(buf.len(), data.len() - off);
        buf[..n].copy_from_slice(&data[off..off + n]);
        Ok(n)
    }

    /// Append `chunk` to `path`, creating it if absent. Pass `truncate` on the
    /// first chunk to reset any pre-existing file. Adapters stream a map upload
    /// straight to storage this way, so a large image never lands in RAM whole.
    ///
    /// The default implementation read-modify-writes the whole file; the SD
    /// backend overrides it to append in place.
    fn append_chunk(&mut self, path: &str, chunk: &[u8], truncate: bool) -> Result<(), Self::Error> {
        let mut data = if truncate {
            Vec::new()
        } else {
            self.read(path).unwrap_or_default()
        };
        data.extend_from_slice(chunk);
        self.write(path, &data)
    }
}
