//! WiFi credentials stored on the SD card at [`crate::WIFI_PATH`].
//!
//! The file is a tiny `key=value` text format so a user can create it by hand on
//! the SD card as an alternative to the on-device setup page. Both paths produce
//! the same file. Example:
//!
//! ```text
//! ssid=MyHomeNetwork
//! password=hunter2
//! ```
//!
//! Lines beginning with `#` and blank lines are ignored. Values are taken
//! verbatim after the first `=` (so passwords may contain `=`).
//!
//! An optional `ip=` line requests a fixed IPv4 address (with an optional
//! `/prefix`, e.g. `ip=192.168.1.50/24`). It is a *preference*: the firmware
//! tries to claim it on the LAN and falls back to DHCP if it can't.

use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::Serialize;

/// WiFi status returned by `GET /api/wifi`. The first three fields describe the
/// *saved configuration* (present on every target). The remaining fields are
/// *live runtime* status filled in by the device adapter; on the dev host (which
/// has no radio) they stay `None` and the UI hides them.
#[derive(Serialize, Default)]
pub struct WifiStatusResp {
    /// Whether a network has been configured (credentials saved).
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ssid: Option<String>,
    /// The configured *preferred* static IP, if any (a setting, not the live IP).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip: Option<String>,

    // --- live runtime status (device only) ---
    /// `"ap"` (hosting the setup network) or `"sta"` (joined your network).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    /// `"connected"`, `"connecting"`, `"broadcasting"` (AP), or `"offline"`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// The IP the device actually holds right now (DHCP-assigned or static).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_ip: Option<String>,
    /// Whether the network link is up.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_up: Option<bool>,
    /// Signal strength of the joined network in dBm (STA mode, when connected).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rssi: Option<i32>,

    // --- setup-flow acknowledgement (device only) ---
    /// A human-facing note shown after saving credentials during setup — e.g.
    /// that the setup network is closing and the device is restarting to join
    /// the chosen network. `None` on ordinary status responses / the dev host.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// `Some(true)` when the device accepted new credentials and is about to
    /// reboot to join them, so the UI can warn that the setup network will drop.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rebooting: Option<bool>,
}

/// One nearby network from `GET /api/wifi/scan`.
#[derive(Serialize, Clone)]
pub struct WifiNetwork {
    pub ssid: String,
    /// Signal strength in dBm (higher/closer to 0 is stronger).
    pub rssi: i32,
    /// Whether joining requires a password.
    pub secure: bool,
    pub channel: u8,
}

/// Result of `GET /api/wifi/scan`.
#[derive(Serialize, Default)]
pub struct WifiScanResp {
    /// Networks found, strongest first.
    pub networks: Vec<WifiNetwork>,
    /// Whether this device can actually scan (false on the dev host / when the
    /// STA radio isn't active), so the UI can explain an empty list.
    pub supported: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WifiConfig {
    pub ssid: String,
    pub password: String,
    /// Desired static IPv4 address, e.g. `"192.168.1.50"` or
    /// `"192.168.1.50/24"`. `None` means "always use DHCP".
    pub static_ip: Option<String>,
}

impl WifiConfig {
    pub fn parse(text: &str) -> Option<WifiConfig> {
        let mut ssid: Option<String> = None;
        let mut password: Option<String> = None;
        let mut static_ip: Option<String> = None;

        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            match key.trim().to_ascii_lowercase().as_str() {
                "ssid" => ssid = Some(value.trim().to_string()),
                // Don't trim the password's interior; only strip a trailing CR.
                "password" | "pass" | "psk" => {
                    password = Some(value.trim_matches(['\r', '\n']).to_string())
                }
                "ip" | "static_ip" => {
                    let v = value.trim();
                    if !v.is_empty() {
                        static_ip = Some(v.to_string());
                    }
                }
                _ => {}
            }
        }

        let ssid = ssid?;
        if ssid.is_empty() {
            return None;
        }
        Some(WifiConfig {
            ssid,
            // An open network legitimately has an empty password.
            password: password.unwrap_or_default(),
            static_ip,
        })
    }

    pub fn serialize(&self) -> String {
        let mut s = String::new();
        s.push_str("ssid=");
        s.push_str(&self.ssid);
        s.push('\n');
        s.push_str("password=");
        s.push_str(&self.password);
        s.push('\n');
        if let Some(ip) = &self.static_ip {
            s.push_str("ip=");
            s.push_str(ip);
            s.push('\n');
        }
        s
    }

    /// Parse [`Self::static_ip`] into `([a, b, c, d], prefix_len)`. Returns
    /// `None` if absent or malformed. A missing `/prefix` defaults to `/24`.
    pub fn static_ipv4(&self) -> Option<([u8; 4], u8)> {
        parse_ipv4_cidr(self.static_ip.as_deref()?)
    }
}

/// Parse `"a.b.c.d"` or `"a.b.c.d/prefix"` into octets and a prefix length.
/// Prefix defaults to 24 and is clamped to `0..=32`.
pub fn parse_ipv4_cidr(s: &str) -> Option<([u8; 4], u8)> {
    let s = s.trim();
    let (addr, prefix) = match s.split_once('/') {
        Some((a, p)) => (a, p.trim().parse::<u8>().ok()?.min(32)),
        None => (s, 24),
    };
    let mut octets = [0u8; 4];
    let mut parts = addr.trim().split('.');
    for octet in octets.iter_mut() {
        *octet = parts.next()?.trim().parse::<u8>().ok()?;
    }
    if parts.next().is_some() {
        return None; // more than four octets
    }
    Some((octets, prefix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let cfg = WifiConfig {
            ssid: "MyNet".to_string(),
            password: "p@ss=word".to_string(),
            static_ip: None,
        };
        let parsed = WifiConfig::parse(&cfg.serialize()).unwrap();
        assert_eq!(cfg, parsed);
    }

    #[test]
    fn static_ip_round_trip_and_parse() {
        let cfg = WifiConfig {
            ssid: "MyNet".to_string(),
            password: "secret".to_string(),
            static_ip: Some("192.168.1.50/24".to_string()),
        };
        let parsed = WifiConfig::parse(&cfg.serialize()).unwrap();
        assert_eq!(cfg, parsed);
        assert_eq!(parsed.static_ipv4(), Some(([192, 168, 1, 50], 24)));

        // Bare address defaults to /24; garbage is rejected.
        assert_eq!(parse_ipv4_cidr("10.0.0.9"), Some(([10, 0, 0, 9], 24)));
        assert_eq!(parse_ipv4_cidr("10.0.0.9/8"), Some(([10, 0, 0, 9], 8)));
        assert!(parse_ipv4_cidr("10.0.0").is_none());
        assert!(parse_ipv4_cidr("10.0.0.9.9").is_none());
        assert!(parse_ipv4_cidr("300.0.0.1").is_none());
        assert!(parse_ipv4_cidr("not-an-ip").is_none());
    }

    #[test]
    fn tolerates_comments_and_blanks() {
        let text = "# my network\n\nSSID = HomeWifi \npassword=secret\n";
        let cfg = WifiConfig::parse(text).unwrap();
        assert_eq!(cfg.ssid, "HomeWifi");
        assert_eq!(cfg.password, "secret");
    }

    #[test]
    fn open_network_has_empty_password() {
        let cfg = WifiConfig::parse("ssid=OpenNet\n").unwrap();
        assert_eq!(cfg.password, "");
    }

    #[test]
    fn missing_ssid_is_none() {
        assert!(WifiConfig::parse("password=x\n").is_none());
        assert!(WifiConfig::parse("ssid=\n").is_none());
    }
}
