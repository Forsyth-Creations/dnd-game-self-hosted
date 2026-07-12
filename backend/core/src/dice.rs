//! Dice expression parsing and rolling.
//!
//! Supports a sum of terms separated by `+`/`-`, where each term is either a
//! dice group `NdM` (N defaults to 1) or a flat modifier. Examples:
//! `"d20"`, `"2d6+3"`, `"1d20-1"`, `"2d6 + 1d4 + 2"`. Whitespace is ignored and
//! parsing is case-insensitive (`D20` == `d20`).

use alloc::string::String;
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};

use crate::rng::Rng;

/// Result of evaluating a dice expression.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiceRoll {
    /// The normalized expression that was rolled.
    pub expr: String,
    /// Every individual die face that came up, in expression order.
    pub rolls: Vec<u32>,
    /// The final total including flat modifiers.
    pub total: i64,
}

#[derive(Debug, PartialEq)]
pub enum DiceError {
    Empty,
    /// Too many dice or sides — refused to avoid pathological rolls on a tiny MCU.
    TooLarge,
    /// The expression could not be parsed.
    Invalid,
}

/// Guardrails so a hostile/typo'd expression can't exhaust RAM on the ESP32.
const MAX_DICE: u32 = 100;
const MAX_SIDES: u32 = 1000;

struct Term {
    sign: i64,
    count: u32,
    sides: Option<u32>, // None => flat modifier of `count`
}

pub fn roll(expr: &str, rng: &mut Rng) -> Result<DiceRoll, DiceError> {
    let terms = parse(expr)?;

    let mut rolls = Vec::new();
    let mut total: i64 = 0;
    for term in &terms {
        match term.sides {
            None => total += term.sign * term.count as i64,
            Some(sides) => {
                for _ in 0..term.count {
                    let face = rng.roll(sides);
                    rolls.push(face);
                    total += term.sign * face as i64;
                }
            }
        }
    }

    Ok(DiceRoll {
        expr: normalize(expr),
        rolls,
        total,
    })
}

fn normalize(expr: &str) -> String {
    let mut s = String::with_capacity(expr.len());
    for c in expr.chars() {
        if !c.is_whitespace() {
            s.push(c.to_ascii_lowercase());
        }
    }
    s
}

fn parse(expr: &str) -> Result<Vec<Term>, DiceError> {
    let norm = normalize(expr);
    if norm.is_empty() {
        return Err(DiceError::Empty);
    }

    let bytes = norm.as_bytes();
    let mut terms = Vec::new();
    let mut i = 0usize;
    let mut sign: i64 = 1;

    // A leading sign is allowed (e.g. "-1d4").
    while i < bytes.len() {
        // Read the sign of this term (implicit `+` for the first term).
        if bytes[i] == b'+' {
            sign = 1;
            i += 1;
        } else if bytes[i] == b'-' {
            sign = -1;
            i += 1;
        } else if !terms.is_empty() {
            // Two adjacent terms with no operator between them.
            return Err(DiceError::Invalid);
        }

        // Read an optional count.
        let (count_opt, next) = read_number(bytes, i);
        i = next;

        if i < bytes.len() && bytes[i] == b'd' {
            // Dice group NdM (N defaults to 1).
            i += 1;
            let (sides_opt, next) = read_number(bytes, i);
            i = next;
            let sides = sides_opt.ok_or(DiceError::Invalid)?;
            let count = count_opt.unwrap_or(1);
            if count == 0 || count > MAX_DICE || sides == 0 || sides > MAX_SIDES {
                return Err(DiceError::TooLarge);
            }
            terms.push(Term {
                sign,
                count,
                sides: Some(sides),
            });
        } else {
            // Flat modifier.
            let count = count_opt.ok_or(DiceError::Invalid)?;
            terms.push(Term {
                sign,
                count,
                sides: None,
            });
        }

        // After a term we require either end-of-string or an operator next loop.
    }

    if terms.is_empty() {
        return Err(DiceError::Invalid);
    }
    Ok(terms)
}

/// Parse an ASCII decimal number starting at `start`. Returns the value (if any
/// digits were present) and the index just past the number. Saturates instead of
/// overflowing so huge inputs become `MAX_*`-rejected rather than wrapping.
fn read_number(bytes: &[u8], start: usize) -> (Option<u32>, usize) {
    let mut i = start;
    let mut val: u32 = 0;
    let mut seen = false;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        seen = true;
        val = val
            .saturating_mul(10)
            .saturating_add((bytes[i] - b'0') as u32);
        i += 1;
    }
    (if seen { Some(val) } else { None }, i)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(expr: &str) -> DiceRoll {
        roll(expr, &mut Rng::new(42)).unwrap()
    }

    #[test]
    fn flat_only() {
        assert_eq!(r("5").total, 5);
        assert_eq!(r("2+3").total, 5);
        assert_eq!(r("10-4").total, 6);
    }

    #[test]
    fn single_die_bounds() {
        for _ in 0..500 {
            let d = roll("d20", &mut Rng::new(rand_seed())).unwrap();
            assert_eq!(d.rolls.len(), 1);
            assert!((1..=20).contains(&d.rolls[0]));
            assert_eq!(d.total, d.rolls[0] as i64);
        }
    }

    #[test]
    fn compound_expression() {
        let d = r("2d6+1d4+2");
        assert_eq!(d.rolls.len(), 3);
        for &f in &d.rolls[..2] {
            assert!((1..=6).contains(&f));
        }
        assert!((1..=4).contains(&d.rolls[2]));
        let sum: i64 = d.rolls.iter().map(|&x| x as i64).sum();
        assert_eq!(d.total, sum + 2);
    }

    #[test]
    fn negative_dice() {
        let d = r("1d1-1");
        assert_eq!(d.total, 0); // d1 always 1, minus 1
    }

    #[test]
    fn normalization() {
        assert_eq!(r(" 2 D 6 ").expr, "2d6");
    }

    #[test]
    fn errors() {
        assert_eq!(roll("", &mut Rng::new(1)).unwrap_err(), DiceError::Empty);
        assert_eq!(roll("d", &mut Rng::new(1)).unwrap_err(), DiceError::Invalid);
        assert_eq!(
            roll("abc", &mut Rng::new(1)).unwrap_err(),
            DiceError::Invalid
        );
        assert_eq!(
            roll("999d6", &mut Rng::new(1)).unwrap_err(),
            DiceError::TooLarge
        );
        assert_eq!(
            roll("1d99999", &mut Rng::new(1)).unwrap_err(),
            DiceError::TooLarge
        );
    }

    // Cheap changing seed for the bounds test without pulling in std rand.
    fn rand_seed() -> u64 {
        use core::sync::atomic::{AtomicU64, Ordering};
        static S: AtomicU64 = AtomicU64::new(0xDEAD_BEEF);
        S.fetch_add(0x1234_5678_9ABC, Ordering::Relaxed)
    }
}
