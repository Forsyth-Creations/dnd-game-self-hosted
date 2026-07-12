//! Minimal HTTP/1.1 server over an `embassy-net` TCP socket that delegates all
//! routing and behavior to `dnd-core` — the same code the host dev server runs.
//!
//! Why hand-rolled instead of a framework: the adapter's whole job is (1) parse
//! a request line + headers, (2) call [`dnd_core::router::handle`], (3) write the
//! response, streaming map files to/from the SD card so nothing large is
//! buffered in the ESP32's tiny RAM. That's small enough that a focused parser
//! is clearer — and has fewer moving version-pinned parts — than pulling in a
//! server framework.

extern crate alloc;
use alloc::string::String;
use alloc::vec::Vec;
use core::sync::atomic::{AtomicBool, Ordering};

use dnd_core::http::{Method, Request as CoreRequest, ResponseBody};
use dnd_core::{maps, router, AppState, Rng, Storage};
use embassy_net::tcp::TcpSocket;
use embassy_net::Stack;

use crate::net_status::{self, Mode};
use embassy_sync::blocking_mutex::raw::CriticalSectionRawMutex;
use embassy_sync::mutex::Mutex;
use embassy_sync::semaphore::{GreedySemaphore, Semaphore};
use embassy_time::{Duration, Instant};
use embedded_io_async::Write as _;

/// Everything request handlers touch, behind one async mutex. Generic over the
/// [`Storage`] backend so the same server drives both the SD-backed image and
/// the flash-only smoke-test image (see [`crate::sd_storage`] /
/// [`crate::flash_storage`]).
pub struct AppCtx<S: Storage> {
    pub state: AppState,
    pub rng: Rng,
    pub storage: S,
}

pub type SharedCtx<S> = Mutex<CriticalSectionRawMutex, AppCtx<S>>;

// NOTE: DRAM is the binding constraint here. The embassy task arena is itself a
// `static` in `.bss`, and each of the WORKERS `serve` tasks holds `rx`+`tx` in
// its future — so these buffers are effectively arena/`.bss` bytes, ×WORKERS.
// The arena (`task-arena-size-*` in Cargo.toml) and the main stack share the
// same ~11 KB of free `dram_seg`: grow one and you starve the other. These sit
// at 2 KB (not 4) so the *sum* of all task futures fits the 40 KB arena while
// leaving the stack ~11 KB — enough for the esp-wifi scan callbacks. A 4 KB
// buffer (×WORKERS) pushed the arena past 40 KB → executor "arena is full"
// panic; bumping the arena to fit instead shrank the stack → esp-wifi stack
// overflow (StoreProhibited in `semphr_take`). We lean on gzip (see `assets`)
// to cut bytes on the wire instead of a bigger TCP window.
const RX: usize = 2048;
const TX: usize = 2048;

/// Set true when a setup-mode client saves WiFi credentials: the device has
/// accepted a network and must reboot to join it (see [`handle`]). The accept
/// loop reboots once the acknowledging response has flushed. A one-way latch —
/// nothing ever clears it.
static REBOOT_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Grace period between flushing the "we're restarting" response and pulling the
/// trigger, so the setup client actually receives it before the SoftAP drops.
const REBOOT_GRACE: Duration = Duration::from_millis(1500);

/// Number of concurrent HTTP worker tasks (see [`crate::spawn_http`]). Bounded by
/// the socket budget in `StackResources` — don't raise it without resizing those.
pub const WORKERS: usize = 3;

/// Per-request handling cap for normal endpoints. Bounds total wall time so a
/// wedged handler (a lock it can't acquire, a runaway compute loop) can never
/// occupy a worker forever and starve the others. A *stalled* socket is caught
/// separately and sooner by the connection idle timeout (`set_timeout` in
/// [`serve`]); this is the backstop for hangs that make no I/O at all.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// Map image transfers — both the upload (body streamed to SD) and the download
/// (file streamed back over WiFi) — legitimately run long for a multi-hundred-KB
/// image on the device's slow radio, so [`handle`] gives them a roomier cap. A
/// *stalled* transfer is still cut off promptly by the socket idle timeout (10s
/// of no I/O); this only keeps a healthy-but-slow transfer from being guillotined
/// mid-stream. Without it, a large map download hit the 10s [`REQUEST_TIMEOUT`],
/// got its connection closed mid-transfer, and never loaded.
const STREAM_TIMEOUT: Duration = Duration::from_secs(120);

/// Frontend-preemption gate. Every `/api/...` request must hold one of these
/// permits while it runs; static frontend requests (index/app.css/app.js/…)
/// never touch it. Capping API concurrency at `WORKERS - 1` guarantees at least
/// one worker is always free to return the frontend immediately, so page loads
/// never queue behind API traffic — 2s `/api/state` polls, map-image streams,
/// etc. (A map download can be multi-second; without this it could occupy every
/// worker and stall the UI.)
static API_GATE: GreedySemaphore<CriticalSectionRawMutex> = GreedySemaphore::new(WORKERS - 1);
/// Cap for a fully-buffered request body (JSON APIs). Map uploads bypass this and
/// stream to SD; see [`stream_upload`].
const MAX_BUFFERED_BODY: usize = 8 * 1024;

/// Accept loop. Spawn one of these per concurrent connection you want to handle
/// (the ESP32 realistically supports a handful).
pub async fn serve<S: Storage + 'static>(
    stack: Stack<'static>,
    ctx: &'static SharedCtx<S>,
    port: u16,
    mode: Mode,
) -> ! {
    let mut rx = [0u8; RX];
    let mut tx = [0u8; TX];
    loop {
        let mut socket = TcpSocket::new(stack, &mut rx, &mut tx);
        socket.set_timeout(Some(Duration::from_secs(10)));
        if socket.accept(port).await.is_err() {
            continue;
        }
        // `handle` enforces its own per-request timeout (path-aware: uploads get
        // a longer budget than JSON endpoints — see REQUEST_TIMEOUT / STREAM_TIMEOUT).
        let _ = handle(&mut socket, ctx, stack, mode).await;
        socket.close();
        let _ = socket.flush().await;

        // A setup client just saved credentials: give the response time to reach
        // them, then reboot so we come back up joining their network.
        if REBOOT_REQUESTED.load(Ordering::Relaxed) {
            log::info!("reboot requested — restarting");
            embassy_time::Timer::after(REBOOT_GRACE).await;
            esp_hal::reset::software_reset();
            // software_reset() is declared `-> ()` but never actually returns;
            // park here so this `-> !` task can't fall through.
            loop {
                embassy_time::Timer::after(Duration::from_secs(1)).await;
            }
        }
    }
}

async fn handle<S: Storage>(
    socket: &mut TcpSocket<'_>,
    ctx: &SharedCtx<S>,
    stack: Stack<'static>,
    mode: Mode,
) -> Result<(), ()> {
    // --- read until end of headers ---
    let mut buf: Vec<u8> = Vec::with_capacity(1024);
    let header_end;
    loop {
        let mut chunk = [0u8; 512];
        let n = socket.read(&mut chunk).await.map_err(|_| ())?;
        if n == 0 {
            return Err(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buf.len() > 16 * 1024 {
            // Before the request line is parsed, so there's no method/path to log.
            return write_status(socket, 431, "headers too large").await.map(|_| ());
        }
    }

    // Extract everything we need as owned values so `buf` can be mutated again
    // (reading the body) without a live borrow from the parsed header slice.
    let method;
    let path;
    let token;
    let content_length;
    let is_upload;
    let is_map_download;
    let up_ext;
    let up_name;
    {
        let head = core::str::from_utf8(&buf[..header_end]).map_err(|_| ())?;
        let parsed = parse_head(head).ok_or(())?;
        method = parsed.method;
        path = String::from(parsed.path);
        token = parsed.token.clone();
        content_length = parsed.content_length;
        is_upload = method == Method::Post && parsed.path == "/api/maps";
        // A GET past the "/api/maps/" slash is a map *file* stream (by id). The
        // /acl and /fog subroutes are PUTs, and the list endpoint is GET
        // "/api/maps" with no trailing slash — so a GET here is always a download.
        is_map_download = method == Method::Get && parsed.path.starts_with("/api/maps/");
        up_ext = String::from(parsed.header("x-map-ext").unwrap_or("png"));
        up_name = String::from(parsed.header("x-map-name").unwrap_or(""));
    }

    // Time the request from here (headers parsed, method/path known) so every
    // exit can log one line: method, path, the status put on the wire, and how
    // long the request took to return. `reply!` wraps a response writer (which
    // yields the status) — it logs and returns, so it's used at each exit point.
    let started = Instant::now();
    macro_rules! reply {
        ($w:expr) => {{
            match $w.await {
                Ok(status) => {
                    log_done(method, &path, status, started);
                    return Ok(());
                }
                Err(()) => {
                    log_aborted(method, &path, started);
                    return Err(());
                }
            }
        }};
    }

    // Frontend preemption: cap how many workers service `/api/...` at once to
    // `WORKERS - 1`, so a worker (and its socket) is always free to return the
    // frontend. Crucially this uses *try*_acquire, not a blocking acquire: if the
    // API slots are full we shed this request with a fast 503 and close, freeing
    // the socket immediately. Blocking here instead would keep the worker parked
    // on this socket — consuming one of the few sockets and starving the very
    // frontend requests we're trying to prioritize. The client simply retries
    // (see `req()` in the frontend). Static assets never touch the gate.
    // Bound the whole request-processing phase so a wedged handler can't hold a
    // worker forever. Map image transfers (uploads streaming to SD, downloads
    // streaming back over WiFi) get the roomier STREAM_TIMEOUT; every other
    // endpoint keeps the tight REQUEST_TIMEOUT. The header read above is already
    // covered by the socket idle timeout. On expiry the `process` future is
    // dropped — releasing the API permit and any storage lock it held — and the
    // accept loop closes the socket.
    let budget = if is_upload || is_map_download { STREAM_TIMEOUT } else { REQUEST_TIMEOUT };
    let process = async {
        let _api_permit = if path.starts_with("/api/") {
            match API_GATE.try_acquire(1) {
                Some(permit) => Some(permit),
                None => reply!(write_busy(socket)),
            }
        } else {
            None
        };

        // --- live WiFi endpoints: answered here, not in the core router ---
        // The router only knows the *stored* config; the runtime radio state, the
        // live IP/link, and the scan cache come from the firmware. Intercept both
        // GETs before dispatching. (Setting WiFi — POST /api/wifi — still flows
        // through the router so it persists to storage.)
        if method == Method::Get && path == "/api/wifi" {
            let json = wifi_status_json(ctx, stack, mode).await;
            reply!(write_full(socket, 200, "application/json", json.as_bytes()));
        }
        if method == Method::Get && path == "/api/wifi/scan" {
            let json = wifi_scan_json(mode).await;
            reply!(write_full(socket, 200, "application/json", json.as_bytes()));
        }

        // --- map upload streams straight to SD, bypassing the buffered path ---
        if is_upload {
            let already = buf[header_end..].to_vec();
            reply!(stream_upload(
                socket,
                ctx,
                token.as_deref(),
                &up_ext,
                &up_name,
                already,
                content_length,
            ));
        }

        // --- buffered path: read the remaining body ---
        if content_length > MAX_BUFFERED_BODY {
            reply!(write_status(socket, 413, "payload too large"));
        }
        while buf.len() - header_end < content_length {
            let mut chunk = [0u8; 512];
            let n = socket.read(&mut chunk).await.map_err(|_| ())?;
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
        }
        let body = &buf[header_end..(header_end + content_length).min(buf.len())];

        // Dispatch through core (brief critical section).
        let resp = {
            let mut guard = ctx.lock().await;
            let AppCtx {
                state,
                rng,
                storage,
                ..
            } = &mut *guard;
            let req = CoreRequest {
                method,
                path: &path,
                token: token.as_deref(),
                body,
            };
            router::handle(&req, state, storage, rng)
        };

        // Blink the onboard LED to announce a new arrival at the table.
        if method == Method::Post && path == "/api/join" && resp.status == 200 {
            crate::LED_SIGNAL.signal(crate::LedPattern::JoinFlash);
        }

        // Reboot handoffs: two POSTs need the device to restart after the router
        // has done its work. Both persist through `Storage` first, then we
        // acknowledge with a note and latch the reboot — the accept loop pulls the
        // trigger once this response has flushed.
        if method == Method::Post && (200..300).contains(&resp.status) {
            // Setup: a client on the setup network just saved credentials, so we
            // restart to join their network.
            if mode == Mode::Ap && path == "/api/wifi" {
                let json = setup_handoff_json(ctx).await;
                write_full(socket, 200, "application/json", json.as_bytes()).await?;
                REBOOT_REQUESTED.store(true, Ordering::Relaxed);
                log_done(method, &path, 200, started);
                return Ok(());
            }
            // Factory reset: the router wiped all persisted data (creds included),
            // so we restart to first-boot / setup mode.
            if path == "/api/factory-reset" {
                write_full(socket, 200, "application/json", FACTORY_RESET_JSON.as_bytes()).await?;
                REBOOT_REQUESTED.store(true, Ordering::Relaxed);
                log_done(method, &path, 200, started);
                return Ok(());
            }
            // Plain reboot: no data touched, just restart.
            if path == "/api/reboot" {
                write_full(socket, 200, "application/json", REBOOT_JSON.as_bytes()).await?;
                REBOOT_REQUESTED.store(true, Ordering::Relaxed);
                log_done(method, &path, 200, started);
                return Ok(());
            }
        }

        // Serve the embedded SPA for non-API GETs that 404'd through the router.
        // The whole frontend is baked into the firmware binary (see `assets.rs`),
        // so the SD card only holds maps + game state + wifi.cfg.
        if resp.status == 404 && method == Method::Get && !path.starts_with("/api/") {
            let asset = crate::assets::lookup(&path).unwrap_or_else(crate::assets::index);
            reply!(write_asset(socket, &asset));
        }

        reply!(write_response(socket, ctx, resp))
    };

    match embassy_time::with_timeout(budget, process).await {
        Ok(result) => result,
        Err(embassy_time::TimeoutError) => {
            log_aborted(method, &path, started);
            Err(())
        }
    }
}

/// Build the enriched `GET /api/wifi` response: the stored config (from the
/// core router) plus live radio facts — mode, connection state, the IP we
/// actually hold, link status, and (STA only) the connected AP's RSSI.
async fn wifi_status_json<S: Storage>(
    ctx: &SharedCtx<S>,
    stack: Stack<'static>,
    mode: Mode,
) -> String {
    use core::fmt::Write as _;
    use esp_wifi::wifi::{ap_state, sta_state, WifiState};

    let mut resp = {
        let mut guard = ctx.lock().await;
        router::wifi_status_resp(&mut guard.storage)
    };

    let (mode_str, state) = match mode {
        Mode::Sta => ("sta", sta_state()),
        Mode::Ap => ("ap", ap_state()),
    };
    resp.mode = Some(mode_str.into());
    resp.state = Some(
        match (mode, state) {
            (Mode::Sta, WifiState::StaConnected) => "connected",
            (Mode::Sta, WifiState::StaStarted | WifiState::StaDisconnected) => "connecting",
            (Mode::Ap, WifiState::ApStarted) => "broadcasting",
            _ => "offline",
        }
        .into(),
    );
    resp.link_up = Some(stack.is_link_up());
    if let Some(cfg) = stack.config_v4() {
        let mut ip = String::new();
        let _ = write!(ip, "{}", cfg.address.address());
        resp.current_ip = Some(ip);
    }
    if mode == Mode::Sta {
        resp.rssi = net_status::sta_rssi();
    }

    serde_json::to_string(&resp).unwrap_or_else(|_| String::from("{}"))
}

/// Acknowledgement for a plain reboot request.
const REBOOT_JSON: &str =
    "{\"rebooting\":true,\"message\":\"Restarting the table — this page will reconnect shortly.\"}";

/// Static acknowledgement for a factory reset (no per-request data to fill in).
const FACTORY_RESET_JSON: &str = concat!(
    "{\"rebooting\":true,\"message\":\"Erased. The table is restarting to first-time ",
    "setup. Reconnect to the \\u201cDnD-Table-Setup\\u201d network to set it up again.\"}"
);

/// Build the acknowledgement for a setup-mode credential save: the freshly
/// stored config plus a `message`/`rebooting` note the setup page shows before
/// the SoftAP disappears.
async fn setup_handoff_json<S: Storage>(ctx: &SharedCtx<S>) -> String {
    use alloc::format;

    let mut resp = {
        let mut guard = ctx.lock().await;
        router::wifi_status_resp(&mut guard.storage)
    };
    let ssid = resp.ssid.clone().unwrap_or_else(|| String::from("your network"));
    resp.rebooting = Some(true);
    resp.message = Some(format!(
        "Saved! This setup network is closing now and the table is restarting to \
         join \u{201c}{ssid}\u{201d}. Reconnect your phone to \u{201c}{ssid}\u{201d}, \
         then reopen the app to find the table there."
    ));
    serde_json::to_string(&resp).unwrap_or_else(|_| String::from("{}"))
}

/// Build `GET /api/wifi/scan` from the background scan cache. Scanning runs only
/// in AP (setup) mode — in STA mode a scan would drop the user's connection — so
/// `supported` is false in STA and the list stays empty.
async fn wifi_scan_json(mode: Mode) -> String {
    use dnd_core::wifi::{WifiNetwork, WifiScanResp};

    let mut resp = WifiScanResp {
        supported: mode == Mode::Ap,
        ..Default::default()
    };
    if mode == Mode::Ap {
        let cache = net_status::SCAN.lock().await;
        for e in cache.iter() {
            resp.networks.push(WifiNetwork {
                ssid: e.ssid.as_str().into(),
                rssi: e.rssi as i32,
                secure: e.secure,
                channel: e.channel,
            });
        }
        // Strongest first, matching the host mock and what the UI expects.
        resp.networks.sort_by(|a, b| b.rssi.cmp(&a.rssi));
    }
    serde_json::to_string(&resp).unwrap_or_else(|_| String::from("{}"))
}

/// Stream a map upload body to the SD card in chunks, then register it.
async fn stream_upload<S: Storage>(
    socket: &mut TcpSocket<'_>,
    ctx: &SharedCtx<S>,
    token: Option<&str>,
    ext: &str,
    name: &str,
    already: Vec<u8>,
    content_length: usize,
) -> Result<u16, ()> {
    // Authenticate + reserve the destination path.
    let prepared = {
        let mut guard = ctx.lock().await;
        match maps::begin_upload(&mut guard.state, token, ext) {
            Ok(p) => p,
            Err(resp) => return write_response(socket, ctx, resp).await,
        }
    };

    // Append body chunks to the reserved SD path as they arrive, so a multi-MB
    // map never lands in RAM. The first write truncates any stale file.
    let mut written = 0usize;
    let mut first = true;

    if !already.is_empty() {
        let ok = {
            let mut guard = ctx.lock().await;
            guard.storage.append_chunk(&prepared.path, &already, first).is_ok()
        };
        if !ok {
            // Drop the partial file so a failed upload doesn't strand bytes: on
            // the RAM build that would eat the scarce budget (and block state
            // saves); on SD it would leave a stray half-written file.
            let _ = {
                let mut guard = ctx.lock().await;
                guard.storage.remove(&prepared.path)
            };
            return write_status(socket, 500, "sd write failed").await;
        }
        written += already.len();
        first = false;
    }
    while written < content_length {
        let mut chunk = [0u8; 512];
        let n = socket.read(&mut chunk).await.map_err(|_| ())?;
        if n == 0 {
            break;
        }
        let ok = {
            let mut guard = ctx.lock().await;
            guard.storage.append_chunk(&prepared.path, &chunk[..n], first).is_ok()
        };
        if !ok {
            // Drop the partial file so a failed upload doesn't strand bytes: on
            // the RAM build that would eat the scarce budget (and block state
            // saves); on SD it would leave a stray half-written file.
            let _ = {
                let mut guard = ctx.lock().await;
                guard.storage.remove(&prepared.path)
            };
            return write_status(socket, 500, "sd write failed").await;
        }
        written += n;
        first = false;
    }

    let resp = {
        let mut guard = ctx.lock().await;
        let AppCtx { state, storage, .. } = &mut *guard;
        let r = maps::commit_upload(state, prepared.id, name, &prepared.ext, written as u64);
        router::save(state, storage);
        r
    };
    write_response(socket, ctx, resp).await
}

// --------------------------------------------------------------------------
// Request logging
// --------------------------------------------------------------------------

fn method_name(m: Method) -> &'static str {
    match m {
        Method::Get => "GET",
        Method::Post => "POST",
        Method::Put => "PUT",
        Method::Delete => "DELETE",
        Method::Other => "?",
    }
}

/// One line per served request: `GET /api/state -> 200 (3 ms)`.
fn log_done(method: Method, path: &str, status: u16, started: Instant) {
    log::info!(
        "{} {} -> {} ({} ms)",
        method_name(method),
        path,
        status,
        started.elapsed().as_millis()
    );
}

/// The client dropped the connection before the response finished writing.
fn log_aborted(method: Method, path: &str, started: Instant) {
    log::info!(
        "{} {} -> (connection closed) ({} ms)",
        method_name(method),
        path,
        started.elapsed().as_millis()
    );
}

// --------------------------------------------------------------------------
// Response writers
// --------------------------------------------------------------------------

/// Response writers return the HTTP status they actually put on the wire, so the
/// request handler can log it (see the `reply!` macro in [`handle`]) without
/// tracking it separately. `Err(())` means the socket died mid-write.
async fn write_response<S: Storage>(
    socket: &mut TcpSocket<'_>,
    ctx: &SharedCtx<S>,
    resp: dnd_core::Response,
) -> Result<u16, ()> {
    let ct = resp.content_type();
    match resp.body {
        ResponseBody::File { path, content_type } => {
            stream_file_response(socket, ctx, &path, &content_type).await
        }
        ResponseBody::Empty => write_full(socket, resp.status, &ct, b"").await,
        ResponseBody::Json(s) | ResponseBody::Text(s) => {
            write_full(socket, resp.status, &ct, s.as_bytes()).await
        }
        ResponseBody::Bytes { data, .. } => write_full(socket, resp.status, &ct, &data).await,
    }
}

/// Stream a file body from SD with a chunked-free, known-length response.
async fn stream_file_response<S: Storage>(
    socket: &mut TcpSocket<'_>,
    ctx: &SharedCtx<S>,
    path: &str,
    content_type: &str,
) -> Result<u16, ()> {
    let size = {
        let mut guard = ctx.lock().await;
        guard.storage.size(path).unwrap_or(0)
    };
    if size == 0 {
        return write_status(socket, 404, "not found").await;
    }
    let mut header = String::new();
    write_headers(&mut header, 200, content_type, size as usize);
    socket.write_all(header.as_bytes()).await.map_err(|_| ())?;

    // Copy SD -> socket in 512-byte chunks. Each chunk is read under the lock,
    // then the lock is released to await the socket write (the blocking SD borrow
    // can't be held across an await). Constant memory regardless of map size.
    let mut offset = 0u64;
    let mut chunk = [0u8; 512];
    while offset < size {
        let n = {
            let mut guard = ctx.lock().await;
            match guard.storage.read_at(path, offset, &mut chunk) {
                Ok(n) => n,
                Err(_) => break,
            }
        };
        if n == 0 {
            break;
        }
        socket.write_all(&chunk[..n]).await.map_err(|_| ())?;
        offset += n as u64;
    }
    Ok(200)
}

/// Write an embedded frontend asset. The body is always gzip-compressed (see
/// [`crate::assets`]), so this sends `Content-Encoding: gzip`; every browser
/// advertises gzip support, so we don't negotiate.
async fn write_asset(socket: &mut TcpSocket<'_>, asset: &crate::assets::Asset) -> Result<u16, ()> {
    use core::fmt::Write;
    let mut header = String::new();
    let _ = write!(
        header,
        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        asset.content_type,
        asset.body.len()
    );
    socket.write_all(header.as_bytes()).await.map_err(|_| ())?;
    if !asset.body.is_empty() {
        socket.write_all(asset.body).await.map_err(|_| ())?;
    }
    Ok(200)
}

async fn write_full(
    socket: &mut TcpSocket<'_>,
    status: u16,
    content_type: &str,
    body: &[u8],
) -> Result<u16, ()> {
    let mut header = String::new();
    write_headers(&mut header, status, content_type, body.len());
    socket.write_all(header.as_bytes()).await.map_err(|_| ())?;
    if !body.is_empty() {
        socket.write_all(body).await.map_err(|_| ())?;
    }
    Ok(status)
}

async fn write_status(socket: &mut TcpSocket<'_>, status: u16, msg: &str) -> Result<u16, ()> {
    write_full(socket, status, "text/plain", msg.as_bytes()).await
}

/// Shed an API request under load with a fast 503 + `Retry-After`, so this
/// worker's socket frees immediately and stays available for frontend files.
/// Clients retry transparently (see the frontend `req()` helper).
async fn write_busy(socket: &mut TcpSocket<'_>) -> Result<u16, ()> {
    use core::fmt::Write;
    let body = b"busy";
    let mut header = String::new();
    let _ = write!(
        header,
        "HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nRetry-After: 1\r\nConnection: close\r\n\r\n",
        body.len()
    );
    socket.write_all(header.as_bytes()).await.map_err(|_| ())?;
    socket.write_all(body).await.map_err(|_| ())?;
    Ok(503)
}

fn write_headers(out: &mut String, status: u16, content_type: &str, len: usize) {
    use core::fmt::Write;
    let reason = match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let _ = write!(
        out,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n"
    );
}

// --------------------------------------------------------------------------
// Header parsing
// --------------------------------------------------------------------------

struct Head<'a> {
    method: Method,
    path: &'a str,
    token: Option<String>,
    content_length: usize,
    raw: &'a str,
}

impl<'a> Head<'a> {
    fn header(&self, name: &str) -> Option<&'a str> {
        for line in self.raw.lines().skip(1) {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case(name) {
                    return Some(v.trim());
                }
            }
        }
        None
    }
}

fn parse_head(head: &str) -> Option<Head<'_>> {
    let mut lines = head.lines();
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = Method::parse(parts.next()?);
    let target = parts.next()?;
    // Split path and query; extract a `?token=` fallback for <img> map loads.
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };

    let mut content_length = 0usize;
    let mut token: Option<String> = None;
    for line in head.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            let k = k.trim();
            let v = v.trim();
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.parse().unwrap_or(0);
            } else if k.eq_ignore_ascii_case("authorization") {
                token = v.strip_prefix("Bearer ").map(|t| t.trim().into());
            }
        }
    }
    if token.is_none() {
        if let Some(q) = query {
            token = q.split('&').find_map(|kv| {
                let (k, val) = kv.split_once('=')?;
                (k == "token").then(|| val.into())
            });
        }
    }

    Some(Head {
        method,
        path,
        token,
        content_length,
        raw: head,
    })
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|w| w == needle)
}
