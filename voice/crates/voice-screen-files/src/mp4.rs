//! A box walker for the fragmented MP4 files the screen process writes: index, repair and cut. Only complete
//! `moof`+`mdat` pairs count. A cut starts at the latest fragment at or before its start whose first sample is a sync
//! sample, copies `ftyp`, `moov` and the fragments, renumbers `mfhd` from 1 and rewrites each `tfhd.base_data_offset`.
//! Media Foundation's files (map-platform 2) have absolute base data offsets and no `tfdt`.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::Path;
use std::time::Instant;

/// One `moof`+`mdat` pair. `start` and `duration` are in the track's timescale.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fragment {
    pub offset: u64,
    pub moof_size: u64,
    pub mdat_size: u64,
    pub start: u64,
    pub duration: u64,
    pub samples: u32,
    pub first_sync: bool,
}

impl Fragment {
    pub fn bytes(&self) -> u64 {
        self.moof_size + self.mdat_size
    }

    pub fn end(&self) -> u64 {
        self.start.saturating_add(self.duration)
    }
}

/// `complete_len` is the end of the last complete box.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Index {
    pub timescale: u32,
    pub ftyp: Range<u64>,
    pub moov: Range<u64>,
    pub fragments: Vec<Fragment>,
    pub complete_len: u64,
    pub file_len: u64,
}

impl Index {
    /// Media time in ms, rounded down.
    pub fn to_ms(&self, units: u64) -> u64 {
        scale(units, 1_000, u64::from(self.timescale.max(1)))
    }

    /// Media time in ms, rounded up.
    pub fn to_ms_ceil(&self, units: u64) -> u64 {
        let (ts, ms) = (u64::from(self.timescale.max(1)), self.to_ms(units));
        ms + u64::from(scale(ms, ts, 1_000) < units)
    }

    fn units(&self, ms: u64) -> u64 {
        scale(ms, u64::from(self.timescale.max(1)), 1_000)
    }

    fn cut_of(&self, fragments: &[Fragment], bytes: u64) -> Option<Cut> {
        let (first, last) = (fragments.first()?, fragments.last()?);
        Some(Cut { start_ms: self.to_ms(first.start), end_ms: self.to_ms_ceil(last.end()), bytes })
    }
}

fn scale(value: u64, mul: u64, div: u64) -> u64 {
    (u128::from(value) * u128::from(mul) / u128::from(div.max(1))) as u64
}

/// The largest `moov` or `moof` read into memory; anything larger isn't one of ours.
const MAX_HEAD_BOX: u64 = 16 << 20;
/// `trun` sample flags: the sample is not a sync sample.
const NON_SYNC: u32 = 0x0001_0000;

#[derive(Clone, Copy, Debug)]
struct Header {
    kind: [u8; 4],
    offset: u64,
    size: u64,
}

impl Header {
    fn end(&self) -> u64 {
        self.offset + self.size
    }
}

/// The complete, sane box header at `offset`. Size 0 ("to the end") can't be told from a box still being written,
/// and an end that overflows a `u64` would make the walk loop forever.
fn read_header(file: &mut (impl Read + Seek), offset: u64, len: u64) -> io::Result<Option<Header>> {
    let fits = |n: u64| offset.checked_add(n).is_some_and(|end| end <= len);
    if !fits(8) {
        return Ok(None);
    }
    file.seek(SeekFrom::Start(offset))?;
    let mut head = [0u8; 16];
    file.read_exact(&mut head[..8])?;
    let kind = [head[4], head[5], head[6], head[7]];
    let (size, header) = match u32::from_be_bytes([head[0], head[1], head[2], head[3]]) {
        0 => return Ok(None),
        1 if !fits(16) => return Ok(None),
        1 => {
            file.read_exact(&mut head[8..])?;
            (be64(&head, 8).unwrap_or(0), 16)
        }
        n => (u64::from(n), 8),
    };
    Ok((size >= header && offset.checked_add(size).is_some()).then_some(Header { kind, offset, size }))
}

fn read_box(file: &mut (impl Read + Seek), h: &Header) -> io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(h.offset))?;
    let mut buf = vec![0u8; h.size as usize];
    file.read_exact(&mut buf)?;
    Ok(buf)
}

fn be32(buf: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(buf.get(at..at + 4)?.try_into().ok()?))
}

fn be64(buf: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(buf.get(at..at + 8)?.try_into().ok()?))
}

/// The child boxes in `buf[start..end]`: type, start of the box and of its payload, end.
fn children(buf: &[u8], start: usize, end: usize) -> Vec<([u8; 4], usize, usize, usize)> {
    let mut out = Vec::new();
    let mut at = start;
    while at + 8 <= end {
        let Some(size) = be32(buf, at) else { break };
        let kind: [u8; 4] = buf[at + 4..at + 8].try_into().unwrap();
        let (size, header) = match size {
            1 => match be64(buf, at + 8).and_then(|large| usize::try_from(large).ok()) {
                Some(large) => (large, 16),
                None => break,
            },
            0 => (end - at, 8),
            n => (n as usize, 8),
        };
        let Some(box_end) = at.checked_add(size).filter(|e| *e <= end && size >= header) else { break };
        out.push((kind, at, at + header, box_end));
        at = box_end;
    }
    out
}

fn child(buf: &[u8], start: usize, end: usize, kind: &[u8; 4]) -> Option<(usize, usize)> {
    children(buf, start, end).into_iter().find(|(k, ..)| k == kind).map(|(_, _, payload, end)| (payload, end))
}

/// What `moov` says: the video track's timescale and its `trex` defaults.
#[derive(Clone, Copy, Debug, Default)]
struct Movie {
    timescale: u32,
    default_duration: u32,
    default_flags: u32,
}

fn payload_start(buf: &[u8]) -> usize {
    let header = if be32(buf, 0) == Some(1) { 16 } else { 8 };
    header.min(buf.len())
}

fn parse_moov(buf: &[u8]) -> Movie {
    let (start, end) = (payload_start(buf), buf.len());
    let timescale = child(buf, start, end, b"trak")
        .and_then(|(trak, end)| child(buf, trak, end, b"mdia"))
        .and_then(|(mdia, end)| child(buf, mdia, end, b"mdhd"))
        .and_then(|(mdhd, _)| be32(buf, mdhd + if *buf.get(mdhd)? == 1 { 20 } else { 12 }));
    let trex = child(buf, start, end, b"mvex").and_then(|(mvex, end)| child(buf, mvex, end, b"trex"));
    // After version and flags, track_ID and default_sample_description_index.
    let default = |at: usize| trex.and_then(|(trex, _)| be32(buf, trex + at)).unwrap_or(0);
    Movie { timescale: timescale.unwrap_or(0), default_duration: default(12), default_flags: default(20) }
}

/// What a `moof`'s first `traf` holds, and where the fields a cut rewrites sit: `mfhd`'s sequence number, each
/// `tfhd.base_data_offset` and each `tfdt.baseMediaDecodeTime` (64 bits in version 1; the macOS muxer's only).
#[derive(Clone, Debug, Default)]
struct Moof {
    sequence_at: Option<usize>,
    base_offsets_at: Vec<usize>,
    decode_times_at: Vec<(usize, bool)>,
    decode_time: Option<u64>,
    samples: u32,
    duration: u64,
    first_sync: bool,
}

impl Moof {
    fn add(&mut self, count: u32, duration: u64, first_sync: bool) {
        if self.samples == 0 {
            self.first_sync = first_sync;
        }
        self.samples = self.samples.saturating_add(count);
        self.duration = self.duration.saturating_add(duration);
    }
}

fn parse_moof(buf: &[u8], movie: &Movie) -> Option<Moof> {
    let mut moof = Moof::default();
    let mut first_traf = true;
    for (kind, _, payload, child_end) in children(buf, payload_start(buf), buf.len()) {
        match &kind {
            b"mfhd" => moof.sequence_at = Some(payload + 4),
            b"traf" => {
                parse_traf(buf, payload, child_end, movie, &mut moof, first_traf)?;
                first_traf = false;
            }
            _ => {}
        }
    }
    (!first_traf).then_some(moof)
}

fn parse_traf(buf: &[u8], start: usize, end: usize, movie: &Movie, moof: &mut Moof, timing: bool) -> Option<()> {
    let (tfhd, _) = child(buf, start, end, b"tfhd")?;
    let flags = be32(buf, tfhd)? & 0x00FF_FFFF;
    // The optional fields after version and flags and track_ID, each there when its flag is.
    let mut at = tfhd + 8;
    let mut field = |bit: u32, len: usize| {
        let here = at;
        at += if flags & bit != 0 { len } else { 0 };
        (flags & bit != 0).then_some(here)
    };
    moof.base_offsets_at.extend(field(0x01, 8));
    field(0x02, 4);
    let default_duration = field(0x08, 4).map_or(Some(movie.default_duration), |at| be32(buf, at))?;
    field(0x10, 4);
    let default_flags = field(0x20, 4).map_or(Some(movie.default_flags), |at| be32(buf, at))?;
    if let Some((tfdt, tfdt_end)) = child(buf, start, end, b"tfdt") {
        // After the version and flags, version 1 holds a 64-bit time and version 0 a 32-bit one.
        let wide = buf.get(tfdt) == Some(&1);
        if tfdt + if wide { 12 } else { 8 } > tfdt_end {
            return None;
        }
        moof.decode_times_at.push((tfdt + 4, wide));
        if timing {
            moof.decode_time = Some(if wide { be64(buf, tfdt + 4)? } else { u64::from(be32(buf, tfdt + 4)?) });
        }
    }
    if !timing {
        return Some(());
    }
    for (_, _, trun, trun_end) in children(buf, start, end).into_iter().filter(|(kind, ..)| kind == b"trun") {
        let flags = be32(buf, trun)? & 0x00FF_FFFF;
        let count = be32(buf, trun + 4)?;
        // After the count: the data offset (0x001) and the first sample's flags (0x004), then 4 bytes per sample
        // for each of duration (0x100), size (0x200), flags (0x400) and composition offset (0x800).
        let first_flags_at = trun + 8 + 4 * (flags & 0x001).count_ones() as usize;
        let first_flags = if flags & 0x004 != 0 { Some(be32(buf, first_flags_at)?) } else { None };
        let at = trun + 8 + 4 * (flags & 0x005).count_ones() as usize;
        let per_sample = 4 * (flags & 0xF00).count_ones() as usize;
        if per_sample == 0 {
            // Every sample takes the defaults: no bytes to walk, so a huge count costs nothing.
            if count > 0 {
                let first = first_flags.unwrap_or(default_flags) & NON_SYNC == 0;
                moof.add(count, u64::from(count) * u64::from(default_duration), first);
            }
            continue;
        }
        // A count the box can't hold is a damaged box.
        if (count as usize)
            .checked_mul(per_sample)
            .and_then(|bytes| at.checked_add(bytes))
            .is_none_or(|samples_end| samples_end > trun_end)
        {
            return None;
        }
        for i in 0..count as usize {
            let sample = at + i * per_sample;
            let duration = if flags & 0x100 != 0 { be32(buf, sample)? } else { default_duration };
            let sample_flags = match first_flags {
                _ if flags & 0x400 != 0 => be32(buf, sample + 4 * (flags & 0x300).count_ones() as usize)?,
                Some(first) if i == 0 => first,
                _ => default_flags,
            };
            moof.add(1, u64::from(duration), sample_flags & NON_SYNC == 0);
        }
    }
    Some(())
}

/// Walks the boxes of `len` bytes up to the first incomplete one. A `moof` counts, and moves `complete_len` past it,
/// once the `mdat` after it is complete.
pub fn index(file: &mut (impl Read + Seek), len: u64) -> io::Result<Index> {
    let mut index =
        Index { timescale: 0, ftyp: 0..0, moov: 0..0, fragments: Vec::new(), complete_len: 0, file_len: len };
    let mut movie = Movie::default();
    let mut pending: Option<(Header, Moof)> = None;
    let (mut next_start, mut offset) = (0u64, 0u64);
    while let Some(h) = read_header(file, offset, len)?.filter(|h| h.end() <= len) {
        match &h.kind {
            b"ftyp" => index.ftyp = h.offset..h.end(),
            b"moov" if h.size <= MAX_HEAD_BOX => {
                index.moov = h.offset..h.end();
                movie = parse_moov(&read_box(file, &h)?);
                index.timescale = movie.timescale;
            }
            b"moof" if h.size <= MAX_HEAD_BOX => {
                // A moof without its mdat is dropped when anything else follows it.
                pending = parse_moof(&read_box(file, &h)?, &movie).map(|m| (h, m));
                offset = h.end();
                continue;
            }
            b"mdat" => {
                if let Some((moof_header, moof)) = pending.take() {
                    let start = moof.decode_time.unwrap_or(next_start);
                    next_start = start.saturating_add(moof.duration);
                    index.fragments.push(Fragment {
                        offset: moof_header.offset,
                        moof_size: moof_header.size,
                        mdat_size: h.size,
                        start,
                        duration: moof.duration,
                        samples: moof.samples,
                        first_sync: moof.first_sync,
                    });
                }
            }
            _ => {}
        }
        pending = None;
        index.complete_len = h.end();
        offset = h.end();
    }
    Ok(index)
}

pub fn index_path(path: &Path) -> io::Result<Index> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    index(&mut file, len)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Repaired {
    pub kept: u64,
    pub cut: u64,
}

/// Truncates the file to its last complete box, so after a hard kill, power loss or full disk it plays to its end.
pub fn repair(path: &Path) -> io::Result<Repaired> {
    let index = index_path(path)?;
    let cut = index.file_len - index.complete_len;
    if cut > 0 {
        let file = OpenOptions::new().write(true).open(path)?;
        file.set_len(index.complete_len)?;
        file.sync_all()?;
    }
    Ok(Repaired { kept: index.complete_len, cut })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cut {
    pub start_ms: u64,
    pub end_ms: u64,
    pub bytes: u64,
}

/// The fragments a cut of `[from_ms, to_ms]` copies: from the latest at or before `from_ms` that starts on a sync
/// sample to the last that starts before `to_ms`.
pub fn select(index: &Index, from_ms: u64, to_ms: u64) -> Option<Range<usize>> {
    let fragments = &index.fragments;
    let (from, to) = (index.units(from_ms), index.units(to_ms.max(from_ms)));
    let first = fragments.iter().position(|f| f.end() > from)?;
    if fragments[first].start > to {
        return None;
    }
    let start = match (0..=first).rev().find(|&i| fragments[i].first_sync) {
        Some(start) => start,
        // Nothing before starts on a keyframe: the first one within the range that does.
        None => (first..fragments.len())
            .take_while(|&i| fragments[i].start < to || i == first)
            .find(|&i| fragments[i].first_sync)?,
    };
    let last = (start..fragments.len()).take_while(|&i| fragments[i].start < to || i == start || i <= first).last()?;
    Some(start..last + 1)
}

/// What a cut of `[from_ms, to_ms]` would hold, without making it.
pub fn plan(index: &Index, from_ms: u64, to_ms: u64) -> Option<Cut> {
    let fragments = &index.fragments[select(index, from_ms, to_ms)?];
    let head = (index.ftyp.end - index.ftyp.start) + (index.moov.end - index.moov.start);
    index.cut_of(fragments, head + fragments.iter().map(Fragment::bytes).sum::<u64>())
}

/// Copies the fragments covering `[from_ms, to_ms]` of `src` into `dst`. `None` when no complete fragment overlaps.
pub fn cut(src: &Path, from_ms: u64, to_ms: u64, dst: &Path) -> io::Result<Option<Cut>> {
    cut_until(src, from_ms, to_ms, dst, None)
}

/// `cut`, stopped with `TimedOut` when `deadline` passes between two fragments. A failed cut removes `dst`; a
/// finished one is synced.
pub fn cut_until(src: &Path, from: u64, to: u64, dst: &Path, deadline: Option<Instant>) -> io::Result<Option<Cut>> {
    let mut source = File::open(src)?;
    let len = source.metadata()?.len();
    let index = index(&mut source, len)?;
    if index.ftyp.is_empty() || index.moov.is_empty() {
        return Ok(None);
    }
    let Some(range) = select(&index, from, to) else { return Ok(None) };
    let fragments = &index.fragments[range];
    let moov = Header { kind: *b"moov", offset: index.moov.start, size: index.moov.end - index.moov.start };
    let movie = parse_moov(&read_box(&mut source, &moov)?);
    let mut write = || -> io::Result<u64> {
        let mut out = File::create(dst)?;
        let mut written = 0u64;
        for range in [&index.ftyp, &index.moov] {
            source.seek(SeekFrom::Start(range.start))?;
            written += io::copy(&mut (&mut source).take(range.end - range.start), &mut out)?;
        }
        // A clip of a file that states decode times (the macOS muxer's) would start late: its times start at 0
        // instead. Media Foundation's files have no `tfdt`, so their clips already start at 0.
        let mut rebase = None;
        for (n, f) in fragments.iter().enumerate() {
            if deadline.is_some_and(|d| Instant::now() >= d) {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "the cut ran out of time"));
            }
            let mut moof = read_box(&mut source, &Header { kind: *b"moof", offset: f.offset, size: f.moof_size })?;
            relocate(&mut moof, &movie, f.offset, written, n, &mut rebase)?;
            out.write_all(&moof)?;
            source.seek(SeekFrom::Start(f.offset + f.moof_size))?;
            if io::copy(&mut (&mut source).take(f.mdat_size), &mut out)? != f.mdat_size {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            written += f.moof_size + f.mdat_size;
        }
        out.sync_all()?;
        Ok(written)
    };
    let result = write();
    if result.is_err() {
        let _ = std::fs::remove_file(dst);
    }
    Ok(index.cut_of(fragments, result?))
}

fn relocate(
    moof: &mut [u8],
    movie: &Movie,
    offset: u64,
    written: u64,
    n: usize,
    rebase: &mut Option<u64>,
) -> io::Result<()> {
    let parsed = parse_moof(moof, movie).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "a moof changed"))?;
    if let Some(at) = parsed.sequence_at {
        moof[at..at + 4].copy_from_slice(&(n as u32 + 1).to_be_bytes());
    }
    // Base data offsets are file positions: move them by as much as the moof moved.
    for at in parsed.base_offsets_at {
        let moved = be64(moof, at).unwrap_or(0).wrapping_sub(offset).wrapping_add(written);
        moof[at..at + 8].copy_from_slice(&moved.to_be_bytes());
    }
    if n == 0 {
        *rebase = parsed.decode_time;
    }
    for (at, wide) in parsed.decode_times_at {
        let Some(base) = *rebase else { break };
        if wide {
            let time = be64(moof, at).unwrap_or(0).saturating_sub(base);
            moof[at..at + 8].copy_from_slice(&time.to_be_bytes());
        } else {
            let time = u64::from(be32(moof, at).unwrap_or(0)).saturating_sub(base);
            moof[at..at + 4].copy_from_slice(&u32::try_from(time).unwrap_or(u32::MAX).to_be_bytes());
        }
    }
    Ok(())
}

/// Append independently encoded Windows fragments with the same format to one stream.
/// Media Foundation uses absolute byte offsets and implicit decode times.
pub fn write_windows_fragment(
    out: &mut impl Write,
    fragment: &mut [u8],
    offset: u64,
    written: u64,
    n: usize,
) -> io::Result<()> {
    relocate(fragment, &Movie::default(), offset, written, n, &mut None)?;
    out.write_all(fragment)
}

pub fn fragment_ms(index: &Index) -> Vec<u64> {
    index.fragments.iter().map(|f| index.to_ms(f.end()) - index.to_ms(f.start)).collect()
}
