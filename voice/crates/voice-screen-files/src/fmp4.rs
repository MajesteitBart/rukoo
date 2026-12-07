//! Writes VideoToolbox H.264 samples (4-byte AVCC lengths) as fragmented MP4 (voice/RECORDING.md). Each fragment
//! starts on a sync sample and is one write, so repair can drop a torn tail; default-base-is-moof makes the trun
//! offsets relocatable for clipping. Flush at most every 5 s; sync the finished file before `video_end`.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::time::{Duration, Instant};

/// 15,000 units a second, as in RECORDING.md; `FPS` is the `video` line's nominal frame rate.
pub const TIMESCALE: u32 = 15_000;
pub const FPS: u32 = 15;
/// The shortest fragment, in timescale units: one second, as on Windows.
pub const MIN_FRAGMENT: u64 = TIMESCALE as u64;
/// `trun` sample flags of a sync sample (a keyframe), and of one that depends on others.
pub const SYNC_FLAGS: u32 = 0x0200_0000;
pub const NON_SYNC_FLAGS: u32 = 0x0101_0000;

/// The longest the writer goes between asking the OS to put fragments on the disk.
const SYNC_AFTER: Duration = Duration::from_secs(5);
const TRACK_ID: u32 = 1;
const MATRIX: [u32; 9] = [0x0001_0000, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000];

#[derive(Debug)]
pub enum Error {
    /// A value too large for its 32-bit field (16-bit for the SPS and PPS lengths).
    TooLarge { what: &'static str, value: u64 },
    /// The writer can't make the file from these arguments.
    Invalid(&'static str),
    /// Writing or syncing the file failed.
    Io(io::Error),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::TooLarge { what, value } => write!(f, "a {what} of {value} doesn't fit the format"),
            Error::Invalid(why) => f.write_str(why),
            Error::Io(e) => write!(f, "can't write the video file: {e}"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io(e) => Some(e),
            _ => None,
        }
    }
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Error {
        Error::Io(e)
    }
}

/// `value` as a 32-bit field, or the error that keeps a corrupt file from being written.
fn fits(value: u64, what: &'static str) -> Result<u32, Error> {
    u32::try_from(value).map_err(|_| Error::TooLarge { what, value })
}

/// `units` is media time in timescale units from the first sample.
struct Sample {
    units: u64,
    sync: bool,
    data: Vec<u8>,
}

pub struct Mp4Writer {
    file: File,
    timescale: u32,
    /// The meeting time of media time 0.
    origin: Option<u64>,
    /// The newest sample's media time, which the next one must pass.
    newest: Option<u64>,
    /// The newest sample, waiting for the next one's time to give it its duration.
    pending: Option<Sample>,
    open: Vec<(Sample, u32)>,
    sequence: u32,
    /// Media time and `moof` offset of each fragment that starts on a sync sample, for `mfra`.
    sync_points: Vec<(u64, u64)>,
    last_sync: Instant,
    written: u64,
}

impl Mp4Writer {
    /// Creates `path`, which must not exist, with `ftyp` and `moov`; `sps` and `pps` come without start codes.
    pub fn create(path: &Path, timescale: u32, width: u16, height: u16, sps: &[u8], pps: &[u8]) -> Result<Self, Error> {
        if timescale == 0 {
            return Err(Error::Invalid("the timescale is 0"));
        }
        let head = [ftyp(), moov(timescale, width, height, &avcc(sps, pps)?)].concat();
        let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
        if let Err(e) = file.write_all(&head) {
            // Nothing keeps a failed start at `path`, so its number can be used again.
            drop(file);
            let _ = std::fs::remove_file(path);
            return Err(Error::Io(e));
        }
        Ok(Mp4Writer {
            file,
            timescale,
            origin: None,
            newest: None,
            pending: None,
            open: Vec::new(),
            sequence: 0,
            sync_points: Vec::new(),
            last_sync: Instant::now(),
            written: head.len() as u64,
        })
    }

    /// Adds the sample captured at meeting time `t` (ms), written once the next one gives it its duration. A `t` not
    /// after the last one's becomes one unit after it, as on Windows; a size or duration too large changes nothing.
    pub fn add(&mut self, t: u64, sync: bool, data: &[u8]) -> Result<(), Error> {
        fits(data.len() as u64, "sample size")?;
        // The first sample is media time 0, whatever its meeting time.
        let at = self.units_at(t);
        let units = self.newest.map_or(at, |last| at.max(last.saturating_add(1)));
        let duration = self
            .pending
            .as_ref()
            .map(|pending| fits(units.saturating_sub(pending.units), "sample duration"))
            .transpose()?;
        self.origin.get_or_insert(t);
        self.newest = Some(units);
        if let (Some(pending), Some(duration)) = (self.pending.take(), duration) {
            self.push(pending, duration)?;
        }
        self.pending = Some(Sample { units, sync, data: data.to_vec() });
        Ok(())
    }

    /// Whether the sample at `t` should be a keyframe: the fragment it would join (a held keyframe starts the next
    /// one) already holds [`MIN_FRAGMENT`].
    pub fn needs_keyframe(&self, t: u64) -> bool {
        let pending = self.pending.as_ref();
        let start = match self.open_start() {
            Some(start) => Some(
                pending.filter(|p| p.sync && p.units.saturating_sub(start) >= MIN_FRAGMENT).map_or(start, |p| p.units),
            ),
            None => pending.map(|pending| pending.units),
        };
        start.is_some_and(|start| self.units_at(t).saturating_sub(start) >= MIN_FRAGMENT)
    }

    /// The meeting time the file ends at so far, for `video_end`: the newest sample plus one nominal frame.
    pub fn end(&self) -> u64 {
        let Some(origin) = self.origin else { return 0 };
        let units = self.pending.as_ref().map_or(0, |p| p.units.saturating_add(u64::from(self.frame_units())));
        let ms = u128::from(units) * 1_000 / u128::from(self.timescale.max(1));
        origin + u64::try_from(ms).unwrap_or(u64::MAX)
    }

    /// Writes the held sample with one frame's duration, the open fragment and `mfra`, syncs, and returns the size.
    pub fn finish(mut self) -> Result<u64, Error> {
        let duration = self.frame_units();
        if let Some(pending) = self.pending.take() {
            self.push(pending, duration)?;
        }
        self.write_fragment()?;
        if !self.sync_points.is_empty() {
            let mfra = self.mfra();
            self.file.write_all(&mfra)?;
            self.written += mfra.len() as u64;
        }
        self.file.sync_all()?;
        Ok(self.size())
    }

    /// Closes the file without `finish`, as after an error; it reads like a file a hard kill left. Returns its size.
    pub fn abandon(self) -> u64 {
        self.size()
    }

    fn size(&self) -> u64 {
        self.file.metadata().map(|meta| meta.len()).unwrap_or(self.written)
    }

    fn open_start(&self) -> Option<u64> {
        self.open.first().map(|(sample, _)| sample.units)
    }

    fn units_at(&self, t: u64) -> u64 {
        let Some(origin) = self.origin else { return 0 };
        let units = (u128::from(t.saturating_sub(origin)) * u128::from(self.timescale) + 500) / 1_000;
        u64::try_from(units).unwrap_or(u64::MAX)
    }

    fn frame_units(&self) -> u32 {
        (self.timescale / FPS).max(1)
    }

    /// Puts a sample into the open fragment, which a sync sample ends first once it is long enough.
    fn push(&mut self, sample: Sample, duration: u32) -> Result<(), Error> {
        if sample.sync && self.open_start().is_some_and(|start| sample.units.saturating_sub(start) >= MIN_FRAGMENT) {
            self.write_fragment()?;
        }
        self.open.push((sample, duration));
        Ok(())
    }

    /// Writes the open fragment as one `moof`+`mdat` pair, its `trun` data offset relative to the `moof`.
    fn write_fragment(&mut self) -> Result<(), Error> {
        if self.open.is_empty() {
            return Ok(());
        }
        let samples = std::mem::take(&mut self.open);
        self.sequence = self.sequence.saturating_add(1);
        let (base, first_sync) = (samples[0].0.units, samples[0].0.sync);
        // The sample count, then the data offset, patched below. Reserved up front: this runs for every fragment.
        let mut run = Vec::with_capacity(8 + 12 * samples.len());
        run.extend_from_slice(&fits(samples.len() as u64, "sample count")?.to_be_bytes());
        run.extend_from_slice(&0i32.to_be_bytes());
        let mut payload = 0u64;
        for (sample, duration) in &samples {
            let size = fits(sample.data.len() as u64, "sample size")?;
            payload += u64::from(size);
            let flags = if sample.sync { SYNC_FLAGS } else { NON_SYNC_FLAGS };
            for field in [*duration, size, flags] {
                run.extend_from_slice(&field.to_be_bytes());
            }
        }
        // The mdat's 32-bit size counts its 8-byte header.
        let mdat_size = fits(payload + 8, "fragment size")?;
        let mut trun = bx(b"trun", &full(0, 0x000701, &run));
        let tfhd = bx(b"tfhd", &full(0, 0x020000, &TRACK_ID.to_be_bytes()));
        let tfdt = bx(b"tfdt", &full(1, 0, &base.to_be_bytes()));
        let mfhd = bx(b"mfhd", &full(0, 0, &self.sequence.to_be_bytes()));
        // The data offset (at 16 in the trun box) is where the mdat's payload lies, from the moof's start.
        let moof_len = 8 + mfhd.len() + 8 + tfhd.len() + tfdt.len() + trun.len();
        let data_offset = i32::try_from(moof_len + 8)
            .map_err(|_| Error::TooLarge { what: "fragment header", value: moof_len as u64 + 8 })?;
        trun[16..20].copy_from_slice(&data_offset.to_be_bytes());
        let moof = bx(b"moof", &[mfhd, bx(b"traf", &[tfhd, tfdt, trun].concat())].concat());
        let mut pair = Vec::with_capacity(moof.len() + payload as usize + 8);
        pair.extend_from_slice(&moof);
        pair.extend_from_slice(&mdat_size.to_be_bytes());
        pair.extend_from_slice(b"mdat");
        for (sample, _) in &samples {
            pair.extend_from_slice(&sample.data);
        }
        let at = self.written;
        self.file.write_all(&pair)?;
        self.written += pair.len() as u64;
        if first_sync {
            self.sync_points.push((base, at));
        }
        if self.last_sync.elapsed() >= SYNC_AFTER {
            self.file.sync_data()?;
            self.last_sync = Instant::now();
        }
        Ok(())
    }

    /// `mfra` with one `tfra` entry per sync point: time, `moof` offset, and traf, trun and sample number 1.
    fn mfra(&self) -> Vec<u8> {
        // After the track id: 26 reserved bits, then the byte counts of the traf, trun and sample numbers minus one.
        let mut payload = u32s(&[TRACK_ID, 0, self.sync_points.len() as u32]);
        for (time, moof) in &self.sync_points {
            payload.extend([time.to_be_bytes(), moof.to_be_bytes()].concat());
            payload.extend_from_slice(&[1, 1, 1]);
        }
        bx(b"mfra", &bx(b"tfra", &full(1, 0, &payload)))
    }
}

fn bx(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    [&(payload.len() as u32 + 8).to_be_bytes()[..], kind, payload].concat()
}

/// A full box's payload: version, 24-bit flags, then `rest`.
fn full(version: u8, flags: u32, rest: &[u8]) -> Vec<u8> {
    [&[version][..], &flags.to_be_bytes()[1..], rest].concat()
}

fn u32s(values: &[u32]) -> Vec<u8> {
    values.iter().flat_map(|value| value.to_be_bytes()).collect()
}

/// The `avcC` payload: version 1, profile, compatibility and level from the SPS, 4-byte lengths, then both sets.
fn avcc(sps: &[u8], pps: &[u8]) -> Result<Vec<u8>, Error> {
    if sps.len() < 4 {
        return Err(Error::Invalid("the SPS is shorter than the four bytes an avcC box repeats"));
    }
    if pps.is_empty() {
        return Err(Error::Invalid("the PPS is empty"));
    }
    let len =
        |set: &[u8], what| u16::try_from(set.len()).map_err(|_| Error::TooLarge { what, value: set.len() as u64 });
    let (sps_len, pps_len) = (len(sps, "SPS length")?.to_be_bytes(), len(pps, "PPS length")?.to_be_bytes());
    Ok([&[1, sps[1], sps[2], sps[3], 0xff, 0xe1][..], &sps_len, sps, &[1], &pps_len, pps].concat())
}

fn ftyp() -> Vec<u8> {
    bx(b"ftyp", &[&b"isom"[..], &0x200u32.to_be_bytes(), b"isomiso5iso6avc1mp41"].concat())
}

fn empty_table(kind: &[u8; 4]) -> Vec<u8> {
    bx(kind, &full(0, 0, &0u32.to_be_bytes()))
}

/// `moov` for one H.264 track, with `mvex/trex` making non-sync the default sample flags.
fn moov(timescale: u32, width: u16, height: u16, avcc: &[u8]) -> Vec<u8> {
    // Creation, modification, the movie timescale, duration, rate, volume 1.0 with 10 reserved bytes, the matrix,
    // pre_defined, the next track id.
    let mvhd = [&[0, 0, 1_000, 0, 0x0001_0000, 0x0100_0000, 0, 0][..], &MATRIX, &[0; 6], &[TRACK_ID + 1]].concat();
    let mvhd = bx(b"mvhd", &full(0, 0, &u32s(&mvhd)));
    // Creation, modification, track id, reserved, duration, 8 reserved bytes, layer, alternate group, volume,
    // reserved, the matrix, width and height in 16.16.
    let size = [u32::from(width) << 16, u32::from(height) << 16];
    let tkhd = u32s(&[&[0, 0, TRACK_ID, 0, 0, 0, 0, 0, 0][..], &MATRIX, &size].concat());
    let tkhd = bx(b"tkhd", &full(0, 0x0000_0007, &tkhd));
    // Creation, modification, timescale, duration, language "und".
    let mdhd = bx(b"mdhd", &full(0, 0, &u32s(&[0, 0, timescale, 0, 0x55c4_0000])));
    let hdlr = bx(b"hdlr", &full(0, 0, b"\0\0\0\0vide\0\0\0\0\0\0\0\0\0\0\0\0VideoHandler\0"));
    let vmhd = bx(b"vmhd", &full(0, 1, &[0u8; 8]));
    let dref = [full(0, 0, &1u32.to_be_bytes()), bx(b"url ", &full(0, 1, &[]))].concat();
    let dinf = bx(b"dinf", &bx(b"dref", &dref));
    // 6 reserved bytes and data reference index 1, pre_defined and reserved, width and height, 72 dpi both ways,
    // reserved, frame count 1, the compressor name, depth 24 and pre_defined -1.
    let dimensions = u32::from(width) << 16 | u32::from(height);
    let mut avc1 = u32s(&[0, 1, 0, 0, 0, 0, dimensions, 0x0048_0000, 0x0048_0000, 0]);
    avc1.extend([&[0, 1][..], &[0; 32], &[0x00, 0x18, 0xff, 0xff], &bx(b"avcC", avcc)].concat());
    let stsd = bx(b"stsd", &[full(0, 0, &1u32.to_be_bytes()), bx(b"avc1", &avc1)].concat());
    let stsz = bx(b"stsz", &full(0, 0, &[0; 8]));
    let stbl = bx(b"stbl", &[stsd, empty_table(b"stts"), empty_table(b"stsc"), stsz, empty_table(b"stco")].concat());
    let minf = bx(b"minf", &[vmhd, dinf, stbl].concat());
    let trak = bx(b"trak", &[tkhd, bx(b"mdia", &[mdhd, hdlr, minf].concat())].concat());
    let mvex = bx(b"mvex", &bx(b"trex", &full(0, 0, &u32s(&[TRACK_ID, 1, 0, 0, NON_SYNC_FLAGS]))));
    bx(b"moov", &[mvhd, trak, mvex].concat())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mp4;
    use crate::testdir::TempDir as TestDir;

    /// What VideoToolbox produced for a 320 x 180 frame (High profile, level 1.3), so `avcC` gets real bytes.
    const ENCODER_SPS: &[u8] = &[0x27, 0x64, 0x00, 0x0d, 0xac, 0x56, 0x50, 0x50, 0x67, 0xe7, 0x40];
    const ENCODER_PPS: &[u8] = &[0x28, 0xee, 0x3c, 0xb0];

    fn create(path: &Path) -> Mp4Writer {
        Mp4Writer::create(path, TIMESCALE, 320, 180, ENCODER_SPS, ENCODER_PPS).unwrap()
    }

    /// Frames `from..to` at 15 fps, with keyframes when the writer asks, as the screen process drives it.
    fn add_frames(writer: &mut Mp4Writer, from: u64, to: u64, size: impl Fn(u64) -> usize) {
        for n in from..to {
            let t = n * 200 / 3;
            let sync = n == 0 || writer.needs_keyframe(t);
            writer.add(t, sync, &vec![n as u8; size(n)]).unwrap();
        }
    }

    fn write_film(path: &Path) -> Mp4Writer {
        let mut writer = create(path);
        add_frames(&mut writer, 0, 90, |n| 200 + n as usize);
        writer
    }

    #[test]
    fn the_reader_cuts_a_clip_from_the_writers_output() {
        let dir = TestDir::new("fmp4-cut");
        let src = dir.path().join("000001.mp4");
        write_film(&src).finish().unwrap();
        let dst = dir.path().join("clip.mp4");
        let cut = mp4::cut(&src, 1_500, 2_500, &dst).unwrap().unwrap();
        assert!(cut.start_ms <= 1_500 && cut.end_ms >= 2_500, "{cut:?}");
        let index = mp4::index_path(&dst).unwrap();
        assert_eq!(index.complete_len, index.file_len);
        assert!(index.fragments.first().unwrap().first_sync);
        assert_eq!(cut.bytes, index.file_len);
    }

    #[test]
    fn a_torn_last_fragment_is_repaired_by_the_shared_code() {
        let dir = TestDir::new("fmp4-torn");
        let path = dir.path().join("000001.mp4");
        write_film(&path).finish().unwrap();
        let third = mp4::index_path(&path).unwrap().fragments[2];
        let bytes = std::fs::read(&path).unwrap();
        std::fs::write(&path, &bytes[..(third.offset + third.moof_size + 100) as usize]).unwrap();
        let torn = mp4::index_path(&path).unwrap();
        assert_eq!(torn.complete_len, third.offset);
        assert_eq!(torn.fragments.len(), 2);
        assert_eq!(mp4::repair(&path).unwrap().kept, third.offset);
        let after = mp4::index_path(&path).unwrap();
        assert_eq!(after.complete_len, after.file_len);
        assert!(mp4::cut(&path, 0, 5_000, &dir.path().join("clip.mp4")).unwrap().is_some());
    }

    #[test]
    fn a_growing_file_is_readable_between_fragments() {
        let dir = TestDir::new("fmp4-growing");
        let path = dir.path().join("000001.mp4");
        let mut writer = create(&path);
        add_frames(&mut writer, 0, 32, |_| 300);
        // Two fragments are complete while the third is open, and they read and cut before `finish`.
        let growing = mp4::index_path(&path).unwrap();
        assert_eq!(growing.fragments.len(), 2, "{growing:?}");
        assert_eq!(growing.complete_len, growing.file_len);
        let cut = mp4::cut(&path, 500, 1_500, &dir.path().join("clip.mp4")).unwrap().unwrap();
        assert!(cut.start_ms <= 500 && cut.end_ms >= 1_500, "{cut:?}");
        add_frames(&mut writer, 32, 90, |_| 300);
        writer.finish().unwrap();
        let full = mp4::index_path(&path).unwrap();
        assert_eq!(full.complete_len, full.file_len);
        assert_eq!(full.fragments.iter().map(|f| f.samples).sum::<u32>(), 90);
    }
}
