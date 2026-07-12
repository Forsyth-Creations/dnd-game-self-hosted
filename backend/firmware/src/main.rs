//! ESP32 firmware entry point: bring up the SD card and WiFi, then serve the
//! DnD app (which is embedded in the binary — see [`assets`]).
//!
//! Boot flow:
//! 1. Init heap (esp-alloc), peripherals, and the embassy time driver.
//! 2. Mount the microSD card over SPI and build [`SdStorage`] (maps + state).
//! 3. Load any persisted game from `/state.dat`.
//! 4. Read `/wifi.cfg`. Absent/invalid → start a **SoftAP** (`DnD-Table-Setup`)
//!    with a DHCP server and serve the setup page. Present → connect as a
//!    **station** and serve the app on the LAN.
//! 5. Run the embassy-net stack + HTTP server ([`crate::http::serve`]), which
//!    delegates every request to `dnd-core` — identical behavior to the host.
//!
//! ## Version note
//!
//! This targets **esp-hal 0.23 / esp-wifi 0.12 / embassy-net 0.6 / embedded-sdmmc
//! 0.8** and follows the upstream esp-wifi `embassy_dhcp` (STA) and
//! `embassy_access_point` (AP) examples. It **compiles and links** into a valid
//! ESP32 image with the `esp` toolchain (`scripts/release.sh`). It has not been
//! run on hardware here, so the remaining unknowns are runtime, not build-time:
//! the SPI pins below must match your SD wiring (`VERIFY(board)`), and the
//! WiFi/SD bring-up should be smoke-tested on a real device.
#![no_std]
#![no_main]

extern crate alloc;

mod assets;
mod dhcp;
#[cfg(not(feature = "sd"))]
mod flash_storage;
mod http;
mod net_status;
#[cfg(feature = "sd")]
mod sd_storage;

use alloc::string::String;

use dnd_core::wifi::WifiConfig;
use dnd_core::{AppState, Rng, Storage};
use embassy_executor::Spawner;
use embassy_net::tcp::{ConnectError, TcpSocket};
use embassy_net::{
    Config, ConfigV4, IpAddress, Ipv4Address, Ipv4Cidr, Runner, Stack, StackResources,
    StaticConfigV4,
};
use embassy_sync::blocking_mutex::raw::CriticalSectionRawMutex;
use embassy_sync::signal::Signal;
use embassy_time::{Duration, Timer};
use esp_backtrace as _;
use esp_hal::rng::Rng as HwRng;
use esp_hal::timer::timg::TimerGroup;
use esp_wifi::wifi::{
    AccessPointConfiguration, AuthMethod, ClientConfiguration, Configuration, WifiApDevice,
    WifiController, WifiDevice, WifiEvent, WifiStaDevice,
};
use esp_wifi::EspWifiController;
use static_cell::StaticCell;

use crate::net_status::Mode;

// --- SD-only imports (SPI-attached microSD, `--features sd`) ---------------
#[cfg(feature = "sd")]
use embedded_hal_bus::spi::ExclusiveDevice;
#[cfg(feature = "sd")]
use embedded_sdmmc::{SdCard, TimeSource, Timestamp, VolumeManager};
#[cfg(feature = "sd")]
use esp_hal::delay::Delay;
// Used unconditionally for the onboard status LED; also for the SD chip-select.
use esp_hal::gpio::{Level, Output};
#[cfg(feature = "sd")]
use esp_hal::spi::master::{Config as SpiConfig, Spi};
#[cfg(feature = "sd")]
use esp_hal::spi::Mode as SpiMode;
#[cfg(feature = "sd")]
use fugit::RateExtU32; // provides `.kHz()` on integer literals (was in esp_hal::prelude)

#[cfg(not(feature = "sd"))]
use crate::flash_storage::FlashStorage;
use crate::http::{AppCtx, SharedCtx};
#[cfg(feature = "sd")]
use crate::sd_storage::SdStorage;

const AP_SSID: &str = "DnD-Table-Setup";
const HTTP_PORT: u16 = 80;

/// Consecutive failed join attempts before we give up on the saved network,
/// blink the onboard LED, and drop back to setup mode.
const MAX_JOIN_TRIES: u32 = 10;

/// Onboard-LED patterns, requested via [`LED_SIGNAL`] and played by
/// [`led_task`], which is the sole owner of the LED pin.
#[derive(Clone, Copy)]
pub(crate) enum LedPattern {
    /// Two quick blinks — a player just joined the game.
    JoinFlash,
    /// ~3s of rapid blinking — couldn't join WiFi, returning to setup.
    Failure,
}

/// Latch for the next LED pattern to play. Signalled from the HTTP layer (on a
/// join) and from the join-failure path; consumed by [`led_task`]. Only the most
/// recent request is kept, which is fine for these brief, non-queued blips.
pub(crate) static LED_SIGNAL: Signal<CriticalSectionRawMutex, LedPattern> = Signal::new();

// --- selected storage backend --------------------------------------------
// `--features sd`: FAT microSD over SPI (the product image). Default: a
// flash-backed store that keeps game state in RAM and persists only the WiFi
// config to flash — a no-hardware smoke-test image.
#[cfg(feature = "sd")]
type SdSpiBus = Spi<'static, esp_hal::Blocking>;
#[cfg(feature = "sd")]
type SdSpiDevice = ExclusiveDevice<SdSpiBus, Output<'static>, Delay>;
#[cfg(feature = "sd")]
type SdDev = SdCard<SdSpiDevice, Delay>;
#[cfg(feature = "sd")]
type StorageImpl = SdStorage<SdDev, FixedClock>;
#[cfg(not(feature = "sd"))]
type StorageImpl = FlashStorage;
type Ctx = SharedCtx<StorageImpl>;

// --- statics (own the 'static data the async tasks borrow) ----------------
// esp-alloc 0.6 already registers the `#[global_allocator]` (`esp_alloc::HEAP`);
// we just donate a region of internal RAM to it below.
static CTX: StaticCell<Ctx> = StaticCell::new();
static ESP_WIFI: StaticCell<EspWifiController<'static>> = StaticCell::new();
// The socket set must hold every socket alive at once. embassy-net's `dns`
// feature keeps one DNS socket in the set, so add that to our own sockets:
//   STA: 3 HTTP + DHCP client + DNS + a transient gateway-probe socket
//        (`sta_ip_fallback`) ⇒ up to 7, so 8 with headroom.
//   AP:  3 HTTP + DHCP-server UDP + DNS ⇒ 5, so 6 with headroom.
// (Undersizing panics at runtime with "adding a socket to a full SocketSet".)
static STA_RESOURCES: StaticCell<StackResources<8>> = StaticCell::new();
static AP_RESOURCES: StaticCell<StackResources<6>> = StaticCell::new();
// In AP (setup) mode we bring the radio up as AP+STA so we can scan for nearby
// networks while still hosting the setup network. We never run an IP stack on
// the STA side (clients talk to the AP), but the STA `WifiDevice` must outlive
// boot so the interface stays up for `scan_n_async` — park it here.
static STA_DEVICE: StaticCell<WifiDevice<'static, WifiStaDevice>> = StaticCell::new();

fn init_heap() {
    const HEAP_SIZE: usize = 96 * 1024;
    static mut HEAP: [u8; HEAP_SIZE] = [0; HEAP_SIZE];
    unsafe {
        esp_alloc::HEAP.add_region(esp_alloc::HeapRegion::new(
            core::ptr::addr_of_mut!(HEAP) as *mut u8,
            HEAP_SIZE,
            esp_alloc::MemoryCapability::Internal.into(),
        ));
    }
}

/// embedded-sdmmc needs a clock; without an RTC we hand it a fixed timestamp.
/// File mtimes all read as this epoch — irrelevant for our use.
#[cfg(feature = "sd")]
struct FixedClock;
#[cfg(feature = "sd")]
impl TimeSource for FixedClock {
    fn get_timestamp(&self) -> Timestamp {
        Timestamp {
            year_since_1970: 55, // 2025
            zero_indexed_month: 0,
            zero_indexed_day: 0,
            hours: 0,
            minutes: 0,
            seconds: 0,
        }
    }
}

#[esp_hal_embassy::main]
async fn main(spawner: Spawner) {
    init_heap();
    esp_println::logger::init_logger_from_env();

    let peripherals = esp_hal::init(esp_hal::Config::default());

    let timg0 = TimerGroup::new(peripherals.TIMG0);
    esp_hal_embassy::init(timg0.timer0);

    // --- 1. Storage backend -------------------------------------------------
    // Pins/clock come from `sd.toml` via build.rs (generated `sd_pins.rs`), so the
    // SD wiring is configured without editing this file. Start slow for reliable
    // card init; raise `freq_khz` in sd.toml once mounting works.
    #[cfg(feature = "sd")]
    let mut storage = {
        // Pin/clock choices come from sd.toml via build.rs (a tuple expression).
        let (sck, mosi, miso, cs, sd_freq_khz) = include!(concat!(env!("OUT_DIR"), "/sd_pins.rs"));
        let delay = Delay::new();
        let spi = Spi::new(
            peripherals.SPI2,
            SpiConfig::default()
                .with_frequency(sd_freq_khz.kHz())
                .with_mode(SpiMode::_0),
        )
        .unwrap()
        .with_sck(sck)
        .with_mosi(mosi)
        .with_miso(miso);
        let cs = Output::new(cs, Level::High);
        let sd_spi = ExclusiveDevice::new(spi, cs, delay).unwrap();
        let sdcard = SdCard::new(sd_spi, delay);
        SdStorage::new(VolumeManager::new(sdcard, FixedClock))
    };

    // Smoke-test image: no SD card. WiFi creds persist to flash; state is in RAM.
    #[cfg(not(feature = "sd"))]
    let mut storage = {
        log::info!("storage: flash-backed (no SD; --features sd for the SD image)");
        FlashStorage::new()
    };

    // SD self-test: probe the card up front so a provisioning failure (the
    // symptom: "can't save wifi") shows a specific cause in the boot log rather
    // than only surfacing later as a 500 from the setup page.
    //
    // embedded-sdmmc mounts ONLY cards with an MBR partition table whose first
    // partition is FAT16/FAT32 (type 0x06/0x0B/0x0C/0x0E). Two common failures:
    //   * "Partition type not supported" / "Invalid MBR signature" — the card is
    //     partition-less ("superfloppy", e.g. `mkfs.vfat /dev/sdX`) or exFAT.
    //     Fix: reformat FAT32 INSIDE a partition — use the official SD Card
    //     Formatter, or `parted /dev/sdX mklabel msdos` then
    //     `mkfs.vfat -F32 /dev/sdX1` (partition, NOT the whole device).
    //   * a DeviceError — check the SPI wiring / pins in sd.toml.
    #[cfg(feature = "sd")]
    {
        const PROBE: &str = "/sdprobe.tmp";
        match storage.write(PROBE, b"sdok") {
            Ok(()) => match storage.read(PROBE) {
                Ok(b) => log::info!("SD self-test OK: wrote + read back {} bytes", b.len()),
                Err(e) => log::error!("SD self-test: write OK but READ failed: {e:?}"),
            },
            Err(e) => log::error!(
                "SD self-test: mount/write FAILED: {e:?}. The card needs an MBR \
                 partition table with a FAT16/FAT32 partition. 'Partition type not \
                 supported' = partition-less/exFAT card: reformat as FAT32 inside a \
                 partition (SD Card Formatter, or parted mklabel msdos + \
                 mkfs.vfat -F32 /dev/sdX1). Otherwise check SPI pins in sd.toml."
            ),
        }
        let _ = storage.remove(PROBE);
    }

    // --- 2 & 3. Persisted state + WiFi config from SD ----------------------
    let state = load_state(&mut storage);
    let wifi_cfg = read_wifi_config(&mut storage);

    // --- RNG (seed for dice/tokens, and the esp-wifi radio) ----------------
    let mut hw_rng = HwRng::new(peripherals.RNG);
    let seed = ((hw_rng.random() as u64) << 32) | hw_rng.random() as u64;

    let timg1 = TimerGroup::new(peripherals.TIMG1);
    let esp_wifi = ESP_WIFI.init(
        esp_wifi::init(timg1.timer0, hw_rng, peripherals.RADIO_CLK)
            .expect("esp-wifi init"),
    );

    let ctx: &'static Ctx = CTX.init(embassy_sync::mutex::Mutex::new(AppCtx {
        state,
        rng: Rng::new(seed),
        storage,
    }));

    // --- 4 & 5. WiFi + net stack + HTTP ------------------------------------
    match wifi_cfg {
        Some(cfg) => {
            startup_banner(
                "JOINING YOUR WIFI",
                &cfg.ssid,
                "the app's address (http://<ip>/) is printed below once connected",
            );
            let (device, controller) =
                esp_wifi::wifi::new_with_mode(esp_wifi, peripherals.WIFI, WifiStaDevice)
                    .expect("wifi sta"); // runtime-untested on hardware
            let resources = STA_RESOURCES.init(StackResources::new());
            // Honor a user-requested static IP if present; otherwise DHCP. A
            // static address is only a *preference* — `sta_ip_fallback` reverts
            // to DHCP if it turns out to be unusable on this LAN.
            let net_config = match cfg.static_ipv4() {
                Some((oct, prefix)) => {
                    log::info!("STA requesting static IP {}.{}.{}.{}/{prefix}", oct[0], oct[1], oct[2], oct[3]);
                    Config::ipv4_static(static_config(oct, prefix))
                }
                None => Config::dhcpv4(Default::default()),
            };
            let has_static = cfg.static_ipv4().is_some();
            let (stack, runner) = embassy_net::new(device, net_config, resources, seed);
            spawner.spawn(sta_net_task(runner)).ok();
            // Onboard LED (GPIO2 on the ELEGOO/DevKitC boards — VERIFY(board)),
            // owned solely by led_task, which blinks on player joins and on a
            // join failure.
            let led = Output::new(peripherals.GPIO2, Level::Low);
            spawner.spawn(led_task(led)).ok();
            spawner
                .spawn(sta_connection(
                    controller,
                    to_heapless(&cfg.ssid),
                    to_heapless(&cfg.password),
                    ctx,
                ))
                .ok();
            if has_static {
                spawner.spawn(sta_ip_fallback(stack)).ok();
            }
            // Announce the IP in the log as soon as the stack has one, so it's
            // obvious where to reach the app without hunting for the address.
            spawner.spawn(report_ip(stack)).ok();
            spawn_http(&spawner, stack, ctx, Mode::Sta);
        }
        None => {
            startup_banner(
                "JOIN THIS WIFI NETWORK TO SET UP",
                AP_SSID,
                "then open http://192.168.4.1/#setup in a browser",
            );
            // AP+STA: the AP device hosts the setup network; the STA device is
            // kept alive only so the background scan task can enumerate nearby
            // networks for the setup page.
            let (device, sta_device, controller) =
                esp_wifi::wifi::new_ap_sta(esp_wifi, peripherals.WIFI).expect("wifi ap+sta");
            let _sta_device: &'static mut _ = STA_DEVICE.init(sta_device);
            let resources = AP_RESOURCES.init(StackResources::new());
            let ap_config = Config::ipv4_static(StaticConfigV4 {
                address: Ipv4Cidr::new(
                    Ipv4Address::new(dhcp::AP_ADDR[0], dhcp::AP_ADDR[1], dhcp::AP_ADDR[2], dhcp::AP_ADDR[3]),
                    24,
                ),
                gateway: Some(Ipv4Address::new(
                    dhcp::AP_ADDR[0], dhcp::AP_ADDR[1], dhcp::AP_ADDR[2], dhcp::AP_ADDR[3],
                )),
                dns_servers: Default::default(),
            });
            let (stack, runner) = embassy_net::new(device, ap_config, resources, seed);
            spawner.spawn(ap_net_task(runner)).ok();
            spawner.spawn(ap_scan_control(controller)).ok();
            spawner.spawn(dhcp_server(stack)).ok();
            spawn_http(&spawner, stack, ctx, Mode::Ap);
        }
    }
}

/// Log a hard-to-miss banner naming the WiFi network the user should join. The
/// bootloader prints a wall of text, so the one line that actually matters — the
/// network name — is boxed off on its own.
fn startup_banner(title: &str, network: &str, hint: &str) {
    log::info!("");
    log::info!("==================================================");
    log::info!("  {title}");
    log::info!("  WiFi network:  {network}");
    log::info!("  {hint}");
    log::info!("==================================================");
    log::info!("");
}

fn spawn_http(spawner: &Spawner, stack: Stack<'static>, ctx: &'static Ctx, mode: Mode) {
    // A few concurrent connections (each task owns its socket buffers). The pool
    // size on `http_task` must be at least this many.
    for _ in 0..http::WORKERS {
        spawner.spawn(http_task(stack, ctx, mode)).ok();
    }
}

// --------------------------------------------------------------------------
// Tasks (embassy tasks can't be generic, so AP/STA have concrete variants)
// --------------------------------------------------------------------------

#[embassy_executor::task(pool_size = 3)]
async fn http_task(stack: Stack<'static>, ctx: &'static Ctx, mode: Mode) -> ! {
    http::serve(stack, ctx, HTTP_PORT, mode).await
}

#[embassy_executor::task]
async fn sta_net_task(mut runner: Runner<'static, WifiDevice<'static, WifiStaDevice>>) -> ! {
    runner.run().await
}

/// Announce the STA IP address once the network stack has one, so the boot log
/// shows exactly where to reach the app (`http://<ip>/`). The address arrives a
/// few seconds after the WiFi associates (DHCP), and can change later — on a
/// DHCP renewal, or if [`sta_ip_fallback`] gives up a bad static IP for DHCP —
/// so this re-announces every time the address comes (back) up rather than
/// logging only once.
#[embassy_executor::task]
async fn report_ip(stack: Stack<'static>) -> ! {
    loop {
        stack.wait_config_up().await;
        if let Some(cfg) = stack.config_v4() {
            let ip = cfg.address.address();
            log::info!("");
            log::info!("==================================================");
            log::info!("  THE ADVENTURER'S TABLE IS ONLINE");
            log::info!("  Open  http://{ip}/  on the same WiFi network");
            log::info!("==================================================");
            log::info!("");
        }
        // Block until the address goes away (link drop / DHCP change), then loop
        // to announce whatever address we get next.
        stack.wait_config_down().await;
        log::info!("network address lost — waiting to reconnect…");
    }
}

/// Build a static IPv4 config for `octets/prefix`, deriving the conventional
/// `.1`-of-subnet gateway (also used as the DNS server).
fn static_config(octets: [u8; 4], prefix: u8) -> StaticConfigV4 {
    let address = Ipv4Address::new(octets[0], octets[1], octets[2], octets[3]);
    let gateway = gateway_for(octets, prefix);
    let mut dns_servers = heapless::Vec::new();
    let _ = dns_servers.push(gateway);
    StaticConfigV4 {
        address: Ipv4Cidr::new(address, prefix),
        gateway: Some(gateway),
        dns_servers,
    }
}

/// The conventional router address for a subnet: network base with host bits
/// cleared, then `| 1` (e.g. `192.168.1.50/24` → `192.168.1.1`).
fn gateway_for(octets: [u8; 4], prefix: u8) -> Ipv4Address {
    let addr = u32::from_be_bytes(octets);
    let mask = if prefix == 0 { 0 } else { u32::MAX << (32 - prefix as u32) };
    let gw = (addr & mask) | 1;
    let b = gw.to_be_bytes();
    Ipv4Address::new(b[0], b[1], b[2], b[3])
}

/// Verify a requested static IP actually works on this LAN and, if not, fall
/// back to DHCP so the device stays reachable. We wait for the link, then probe
/// the gateway; if nothing answers after a few tries (address already taken,
/// wrong subnet, …) we hand the stack to DHCP. Untested on hardware.
#[embassy_executor::task]
async fn sta_ip_fallback(stack: Stack<'static>) {
    stack.wait_link_up().await;
    let Some(gateway) = stack.config_v4().and_then(|c| c.gateway) else {
        return;
    };
    for _ in 0..3 {
        if gateway_reachable(stack, gateway).await {
            log::info!("static IP is reachable — keeping it");
            return;
        }
        Timer::after(Duration::from_secs(2)).await;
    }
    log::warn!("static IP unreachable; falling back to DHCP");
    stack.set_config_v4(ConfigV4::Dhcp(Default::default()));
}

/// True if the gateway responds at all. A refused connection (RST) still proves
/// the host is on the wire, so we treat that as reachable; only a timeout / no
/// route counts as unreachable.
async fn gateway_reachable(stack: Stack<'static>, gateway: Ipv4Address) -> bool {
    let mut rx = [0u8; 256];
    let mut tx = [0u8; 256];
    for port in [53u16, 80] {
        let mut socket = TcpSocket::new(stack, &mut rx, &mut tx);
        socket.set_timeout(Some(Duration::from_secs(2)));
        match socket.connect((IpAddress::Ipv4(gateway), port)).await {
            Ok(()) | Err(ConnectError::ConnectionReset) => {
                socket.close();
                return true;
            }
            Err(_) => {}
        }
    }
    false
}

#[embassy_executor::task]
async fn ap_net_task(mut runner: Runner<'static, WifiDevice<'static, WifiApDevice>>) -> ! {
    runner.run().await
}

#[embassy_executor::task]
async fn dhcp_server(stack: Stack<'static>) -> ! {
    dhcp::run(stack).await
}

/// Keep the station connected, reconnecting on drop. Mirrors the esp-wifi
/// `embassy_dhcp` example, plus a giving-up path: after [`MAX_JOIN_TRIES`]
/// consecutive failures to join (wrong password, network gone, out of range) we
/// blink the onboard LED and reboot back into setup mode so the user can fix it.
/// A successful connection resets the counter, so a passing blip of packet loss
/// won't tip us over.
#[embassy_executor::task]
async fn sta_connection(
    mut controller: WifiController<'static>,
    ssid: heapless::String<32>,
    password: heapless::String<64>,
    ctx: &'static Ctx,
) {
    let mut failures = 0u32;
    loop {
        // (Re)configure and start the radio if it isn't already running.
        if !matches!(controller.is_started(), Ok(true)) {
            let client = Configuration::Client(ClientConfiguration {
                ssid: ssid.clone(),
                password: password.clone(),
                ..Default::default()
            });
            if let Err(e) = controller.set_configuration(&client) {
                log::warn!("set_configuration: {e:?}");
            }
            if let Err(e) = controller.start_async().await {
                failures += 1;
                log::warn!("wifi start failed (attempt {failures}/{MAX_JOIN_TRIES}): {e:?}");
                if failures >= MAX_JOIN_TRIES {
                    give_up_to_setup(ctx).await;
                }
                Timer::after(Duration::from_secs(3)).await;
                continue;
            }
        }
        match controller.connect_async().await {
            Ok(()) => {
                log::info!("WiFi connected");
                failures = 0;
                // CRITICAL: block here until the link actually drops rather than
                // looping back to reconnect. `connect_async` returns immediately
                // when already associated, so spinning on it floods the *blocking*
                // serial logger and starves the net/HTTP tasks — which throttles
                // asset serving to a crawl and resets large downloads. Waiting on
                // the disconnect event keeps this task idle while connected.
                controller.wait_for_event(WifiEvent::StaDisconnected).await;
                log::warn!("WiFi disconnected; reconnecting");
                Timer::after(Duration::from_secs(3)).await;
            }
            Err(e) => {
                failures += 1;
                log::warn!("connect failed (attempt {failures}/{MAX_JOIN_TRIES}): {e:?}");
                if failures >= MAX_JOIN_TRIES {
                    give_up_to_setup(ctx).await;
                }
                Timer::after(Duration::from_secs(3)).await;
            }
        }
    }
}

/// Couldn't join the saved network after [`MAX_JOIN_TRIES`]: blink the onboard
/// LED as a visible failure signal, drop the saved credentials so the next boot
/// comes up hosting the setup network, and reboot. Diverges — it always reboots.
async fn give_up_to_setup(ctx: &'static Ctx) -> ! {
    log::warn!("could not join WiFi after {MAX_JOIN_TRIES} tries; returning to setup mode");
    // Ask led_task for the failure blink and give it time to play (~3s).
    LED_SIGNAL.signal(LedPattern::Failure);
    Timer::after(Duration::from_millis(3400)).await;
    // Forget the credentials so boot comes up in setup (AP) mode, not straight
    // back into this failing STA loop. On the no-SD build this also erases the
    // flash copy (see `FlashStorage::remove`).
    {
        let mut guard = ctx.lock().await;
        let _ = guard.storage.remove(dnd_core::WIFI_PATH);
    }
    Timer::after(Duration::from_millis(200)).await;
    esp_hal::reset::software_reset();
    // software_reset() is declared `-> ()` but never returns; park so this
    // `-> !` function can't fall through.
    loop {
        Timer::after(Duration::from_secs(1)).await;
    }
}

/// Sole owner of the onboard LED. Plays whatever pattern [`LED_SIGNAL`] last
/// requested — a quick double-blink when a player joins, a long blink when we're
/// giving up on WiFi. Idle (LED off) the rest of the time.
#[embassy_executor::task]
async fn led_task(mut led: Output<'static>) -> ! {
    loop {
        match LED_SIGNAL.wait().await {
            LedPattern::JoinFlash => {
                for _ in 0..2 {
                    led.set_high();
                    Timer::after(Duration::from_millis(120)).await;
                    led.set_low();
                    Timer::after(Duration::from_millis(120)).await;
                }
            }
            LedPattern::Failure => {
                for _ in 0..20 {
                    led.toggle();
                    Timer::after(Duration::from_millis(150)).await;
                }
                led.set_low();
            }
        }
    }
}

/// Bring up the SoftAP (in AP+STA mode) and then keep a fresh list of nearby
/// networks in [`net_status::SCAN`] for the setup page. The scan uses the STA
/// side of the radio; it briefly channel-hops, momentarily interrupting AP
/// clients, which is fine for a one-time setup flow. Untested on hardware.
#[embassy_executor::task]
async fn ap_scan_control(mut controller: WifiController<'static>) {
    // Mixed = AP (hosting setup) + STA (idle, used only for scanning).
    let cfg = Configuration::Mixed(
        ClientConfiguration::default(),
        AccessPointConfiguration {
            ssid: AP_SSID.try_into().expect("ssid fits"),
            ..Default::default()
        },
    );
    if let Err(e) = controller.set_configuration(&cfg) {
        log::warn!("ap/sta set_configuration: {e:?}");
    }
    if let Err(e) = controller.start_async().await {
        log::warn!("ap start: {e:?}");
    }
    log::info!("SoftAP up (AP+STA; scanning for nearby networks)");

    loop {
        match controller.scan_n_async::<16>().await {
            Ok((aps, count)) => {
                log::info!("scan: {count} network(s) nearby");
                let mut cache = net_status::SCAN.lock().await;
                cache.clear();
                for ap in aps.iter() {
                    if ap.ssid.is_empty() {
                        continue; // hidden network — nothing for the user to tap
                    }
                    let secure = !matches!(ap.auth_method, None | Some(AuthMethod::None));
                    let _ = cache.push(net_status::ScanEntry {
                        ssid: ap.ssid.clone(),
                        rssi: ap.signal_strength,
                        channel: ap.channel,
                        secure,
                    });
                }
            }
            Err(e) => log::warn!("scan failed: {e:?}"),
        }
        Timer::after(Duration::from_secs(20)).await;
    }
}

// --------------------------------------------------------------------------
// Storage helpers (target-agnostic)
// --------------------------------------------------------------------------

fn load_state<S: Storage>(storage: &mut S) -> AppState {
    match storage.read(dnd_core::STATE_PATH) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
            log::warn!("state.dat unreadable; starting fresh");
            AppState::new()
        }),
        Err(_) => AppState::new(),
    }
}

fn read_wifi_config<S: Storage>(storage: &mut S) -> Option<WifiConfig> {
    let bytes = storage.read(dnd_core::WIFI_PATH).ok()?;
    let text = String::from_utf8(bytes).ok()?;
    WifiConfig::parse(&text)
}

/// Copy an `alloc::String` into a fixed-capacity `heapless::String`, truncating
/// if (implausibly) longer than the SSID/password limit.
fn to_heapless<const N: usize>(s: &str) -> heapless::String<N> {
    let mut out = heapless::String::new();
    for c in s.chars() {
        if out.push(c).is_err() {
            break;
        }
    }
    out
}
