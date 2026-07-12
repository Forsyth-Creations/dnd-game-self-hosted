//! [`dnd_core::Storage`] backed by a local directory. This is the host stand-in
//! for the ESP32's SD card, letting us develop and test the whole server in a
//! browser with no hardware.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use dnd_core::Storage;

pub struct StdStorage {
    root: PathBuf,
}

impl StdStorage {
    /// Create storage rooted at `root`, ensuring it and the maps dir exist.
    pub fn new(root: impl AsRef<Path>) -> io::Result<Self> {
        let root = root.as_ref().to_path_buf();
        fs::create_dir_all(&root)?;
        // Mirror the SD card layout so map paths resolve.
        fs::create_dir_all(root.join("maps"))?;
        Ok(Self { root })
    }

    /// Resolve a logical storage path (e.g. `/maps/1.png`) to a real filesystem
    /// path under the root, guarding against traversal outside it.
    pub fn full_path(&self, logical: &str) -> PathBuf {
        let mut p = self.root.clone();
        for part in logical.split('/') {
            match part {
                "" | "." => continue,
                // Refuse to climb above the root.
                ".." => continue,
                other => p.push(other),
            }
        }
        p
    }

    fn ensure_parent(&self, path: &Path) -> io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        Ok(())
    }
}

impl Storage for StdStorage {
    type Error = io::Error;

    fn read(&mut self, path: &str) -> Result<Vec<u8>, Self::Error> {
        fs::read(self.full_path(path))
    }

    fn write(&mut self, path: &str, data: &[u8]) -> Result<(), Self::Error> {
        let full = self.full_path(path);
        self.ensure_parent(&full)?;
        fs::write(full, data)
    }

    fn exists(&mut self, path: &str) -> bool {
        self.full_path(path).exists()
    }

    fn remove(&mut self, path: &str) -> Result<(), Self::Error> {
        match fs::remove_file(self.full_path(path)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }

    fn list(&mut self, dir: &str) -> Result<Vec<String>, Self::Error> {
        let mut names = Vec::new();
        let full = self.full_path(dir);
        if !full.exists() {
            return Ok(names);
        }
        for entry in fs::read_dir(full)? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                if let Some(name) = entry.file_name().to_str() {
                    names.push(name.to_string());
                }
            }
        }
        Ok(names)
    }

    fn size(&mut self, path: &str) -> Result<u64, Self::Error> {
        Ok(fs::metadata(self.full_path(path))?.len())
    }
}
