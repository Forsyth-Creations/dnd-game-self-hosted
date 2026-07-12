//! Turn `sd.toml` into a snippet of Rust the firmware `include!`s to select the
//! microSD SPI pins at compile time.
//!
//! esp-hal exposes each GPIO as its own typed singleton (`peripherals.GPIO18`,
//! …), so a pin can't be picked from a runtime integer — the choice has to be
//! baked in. Rather than make users edit `main.rs`, they edit `sd.toml` and this
//! script emits `let sck = peripherals.GPIO18; …` into `$OUT_DIR/sd_pins.rs`.
//!
//! Runs for every build (cheap); the generated file is only `include!`d under
//! the `sd` feature.

use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=sd.toml");
    println!("cargo:rerun-if-changed=build.rs");

    // Defaults mirror sd.toml so a missing file still builds.
    let mut sck = 18u8;
    let mut mosi = 23u8;
    let mut miso = 19u8;
    let mut cs = 5u8;
    let mut freq_khz = 400u32;

    if let Ok(text) = fs::read_to_string("sd.toml") {
        for raw in text.lines() {
            // Strip comments and whitespace.
            let line = raw.split('#').next().unwrap_or("").trim();
            if line.is_empty() {
                continue;
            }
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            let (key, value) = (key.trim(), value.trim());
            match key {
                "sck" => sck = parse_pin(key, value),
                "mosi" => mosi = parse_pin(key, value),
                "miso" => miso = parse_pin(key, value),
                "cs" => cs = parse_pin(key, value),
                "freq_khz" => {
                    freq_khz = value
                        .parse()
                        .unwrap_or_else(|_| panic!("sd.toml: freq_khz must be a positive integer, got {value:?}"))
                }
                other => println!("cargo:warning=sd.toml: ignoring unknown key {other:?}"),
            }
        }
    }

    // Emit a single tuple expression so it can be `include!`d directly into a
    // `let (sck, mosi, miso, cs, sd_freq_khz) = ...;` binding. (`include!` in
    // expression position must be exactly one expression.)
    let code = format!(
        "(\n    \
             peripherals.GPIO{sck},\n    \
             peripherals.GPIO{mosi},\n    \
             peripherals.GPIO{miso},\n    \
             peripherals.GPIO{cs},\n    \
             {freq_khz}u32,\n\
         )\n"
    );

    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    fs::write(out_dir.join("sd_pins.rs"), code).unwrap();

    // Precompress the embedded frontend so the firmware can serve it gzip-encoded
    // (Content-Encoding: gzip) — ~4x fewer bytes on the wire, which matters a lot
    // over a weak WiFi link, for zero device CPU. assets.rs `include_bytes!`s
    // these. The frontend must be built first (same requirement as before).
    // Anchor to the crate dir (build-script CWD is backend/firmware) → repo root.
    let manifest = env::var("CARGO_MANIFEST_DIR").unwrap();
    let dist = format!("{manifest}/../../frontend/dist");
    for (src, gz) in [
        (format!("{dist}/index.html"), "index.html.gz"),
        (format!("{dist}/assets/app.js"), "app.js.gz"),
        (format!("{dist}/assets/app.css"), "app.css.gz"),
        (format!("{dist}/favicon.svg"), "favicon.svg.gz"),
    ] {
        gzip_file(&src, &out_dir.join(gz));
    }
}

/// gzip `src` into `dst` at max compression (build-time cost only). Panics with a
/// clear hint if the frontend hasn't been built yet.
fn gzip_file(src: &str, dst: &std::path::Path) {
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;

    println!("cargo:rerun-if-changed={src}");
    let data = fs::read(src).unwrap_or_else(|e| {
        panic!("build.rs: can't read {src}: {e}\n  Build the frontend first: yarn workspace frontend build")
    });
    let mut enc = GzEncoder::new(Vec::new(), Compression::best());
    enc.write_all(&data).expect("gzip write");
    let gz = enc.finish().expect("gzip finish");
    fs::write(dst, gz).expect("write gz");
}

/// Parse a GPIO number, validating it's a real ESP32 pin (0-39).
fn parse_pin(key: &str, value: &str) -> u8 {
    let n: u8 = value
        .parse()
        .unwrap_or_else(|_| panic!("sd.toml: {key} must be a GPIO number, got {value:?}"));
    assert!(n <= 39, "sd.toml: {key}={n} is not a valid ESP32 GPIO (0-39)");
    n
}
