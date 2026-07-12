//! Live WiFi telemetry the setup UI reads on top of the stored config: the
//! connected AP's signal strength (via an esp-wifi FFI the safe API doesn't
//! expose) and a cache of the most recent background network scan. These are
//! device-only extras — the host dev server serves its own mock instead.

use embassy_sync::blocking_mutex::raw::CriticalSectionRawMutex;
use embassy_sync::mutex::Mutex;
use heapless::{String, Vec};

/// Which radio role this firmware booted into.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Hosting the `DnD-Table-Setup` network (no credentials saved yet).
    Ap,
    /// Joined the user's network as a station.
    Sta,
}

/// One nearby access point from the background scan.
#[derive(Clone)]
pub struct ScanEntry {
    pub ssid: String<32>,
    /// Signal strength in dBm (closer to 0 is stronger).
    pub rssi: i8,
    pub channel: u8,
    pub secure: bool,
}

/// The up-to-16 access points seen in the most recent scan. Written by the
/// AP-mode scan task, read by the `/api/wifi/scan` handler.
pub static SCAN: Mutex<CriticalSectionRawMutex, Vec<ScanEntry, 16>> = Mutex::new(Vec::new());

// esp-wifi's safe API surfaces per-AP RSSIs from a scan but not the *connected*
// AP's live RSSI. This symbol lives in the precompiled `libesp_wifi` blob that
// esp-wifi already links, so we bind it directly rather than take an
// `esp-wifi-sys` dependency. Signature matches esp-wifi-sys 0.7:
// `esp_err_t esp_wifi_sta_get_rssi(int *rssi)` — both `esp_err_t` and `c_int`
// are `i32` on Xtensa, and 0 is `ESP_OK`.
extern "C" {
    fn esp_wifi_sta_get_rssi(rssi: *mut i32) -> i32;
}

/// Live RSSI (dBm) of the AP we're joined to, or `None` if unavailable (not
/// connected, or the call failed).
pub fn sta_rssi() -> Option<i32> {
    let mut rssi: i32 = 0;
    let err = unsafe { esp_wifi_sta_get_rssi(&mut rssi as *mut i32) };
    (err == 0).then_some(rssi)
}
