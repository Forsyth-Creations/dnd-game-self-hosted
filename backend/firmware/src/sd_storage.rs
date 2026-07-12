//! [`dnd_core::Storage`] backed by a FAT-formatted microSD card via
//! `embedded-sdmmc`.
//!
//! This is the on-device counterpart to the host's `StdStorage`. The logic
//! layer above it is identical across targets, so once this reads and writes the
//! SD card correctly the whole app behaves exactly as it does on the host.
//!
//! Paths are the same logical strings the core uses (`/state.dat`, `/wifi.cfg`,
//! `/maps/<id>.<ext>`). They are kept FAT 8.3-safe on purpose (see
//! [`dnd_core::STATE_PATH`]). Only a single `maps/` subdirectory is used, so the
//! path handling here deliberately supports just root files and `maps/` files.

extern crate alloc;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use dnd_core::Storage;
use embedded_sdmmc::{BlockDevice, Mode, TimeSource, VolumeIdx, VolumeManager};

/// Max open dirs/files carried by the VolumeManager. We only ever nest one level
/// (root + maps), so small numbers are plenty.
pub type Sd<D, T> = VolumeManager<D, T, 4, 4, 1>;

pub struct SdStorage<D: BlockDevice, T: TimeSource> {
    vm: Sd<D, T>,
}

/// A logical path decomposed into an optional single subdirectory and a file.
struct Parts<'a> {
    dir: Option<&'a str>,
    file: &'a str,
}

fn split(path: &str) -> Parts<'_> {
    let p = path.trim_start_matches('/');
    match p.split_once('/') {
        Some((dir, file)) => Parts {
            dir: Some(dir),
            file,
        },
        None => Parts { dir: None, file: p },
    }
}

impl<D: BlockDevice, T: TimeSource> SdStorage<D, T> {
    pub fn new(vm: Sd<D, T>) -> Self {
        Self { vm }
    }

    /// Open volume 0's root, then descend into `parts.dir` if present, run `f`
    /// with the containing directory and the target file name.
    fn with_dir<R>(
        &mut self,
        parts: &Parts,
        create_dir: bool,
        f: impl FnOnce(&mut embedded_sdmmc::Directory<D, T, 4, 4, 1>, &str) -> Result<R, SdError<D>>,
    ) -> Result<R, SdError<D>> {
        // embedded-sdmmc's RAII handles take `&mut self`, so every handle here is
        // `mut` and the callback receives the directory by `&mut`.
        let mut volume = self.vm.open_volume(VolumeIdx(0)).map_err(SdError)?;
        let mut root = volume.open_root_dir().map_err(SdError)?;
        match parts.dir {
            None => f(&mut root, parts.file),
            Some(dir) => {
                if create_dir && root.open_dir(dir).is_err() {
                    root.make_dir_in_dir(dir).map_err(SdError)?;
                }
                let mut sub = root.open_dir(dir).map_err(SdError)?;
                f(&mut sub, parts.file)
            }
        }
    }
}

/// Wrapper so we can implement `Debug` for the associated `Storage::Error`.
pub struct SdError<D: BlockDevice>(embedded_sdmmc::Error<D::Error>);

impl<D: BlockDevice> core::fmt::Debug for SdError<D> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "SdError({:?})", self.0)
    }
}

impl<D: BlockDevice, T: TimeSource> Storage for SdStorage<D, T> {
    type Error = SdError<D>;

    fn read(&mut self, path: &str) -> Result<Vec<u8>, Self::Error> {
        let parts = split(path);
        self.with_dir(&parts, false, |dir, name| {
            let mut file = dir.open_file_in_dir(name, Mode::ReadOnly).map_err(SdError)?;
            let mut out = Vec::new();
            let mut buf = [0u8; 512];
            loop {
                let n = file.read(&mut buf).map_err(SdError)?;
                if n == 0 {
                    break;
                }
                out.extend_from_slice(&buf[..n]);
            }
            Ok(out)
        })
    }

    fn write(&mut self, path: &str, data: &[u8]) -> Result<(), Self::Error> {
        let parts = split(path);
        self.with_dir(&parts, true, |dir, name| {
            let mut file = dir
                .open_file_in_dir(name, Mode::ReadWriteCreateOrTruncate)
                .map_err(SdError)?;
            file.write(data).map_err(SdError)?;
            Ok(())
        })
    }

    fn exists(&mut self, path: &str) -> bool {
        let parts = split(path);
        self.with_dir(&parts, false, |dir, name| {
            Ok(dir.open_file_in_dir(name, Mode::ReadOnly).is_ok())
        })
        .unwrap_or(false)
    }

    fn remove(&mut self, path: &str) -> Result<(), Self::Error> {
        let parts = split(path);
        self.with_dir(&parts, false, |dir, name| {
            match dir.delete_file_in_dir(name) {
                Ok(()) => Ok(()),
                // Deleting a missing file is not an error (idempotent).
                Err(embedded_sdmmc::Error::NotFound) => Ok(()),
                Err(e) => Err(SdError(e)),
            }
        })
    }

    fn list(&mut self, dir: &str) -> Result<Vec<String>, Self::Error> {
        // `dir` is like "/maps"; treat it as a directory with no file component.
        let parts = Parts {
            dir: Some(dir.trim_start_matches('/')),
            file: "",
        };
        let mut names = Vec::new();
        let res = self.with_dir(&parts, false, |d, _| {
            d.iterate_dir(|entry| {
                if !entry.attributes.is_directory() {
                    names.push(short_name(&entry.name));
                }
            })
            .map_err(SdError)
        });
        match res {
            Ok(()) => Ok(names),
            // A missing maps dir just means no maps yet.
            Err(_) => Ok(Vec::new()),
        }
    }

    fn size(&mut self, path: &str) -> Result<u64, Self::Error> {
        let parts = split(path);
        self.with_dir(&parts, false, |dir, name| {
            let file = dir.open_file_in_dir(name, Mode::ReadOnly).map_err(SdError)?;
            Ok(file.length() as u64)
        })
    }

    /// Raw capacity of the card = block count × 512-byte block. `embedded-sdmmc`
    /// keeps its free-cluster counts private, so this is the only card-level
    /// figure we can read here; the router derives used/free from the app's own
    /// files. Returns `None` if the card can't report its block count.
    fn capacity_bytes(&mut self) -> Option<u64> {
        let blocks = self.vm.device().num_blocks().ok()?;
        Some(blocks.0 as u64 * embedded_sdmmc::Block::LEN as u64)
    }

    /// Seek + read a chunk (overrides the trait default, which would re-read the
    /// whole file each call). Serving a map calls this in a loop — read a chunk,
    /// release the SD lock, write it to the socket, repeat — so a multi-megabyte
    /// map streams in constant memory (the ESP32 has no PSRAM to hold it whole).
    fn read_at(&mut self, path: &str, offset: u64, buf: &mut [u8]) -> Result<usize, Self::Error> {
        let parts = split(path);
        self.with_dir(&parts, false, |dir, name| {
            let mut file = dir.open_file_in_dir(name, Mode::ReadOnly).map_err(SdError)?;
            if offset > 0 {
                file.seek_from_start(offset as u32).map_err(SdError)?;
            }
            let n = file.read(buf).map_err(SdError)?;
            Ok(n)
        })
    }

    /// Append in place (overrides the read-modify-write trait default). This is
    /// how a map upload streams straight to the SD card as the request body
    /// arrives, avoiding buffering the whole image.
    fn append_chunk(&mut self, path: &str, chunk: &[u8], truncate: bool) -> Result<(), Self::Error> {
        let parts = split(path);
        let mode = if truncate {
            Mode::ReadWriteCreateOrTruncate
        } else {
            Mode::ReadWriteCreateOrAppend
        };
        self.with_dir(&parts, true, |dir, name| {
            let mut file = dir.open_file_in_dir(name, mode).map_err(SdError)?;
            file.write(chunk).map_err(SdError)?;
            Ok(())
        })
    }
}

fn short_name(name: &embedded_sdmmc::ShortFileName) -> String {
    // Render as "BASE.EXT" (lowercased to match how the core stores map paths).
    name.to_string().to_ascii_lowercase()
}
