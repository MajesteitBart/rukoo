use std::{fs, path::Path};

/// The samples of a 16 kHz mono 16-bit PCM WAV file.
pub fn read_wav(path: &Path) -> Vec<i16> {
    let bytes = fs::read(path).unwrap();
    assert_eq!(&bytes[..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    let mut at = 12;
    let mut format = None;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
        let body = &bytes[at + 8..(at + 8 + size).min(bytes.len())];
        if id == b"fmt " {
            let channels = u16::from_le_bytes([body[2], body[3]]);
            let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            let bits = u16::from_le_bytes([body[14], body[15]]);
            format = Some((u16::from_le_bytes([body[0], body[1]]), channels, rate, bits));
        }
        if id == b"data" {
            assert_eq!(format, Some((1, 1, 16_000, 16)), "{} must be 16 kHz mono PCM", path.display());
            return body.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]])).collect();
        }
        at += 8 + size + size % 2;
    }
    panic!("{} has no data chunk", path.display());
}
