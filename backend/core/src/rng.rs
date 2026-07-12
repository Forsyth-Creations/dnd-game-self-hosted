//! A tiny deterministic PRNG (SplitMix64).
//!
//! Kept in `core` so dice rolls and token generation share one implementation
//! across targets and are unit-testable with a fixed seed. The host seeds it from
//! the OS RNG; the firmware seeds it from the ESP32 hardware RNG. It is **not** a
//! cryptographic RNG — tokens are unguessable-enough session identifiers for a
//! LAN party game, not secrets guarding anything valuable.

use alloc::string::String;

pub struct Rng {
    state: u64,
}

impl Rng {
    pub fn new(seed: u64) -> Self {
        // Avoid an all-zero state producing a degenerate stream.
        Self {
            state: seed ^ 0x9E37_79B9_7F4A_7C15,
        }
    }

    pub fn next_u64(&mut self) -> u64 {
        // SplitMix64
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Roll a single die with `sides` faces, returning a value in `1..=sides`.
    /// `sides == 0` is treated as a 1-sided die (always returns 1).
    pub fn roll(&mut self, sides: u32) -> u32 {
        if sides == 0 {
            return 1;
        }
        (self.next_u64() % sides as u64) as u32 + 1
    }

    /// A 128-bit hex session token.
    pub fn token(&mut self) -> String {
        let a = self.next_u64();
        let b = self.next_u64();
        let mut s = String::with_capacity(32);
        push_hex(&mut s, a);
        push_hex(&mut s, b);
        s
    }

    /// A short human-friendly join code, e.g. `"7QF2KD"` (unambiguous chars).
    pub fn join_code(&mut self) -> String {
        const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let mut s = String::with_capacity(6);
        for _ in 0..6 {
            let idx = (self.next_u64() % ALPHABET.len() as u64) as usize;
            s.push(ALPHABET[idx] as char);
        }
        s
    }
}

fn push_hex(s: &mut String, v: u64) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    for i in (0..16).rev() {
        let nibble = ((v >> (i * 4)) & 0xF) as usize;
        s.push(HEX[nibble] as char);
    }
}
