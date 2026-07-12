//! Host dev server — an axum adapter around `dnd-core`.
//!
//! It exists so the entire web app can be developed and tested in a browser with
//! no ESP32 hardware: it exposes the exact same HTTP API the firmware will
//! (delegating to [`dnd_core::router::handle`]) and serves the built Vite app.
//! Its [`StdStorage`] plays the role of the SD card, rooted at `./sdcard` by
//! default.

mod std_storage;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::{
    body::{Body, Bytes},
    extract::State,
    http::{header, HeaderMap, Method, StatusCode, Uri},
    response::Response as AxumResponse,
    routing::any,
    Router,
};
use dnd_core::http::{Method as CoreMethod, Request as CoreRequest, ResponseBody};
use dnd_core::wifi::{WifiNetwork, WifiScanResp};
use dnd_core::{maps, router, AppState, Rng, Storage};
use std::time::Duration;
use tokio_util::io::ReaderStream;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::timeout::TimeoutLayer;

use crate::std_storage::StdStorage;

/// Everything the request handlers mutate, behind one lock. Requests are cheap
/// and fully in-memory, so a single mutex is plenty for a LAN party server.
struct AppCtx {
    state: AppState,
    rng: Rng,
    storage: StdStorage,
}

type Shared = Arc<Mutex<AppCtx>>;

/// Per-request timeout for normal endpoints — a stuck handler can't tie up a
/// connection past this. Mirrors the firmware's `REQUEST_TIMEOUT`.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// Roomier cap for map image transfers (upload *and* download), which stream a
/// large body and legitimately take longer than a JSON call. Mirrors the
/// firmware's `STREAM_TIMEOUT`.
const STREAM_TIMEOUT: Duration = Duration::from_secs(120);

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,tower_http=info".into()),
        )
        .init();

    // Storage root (the "SD card"). Loads any persisted game on startup.
    let sd_root = std::env::var("DND_SD").unwrap_or_else(|_| "./sdcard".to_string());
    let mut storage = StdStorage::new(&sd_root).expect("create storage root");

    let state = load_state(&mut storage);
    let seed = seed_from_clock();

    let ctx: Shared = Arc::new(Mutex::new(AppCtx {
        state,
        rng: Rng::new(seed),
        storage,
    }));

    // Serve the built Vite app; unknown non-API paths fall back to index.html so
    // client-side (hash) routing works even on hard refresh.
    let dist = frontend_dist();
    let index = dist.join("index.html");
    let static_service = ServeDir::new(&dist).fallback(ServeFile::new(index));

    // Map image transfers stream a large body and legitimately run long, so they
    // carry their own roomier timeout; every other endpoint is capped tight so a
    // stuck handler can't tie up a connection and grind the server down. Past its
    // deadline a request is aborted with a 408 and its resources are freed. Both
    // the upload (POST /api/maps) and the download (GET /api/maps/{id}) get it;
    // the /acl and /fog subroutes are longer paths that stay on the tight-timeout
    // `/api/{*rest}` catch-all. These static routes take precedence over the
    // catch-all, and a layer only applies to routes already on the router when
    // it's added — so the merged stream routes keep just their own longer timeout.
    let stream_routes = Router::new()
        .route("/api/maps", any(api_handler))
        .route("/api/maps/{id}", any(api_handler))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            STREAM_TIMEOUT,
        ));

    let app = Router::new()
        .route("/api/{*rest}", any(api_handler))
        .fallback_service(static_service)
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            REQUEST_TIMEOUT,
        ))
        .merge(stream_routes)
        .layer(CorsLayer::permissive())
        .with_state(ctx);

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));

    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    tracing::info!("DnD host server on http://{addr}  (SD root: {sd_root}, dist: {dist:?})");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server");
}

/// Single entry point for every `/api/...` request. Translates axum types to the
/// framework-agnostic core types and back. Map uploads are handled specially
/// because their body is streamed to storage rather than passed through core.
async fn api_handler(
    State(ctx): State<Shared>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> AxumResponse {
    let path = uri.path().to_string();
    // `<img>` tags can't send an Authorization header, so map downloads fall
    // back to a `?token=` query param.
    let token = bearer_token(&headers).or_else(|| query_token(&uri));

    // Map upload: POST /api/maps — stream the body into storage, not through core.
    if method == Method::POST && path == "/api/maps" {
        return handle_upload(&ctx, token.as_deref(), &headers, &body);
    }

    // WiFi status/scan: the real device fills these from its radio. The dev host
    // has none, so we synthesize plausible values — this is exactly what the dev
    // server is for: building/testing the WiFi UI in a browser without hardware.
    if method == Method::GET && path == "/api/wifi/scan" {
        return to_axum_inline(dnd_core::Response::ok(&mock_scan()));
    }
    if method == Method::GET && path == "/api/wifi" {
        let mut guard = ctx.lock().unwrap();
        let mut status = router::wifi_status_resp(&mut guard.storage);
        // Populate live fields so the status card renders. If a network is saved
        // we pretend to be joined to it; otherwise we pretend to host the setup
        // AP — so both UI states are exercisable by saving/clearing creds.
        if status.configured {
            status.mode = Some("sta".into());
            status.state = Some("connected".into());
            status.current_ip = Some("127.0.0.1".into());
            status.link_up = Some(true);
            status.rssi = Some(-48);
        } else {
            status.mode = Some("ap".into());
            status.state = Some("broadcasting".into());
            status.current_ip = Some("192.168.4.1".into());
            status.link_up = Some(true);
        }
        return to_axum_inline(dnd_core::Response::ok(&status));
    }

    let core_resp = {
        let mut guard = ctx.lock().unwrap();
        let AppCtx {
            state,
            rng,
            storage,
        } = &mut *guard;
        let req = CoreRequest {
            method: to_core_method(&method),
            path: &path,
            token: token.as_deref(),
            body: &body,
        };
        router::handle(&req, state, storage, rng)
    };

    to_axum(&ctx, core_resp)
}

/// A fixed, plausible list of nearby networks so the scan UI can be developed
/// and tested against the host. The real device returns a live scan here.
fn mock_scan() -> WifiScanResp {
    let net = |ssid: &str, rssi: i32, secure: bool, channel: u8| WifiNetwork {
        ssid: ssid.to_string(),
        rssi,
        secure,
        channel,
    };
    WifiScanResp {
        networks: vec![
            net("Rivendell", -41, true, 36),
            net("Bag End 2.4G", -47, true, 6),
            net("Prancing Pony Guest", -62, false, 11),
            net("MOSSY_ROCK_5178", -71, true, 1),
            net("linksys", -84, false, 6),
        ],
        supported: true,
    }
}

/// DM-only map upload. The image bytes arrive as the raw request body; the
/// display name and extension come from `X-Map-Name` / `X-Map-Ext` headers so we
/// avoid query-string encoding pitfalls.
fn handle_upload(
    ctx: &Shared,
    token: Option<&str>,
    headers: &HeaderMap,
    body: &Bytes,
) -> AxumResponse {
    let name = header_str(headers, "x-map-name").unwrap_or_default();
    let ext = header_str(headers, "x-map-ext")
        .or_else(|| ext_from_content_type(headers))
        .unwrap_or_else(|| "png".to_string());

    let mut guard = ctx.lock().unwrap();
    let AppCtx { state, storage, .. } = &mut *guard;

    let prepared = match maps::begin_upload(state, token, &ext) {
        Ok(p) => p,
        Err(resp) => return to_axum_inline(resp),
    };

    if let Err(e) = storage.write(&prepared.path, body) {
        tracing::error!("map write failed: {e}");
        return to_axum_inline(dnd_core::Response::error(500, "failed to store map"));
    }
    let size = storage.size(&prepared.path).unwrap_or(body.len() as u64);
    let resp = maps::commit_upload(state, prepared.id, &name, &prepared.ext, size);
    router::save(state, storage);
    to_axum_inline(resp)
}

/// Convert a core [`dnd_core::Response`] to an axum response, streaming file
/// bodies from storage. Needs the shared ctx to resolve file paths.
fn to_axum(ctx: &Shared, resp: dnd_core::Response) -> AxumResponse {
    let content_type = resp.content_type();
    let status = StatusCode::from_u16(resp.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);

    match resp.body {
        ResponseBody::File { path, .. } => {
            let full = {
                let guard = ctx.lock().unwrap();
                guard.storage.full_path(&path)
            };
            match std::fs::File::open(&full) {
                Ok(file) => {
                    let tokio_file = tokio::fs::File::from_std(file);
                    let stream = ReaderStream::new(tokio_file);
                    build(status, &content_type, Body::from_stream(stream))
                }
                Err(_) => to_axum_inline(dnd_core::Response::not_found()),
            }
        }
        other => to_axum_inline(dnd_core::Response {
            status: resp.status,
            body: other,
        }),
    }
}

/// Convert a core response with an already-materialized (non-file) body.
fn to_axum_inline(resp: dnd_core::Response) -> AxumResponse {
    let content_type = resp.content_type();
    let status = StatusCode::from_u16(resp.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let body = match resp.body {
        ResponseBody::Empty => Body::empty(),
        ResponseBody::Json(s) | ResponseBody::Text(s) => Body::from(s),
        ResponseBody::Bytes { data, .. } => Body::from(data),
        // A File body should have been handled by `to_axum`; treat as 404.
        ResponseBody::File { .. } => return to_axum_inline(dnd_core::Response::not_found()),
    };
    build(status, &content_type, body)
}

fn build(status: StatusCode, content_type: &str, body: Body) -> AxumResponse {
    AxumResponse::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .body(body)
        .unwrap()
}

// --- small adapters -------------------------------------------------------

fn to_core_method(m: &Method) -> CoreMethod {
    match *m {
        Method::GET => CoreMethod::Get,
        Method::POST => CoreMethod::Post,
        Method::PUT => CoreMethod::Put,
        Method::DELETE => CoreMethod::Delete,
        _ => CoreMethod::Other,
    }
}

fn query_token(uri: &Uri) -> Option<String> {
    let query = uri.query()?;
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == "token" {
            Some(percent_decode(v))
        } else {
            None
        }
    })
}

/// Minimal percent-decoding for the token query param (no external dep).
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = |c: u8| (c as char).to_digit(16);
                if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                    out.push((h * 16 + l) as u8);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
                i += 1;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn bearer_token(headers: &HeaderMap) -> Option<String> {
    header_str(headers, "authorization")
        .and_then(|v| v.strip_prefix("Bearer ").map(|t| t.trim().to_string()))
}

fn header_str(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
}

fn ext_from_content_type(headers: &HeaderMap) -> Option<String> {
    match header_str(headers, "content-type")?.as_str() {
        s if s.starts_with("image/png") => Some("png".into()),
        s if s.starts_with("image/jpeg") => Some("jpg".into()),
        s if s.starts_with("image/gif") => Some("gif".into()),
        s if s.starts_with("image/webp") => Some("webp".into()),
        s if s.starts_with("image/svg") => Some("svg".into()),
        _ => None,
    }
}

fn load_state(storage: &mut StdStorage) -> AppState {
    match storage.read(dnd_core::STATE_PATH) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
            tracing::warn!("state.json unreadable; starting fresh");
            AppState::new()
        }),
        Err(_) => AppState::new(),
    }
}

fn seed_from_clock() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    nanos ^ (std::process::id() as u64).rotate_left(32)
}

/// Locate the built frontend. Overridable with `DND_DIST`.
fn frontend_dist() -> PathBuf {
    if let Ok(p) = std::env::var("DND_DIST") {
        return PathBuf::from(p);
    }
    // Walk up from the crate dir to the repo root, then into frontend/dist.
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .parent() // backend/
        .and_then(|p| p.parent()) // repo root
        .map(|p| p.join("frontend/dist"))
        .unwrap_or_else(|| PathBuf::from("frontend/dist"))
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("shutting down");
}
