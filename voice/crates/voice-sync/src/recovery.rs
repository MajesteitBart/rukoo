//! The recovery code `RKV1-…`: the master key in Crockford base32 with a checksum (spec 2.5). The 34 bytes
//! `MK ‖ SHA-256(MK)[0..2]` make 272 bits, so 55 symbols whose last one carries three zero bits of padding, written
//! as 11 groups of 5 after `RKV1`.

use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

use crate::keys::MasterKey;
use crate::{SyncError, SyncErrorKind};

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PREFIX: &str = "RKV1";
const BYTES: usize = 34;
const SYMBOLS: usize = 55;
const GROUP: usize = 5;

/// `RKV1-` and the Crockford base32 of `MK ‖ SHA-256(MK)[0..2]` in 11 groups of 5.
pub fn encode(key: &MasterKey) -> String {
    let mut data = Zeroizing::new([0u8; BYTES]);
    data[..32].copy_from_slice(key.bytes());
    data[32..].copy_from_slice(&Sha256::digest(key.bytes())[..2]);
    let mut out = String::with_capacity(PREFIX.len() + SYMBOLS + SYMBOLS / GROUP);
    out.push_str(PREFIX);
    let (mut acc, mut bits, mut written) = (0u32, 0u32, 0usize);
    let mut push = |value: u32, out: &mut String| {
        if written % GROUP == 0 {
            out.push('-');
        }
        out.push(ALPHABET[value as usize & 31] as char);
        written += 1;
    };
    for &byte in data.iter() {
        acc = (acc << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            push(acc >> bits, &mut out);
        }
        acc &= (1 << bits) - 1;
    }
    if bits > 0 {
        push(acc << (5 - bits), &mut out);
    }
    acc.zeroize();
    out
}

/// Ignores case, spaces and hyphens, reads `I` and `L` as `1` and `O` as `0`, and refuses a wrong checksum. `RKV1` in
/// front may be left out. Anything that isn't a key is `Key`.
pub fn decode(code: &str) -> Result<MasterKey, SyncError> {
    let refuse = |message: &str| SyncError::new(SyncErrorKind::Key, message);
    let mut symbols: Zeroizing<Vec<u8>> = Zeroizing::new(Vec::with_capacity(64));
    for c in code.chars().filter(|&c| c != '-' && !c.is_whitespace()) {
        let c = match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        };
        if !c.is_ascii() || symbols.len() > PREFIX.len() + SYMBOLS {
            return Err(refuse("This isn't a recovery code."));
        }
        symbols.push(c as u8);
    }
    let body: &[u8] = if symbols.len() == PREFIX.len() + SYMBOLS && symbols.starts_with(PREFIX.as_bytes()) {
        &symbols[PREFIX.len()..]
    } else if symbols.len() == SYMBOLS {
        &symbols
    } else {
        return Err(refuse("A recovery code has 55 letters and digits after RKV1."));
    };
    let mut data = Zeroizing::new([0u8; BYTES]);
    let (mut acc, mut bits, mut filled) = (0u32, 0u32, 0usize);
    for &symbol in body {
        let value = ALPHABET.iter().position(|&a| a == symbol).ok_or_else(|| refuse("This isn't a recovery code."))?;
        acc = (acc << 5) | value as u32;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            if filled < BYTES {
                data[filled] = (acc >> bits) as u8;
                filled += 1;
            }
        }
        acc &= (1 << bits) - 1;
    }
    acc.zeroize();
    if data[32..] != Sha256::digest(&data[..32])[..2] {
        return Err(refuse("This recovery code has a typo: its check digits don't match."));
    }
    let mut key: [u8; 32] = data[..32].try_into().expect("32 bytes");
    let master = MasterKey::from_bytes(key);
    key.zeroize();
    Ok(master)
}
