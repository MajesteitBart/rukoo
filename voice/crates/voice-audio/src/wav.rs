//! WAV segments: 16 kHz, mono, signed 16-bit little-endian PCM with the canonical 44-byte header.
//! Each append writes the samples first and then patches the RIFF and data sizes, so a hard kill between the two
//! leaves a header that counts fewer samples than the file holds, never more, and the file always opens.

use crate::writer_lock::{exclusive_writer, lock_writer};
use std::fs::{File, OpenOptions};
use std::io::{self, Read};
use std::path::Path;

use crate::SAMPLE_RATE;

/// Length of the canonical header; the samples start right after it.
pub const HEADER_LEN: u64 = 44;
/// The most samples one segment can hold: the RIFF size field is 32 bits.
pub const MAX_SEGMENT_SAMPLES: u64 = (u32::MAX as u64 - 36) / 2;

/// The canonical header for a segment holding `samples` samples.
pub fn segment_header(samples: u64) -> [u8; 44] {
    let data = (samples.min(MAX_SEGMENT_SAMPLES) * 2) as u32;
    let mut h = [0u8; 44];
    h[..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36 + data).to_le_bytes());
    h[8..24].copy_from_slice(b"WAVEfmt \x10\0\0\0\x01\0\x01\0"); // a 16-byte format chunk: PCM, mono
    h[24..28].copy_from_slice(&SAMPLE_RATE.to_le_bytes());
    h[28..32].copy_from_slice(&(SAMPLE_RATE * 2).to_le_bytes());
    h[32..40].copy_from_slice(b"\x02\0\x10\0data"); // 2-byte blocks of 16 bits
    h[40..].copy_from_slice(&data.to_le_bytes());
    h
}

/// Writes one segment file. Not thread-safe on its own; one owner appends.
pub struct SegmentWriter {
    file: File,
    samples: u64,
}

impl SegmentWriter {
    /// Creates a new segment under the one writer's lock. Fails if the file exists, so a resumed recording can never
    /// overwrite audio from an earlier session.
    pub fn create(path: &Path) -> io::Result<Self> {
        Self::create_with(path, write_all_at)
    }

    /// [`SegmentWriter::create`] with the header's write given, so a test can make it fail.
    fn create_with(path: &Path, write_header: fn(&File, &[u8], u64) -> io::Result<()>) -> io::Result<Self> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        exclusive_writer(&mut options);
        let file = options.open(path)?;
        // The file is this call's own and holds nothing; left behind after a failed lock or
        // header, it would hold a segment number no segment uses.
        if let Err(e) = lock_writer(&file).and_then(|()| write_header(&file, &segment_header(0), 0)) {
            drop(file);
            let _ = std::fs::remove_file(path);
            return Err(e);
        }
        Ok(Self { file, samples: 0 })
    }

    pub fn append(&mut self, pcm: &[i16]) -> io::Result<()> {
        if pcm.is_empty() {
            return Ok(());
        }
        let total = self.samples + pcm.len() as u64;
        if total > MAX_SEGMENT_SAMPLES {
            return Err(io::Error::other("segment exceeds the WAV size limit"));
        }
        let bytes: Vec<u8> = pcm.iter().flat_map(|sample| sample.to_le_bytes()).collect();
        write_all_at(&self.file, &bytes, HEADER_LEN + self.samples * 2)?;
        // One write covers both size fields (offsets 4 and 40); the bytes between them don't change.
        write_all_at(&self.file, &segment_header(total)[4..], 4)?;
        self.samples = total;
        Ok(())
    }

    pub fn sync(&self) -> io::Result<()> {
        self.file.sync_data()
    }

    pub fn close(self) -> io::Result<u64> {
        self.file.sync_data()?;
        Ok(self.samples)
    }

    /// The open file, for a writer that syncs it itself.
    pub fn file(&self) -> &File {
        &self.file
    }

    /// Hands over the file unsynced; the header already counts every sample.
    pub fn into_file(self) -> File {
        self.file
    }

    pub fn samples(&self) -> u64 {
        self.samples
    }
}

/// Audio read from a WAV file, converted to signed 16-bit; `samples` holds interleaved frames.
#[derive(Debug, Clone, PartialEq)]
pub struct Wav {
    pub rate: u32,
    pub channels: u16,
    pub samples: Vec<i16>,
}

/// Reads a WAV file as mono 16-bit samples (channels averaged) and its rate, as tolerant as [`read_wav`].
pub fn read_wav_i16(path: &Path) -> io::Result<(Vec<i16>, u32)> {
    let wav = read_wav(path)?;
    if wav.channels == 1 {
        return Ok((wav.samples, wav.rate));
    }
    let channels = wav.channels as usize;
    let mono = wav
        .samples
        .chunks_exact(channels)
        .map(|frame| (frame.iter().map(|&s| s as i32).sum::<i32>() / channels as i32) as i16)
        .collect();
    Ok((mono, wav.rate))
}

/// Reads 8, 16, 24 or 32-bit PCM or 32-bit float, `WAVE_FORMAT_EXTENSIBLE` too. A data size below the file's wins
/// (the rest is an append not yet counted); 0 or `0xFFFFFFFF` means unknown: the file's length, in whole samples.
pub fn read_wav(path: &Path) -> io::Result<Wav> {
    let mut bytes = Vec::new();
    File::open(path)?.read_to_end(&mut bytes)?;
    parse_wav(&bytes)
}

struct Format {
    float: bool,
    channels: u16,
    rate: u32,
    bits: u16,
    block_align: u16,
}

fn parse_wav(bytes: &[u8]) -> io::Result<Wav> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(invalid("not a WAV file"));
    }
    // The RIFF size is ignored: a crashed writer may have left it at 0.
    let mut at = 12usize;
    let mut format: Option<Format> = None;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap());
        let body = at + 8;
        if id == b"data" {
            let format = format.ok_or_else(|| invalid("WAV data before its format"))?;
            let available = (bytes.len() - body) as u64;
            let declared = size as u64;
            let len = if declared == 0 || declared == u32::MAX as u64 { available } else { declared.min(available) };
            let len = len - len % format.block_align as u64;
            let width = format.bits as usize / 8;
            let samples = bytes[body..body + len as usize]
                .chunks_exact(width)
                .map(|b| match (format.float, width) {
                    (false, 1) => ((b[0] as i16) - 128) << 8,
                    (false, 2) => i16::from_le_bytes([b[0], b[1]]),
                    (false, 3) => i16::from_le_bytes([b[1], b[2]]),
                    (false, _) => i16::from_le_bytes([b[2], b[3]]),
                    (true, _) => crate::f32_to_i16(f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
                })
                .collect();
            return Ok(Wav { rate: format.rate, channels: format.channels, samples });
        }
        let end = body
            .checked_add(size as usize)
            .filter(|&end| end <= bytes.len())
            .ok_or_else(|| invalid("WAV chunk runs past the end of the file"))?;
        if id == b"fmt " {
            format = Some(parse_format(&bytes[body..end])?);
        }
        // Chunks are padded to an even length.
        at = end + (size as usize & 1);
    }
    Err(invalid("WAV file has no data"))
}

fn parse_format(fmt: &[u8]) -> io::Result<Format> {
    if fmt.len() < 16 {
        return Err(invalid("WAV format chunk is too short"));
    }
    let u16_at = |i: usize| u16::from_le_bytes([fmt[i], fmt[i + 1]]);
    let (mut tag, channels, block_align, bits) = (u16_at(0), u16_at(2), u16_at(12), u16_at(14));
    let rate = u32::from_le_bytes(fmt[4..8].try_into().unwrap());
    if tag == 0xFFFE {
        // WAVE_FORMAT_EXTENSIBLE: the sub-format GUID starts with the plain format tag.
        if fmt.len() < 26 {
            return Err(invalid("WAV extensible format chunk is too short"));
        }
        tag = u16_at(24);
    }
    let float = match (tag, bits) {
        (1, 8 | 16 | 24 | 32) => false,
        (3, 32) => true,
        _ => return Err(invalid(&format!("unsupported WAV encoding (format {tag}, {bits} bits)"))),
    };
    if channels == 0 || rate == 0 || block_align as u32 != channels as u32 * (bits as u32 / 8) {
        return Err(invalid("WAV format chunk is inconsistent"));
    }
    Ok(Format { float, channels, rate, bits, block_align })
}

/// Fixes a segment's header from the file's length and returns the number of samples: recovers an uncounted last
/// append, drops a trailing odd byte, and gives a file cut off inside its header a fresh one. Refuses other WAV
/// files. It takes the writer's lock, so a live segment's repair fails with [`io::ErrorKind::WouldBlock`].
pub fn repair_segment(path: &Path) -> io::Result<u64> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    lock_writer(&file)?;
    let len = file.metadata()?.len();
    let mut head = Vec::with_capacity(HEADER_LEN as usize);
    (&mut file).take(HEADER_LEN).read_to_end(&mut head)?;
    // Our header, or the start of it, whatever its two size fields say.
    let ours = head.iter().zip(segment_header(0)).enumerate().all(|(i, (a, b))| matches!(i, 4..8 | 40..44) || *a == b);
    if !ours {
        return Err(invalid("not a Rukoo Voice audio segment"));
    }
    let samples = (len.saturating_sub(HEADER_LEN) / 2).min(MAX_SEGMENT_SAMPLES);
    let end = HEADER_LEN + samples * 2;
    if len > end {
        file.set_len(end)?;
    }
    let header = segment_header(samples);
    if head[..] != header[..] {
        write_all_at(&file, &header, 0)?;
    }
    file.sync_data()?;
    Ok(samples)
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

/// Positional writes, so the header patch and the next append never depend on a file cursor.
#[cfg(unix)]
fn write_all_at(file: &File, buf: &[u8], offset: u64) -> io::Result<()> {
    std::os::unix::fs::FileExt::write_all_at(file, buf, offset)
}

#[cfg(windows)]
fn write_all_at(file: &File, mut buf: &[u8], mut offset: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_write(buf, offset) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(n) => (buf, offset) = (&buf[n..], offset + n as u64),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testdir::TempDir;
    use std::io::Write;

    fn ramp(n: usize) -> Vec<i16> {
        (0..n).map(|i| (i as i16).wrapping_mul(7)).collect()
    }

    #[test]
    fn a_failed_header_write_leaves_no_file() {
        let dir = TempDir::new("header-fails");
        let path = dir.path().join("000001.wav");
        let err = SegmentWriter::create_with(&path, |_, _, _| Err(io::Error::other("disk full"))).err().unwrap();
        assert_eq!(err.to_string(), "disk full");
        assert!(!path.exists(), "the half-made file stays");
        // The number is free again.
        SegmentWriter::create(&path).unwrap();
    }

    #[test]
    fn never_overwrites_an_existing_segment() {
        let dir = TempDir::new("exists");
        let path = dir.path().join("000001.wav");
        SegmentWriter::create(&path).unwrap();
        assert_eq!(SegmentWriter::create(&path).err().unwrap().kind(), io::ErrorKind::AlreadyExists);
    }

    #[test]
    fn repair_counts_every_whole_sample_on_disk() {
        let dir = TempDir::new("repair");
        let path = dir.path().join("000001.wav");
        SegmentWriter::create(&path).unwrap().append(&ramp(10)).unwrap();
        OpenOptions::new().append(true).open(&path).unwrap().write_all(&[5, 0, 6, 0, 7]).unwrap();
        assert_eq!(repair_segment(&path).unwrap(), 12);
        assert_eq!(std::fs::metadata(&path).unwrap().len(), 44 + 24);
        let bytes = std::fs::read(&path).unwrap();
        let size_at = |at: usize| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap());
        assert_eq!((size_at(4), size_at(40)), (36 + 24, 24));
        let mut expected = ramp(10);
        expected.extend([5, 6]);
        assert_eq!(read_wav_i16(&path).unwrap().0, expected);
        // Running it again changes nothing.
        assert_eq!(repair_segment(&path).unwrap(), 12);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn repair_gives_a_cut_off_header_a_fresh_one() {
        let dir = TempDir::new("short");
        let path = dir.path().join("000001.wav");
        std::fs::write(&path, &segment_header(0)[..20]).unwrap();
        assert_eq!(repair_segment(&path).unwrap(), 0);
        assert_eq!(std::fs::read(&path).unwrap(), segment_header(0));
        std::fs::write(&path, b"").unwrap();
        assert_eq!(repair_segment(&path).unwrap(), 0);
        assert!(hound::WavReader::open(&path).is_ok());
    }

    #[test]
    fn repair_refuses_other_wav_files() {
        let dir = TempDir::new("foreign");
        let path = dir.path().join("music.wav");
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 44_100,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&path, spec).unwrap();
        for s in 0..100i16 {
            w.write_sample(s).unwrap();
        }
        w.finalize().unwrap();
        let before = std::fs::read(&path).unwrap();
        assert_eq!(repair_segment(&path).unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
