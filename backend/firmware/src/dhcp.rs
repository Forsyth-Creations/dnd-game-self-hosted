//! A minimal DHCP server for the setup access point.
//!
//! When the device is unconfigured it runs as its own WiFi AP. A phone/laptop
//! joining that AP needs an IP address to reach the setup page, so we hand out
//! leases from `192.168.4.2+` with the device (`192.168.4.1`) as gateway/DNS.
//!
//! This is deliberately tiny and hand-rolled over an embassy-net UDP socket:
//! DHCP is a simple broadcast request/reply, and owning ~120 lines of it is more
//! predictable than pulling in (and version-pinning) a DHCP-server crate for what
//! is only ever a handful of setup clients.

use embassy_net::udp::{PacketMetadata, UdpSocket};
use embassy_net::{IpAddress, IpEndpoint, Stack};

/// The device's own address while in AP mode. Also handed out as gateway + DNS.
pub const AP_ADDR: [u8; 4] = [192, 168, 4, 1];
const MAGIC: [u8; 4] = [0x63, 0x82, 0x53, 0x63];

pub async fn run(stack: Stack<'static>) -> ! {
    let mut rx_meta = [PacketMetadata::EMPTY; 4];
    let mut rx_buf = [0u8; 600];
    let mut tx_meta = [PacketMetadata::EMPTY; 4];
    let mut tx_buf = [0u8; 600];
    let mut pkt = [0u8; 600];

    let mut socket = UdpSocket::new(
        stack,
        &mut rx_meta,
        &mut rx_buf,
        &mut tx_meta,
        &mut tx_buf,
    );
    // Port 67 is the DHCP server port.
    if socket.bind(67).is_err() {
        // If we can't bind, park forever rather than spin.
        loop {
            embassy_time::Timer::after(embassy_time::Duration::from_secs(60)).await;
        }
    }

    loop {
        let (n, _from) = match socket.recv_from(&mut pkt).await {
            Ok(v) => v,
            Err(_) => continue,
        };
        // BOOTP fixed header is 236 bytes, then a 4-byte magic cookie.
        if n < 240 || pkt[236..240] != MAGIC {
            continue;
        }

        let msg_type = match find_option(&pkt[240..n], 53) {
            Some(v) if !v.is_empty() => v[0],
            _ => continue,
        };
        // 1=DISCOVER -> OFFER(2), 3=REQUEST -> ACK(5); ignore the rest.
        let reply_type = match msg_type {
            1 => 2u8,
            3 => 5u8,
            _ => continue,
        };

        // Offer an address derived from the client's MAC (chaddr[0..6]), kept out
        // of the reserved `.0`/`.1`/broadcast slots.
        let host = 2 + (pkt[33] % 200);
        let offered = [AP_ADDR[0], AP_ADDR[1], AP_ADDR[2], host];

        let mut out = [0u8; 300];
        out[0] = 2; // op = BOOTREPLY
        out[1] = 1; // htype = ethernet
        out[2] = 6; // hlen
        out[4..8].copy_from_slice(&pkt[4..8]); // xid echo
        out[10..12].copy_from_slice(&pkt[10..12]); // flags echo
        out[16..20].copy_from_slice(&offered); // yiaddr
        out[20..24].copy_from_slice(&AP_ADDR); // siaddr
        out[28..44].copy_from_slice(&pkt[28..44]); // chaddr echo
        out[236..240].copy_from_slice(&MAGIC);

        let mut i = 240;
        i = put_opt(&mut out, i, 53, &[reply_type]); // message type
        i = put_opt(&mut out, i, 54, &AP_ADDR); // server identifier
        i = put_opt(&mut out, i, 51, &3600u32.to_be_bytes()); // lease time (1h)
        i = put_opt(&mut out, i, 1, &[255, 255, 255, 0]); // subnet mask
        i = put_opt(&mut out, i, 3, &AP_ADDR); // router
        i = put_opt(&mut out, i, 6, &AP_ADDR); // DNS
        out[i] = 255; // end
        i += 1;

        // DHCP replies to a not-yet-configured client go to the broadcast address.
        let dst = IpEndpoint::new(IpAddress::v4(255, 255, 255, 255), 68);
        let _ = socket.send_to(&out[..i], dst).await;
    }
}

fn put_opt(buf: &mut [u8], mut i: usize, code: u8, data: &[u8]) -> usize {
    buf[i] = code;
    buf[i + 1] = data.len() as u8;
    buf[i + 2..i + 2 + data.len()].copy_from_slice(data);
    i += 2 + data.len();
    i
}

/// Find a DHCP option's value by code within the options area.
fn find_option(opts: &[u8], code: u8) -> Option<&[u8]> {
    let mut i = 0;
    while i < opts.len() {
        match opts[i] {
            255 => break,   // end
            0 => i += 1,    // pad
            c => {
                if i + 1 >= opts.len() {
                    break;
                }
                let len = opts[i + 1] as usize;
                if i + 2 + len > opts.len() {
                    break;
                }
                if c == code {
                    return Some(&opts[i + 2..i + 2 + len]);
                }
                i += 2 + len;
            }
        }
    }
    None
}
