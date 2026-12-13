//! Where a window of recorded audio ends, and which recognized words belong to it. A port of
//! Ownkey's live segmentation (`meetings/segmentation.py`). The threshold uses only the 10 s
//! before each frame, so a window can be decided while the meeting still records. Orukeet drops
//! words when one decode window is long or mixes languages, which is why meetings are recognized
//! in windows of at most 27 s plus a little context. Positions are in samples at 16 kHz.

/// Samples per second of every stored track.
pub const RATE: usize = 16_000;
/// 50 ms: the unit energy is measured in.
pub const FRAME: usize = 800;
/// The most audio one window owns.
pub const CORE_LIMIT: usize = 27 * RATE;
/// Audio before a window that a timed recognizer hears but doesn't own: 0.6 s.
pub const LEFT_CONTEXT: usize = 9_600;
/// Audio after a window that has to be on disk before the window is cut, and that a timed
/// recognizer hears but doesn't own: 0.2 s.
pub const RIGHT_CONTEXT: usize = 3_200;
/// A window shorter than 0.08 s isn't worth a recognition call.
const MIN_DECODE: usize = 1_280;
/// A window this quiet holds no speech.
pub(crate) const SILENT_DB: f64 = -55.0;
/// The threshold looks back this many frames: 10 s.
const HISTORY_FRAMES: usize = 200;
/// The pause a cut needs: 0.8 s, or 0.3 s once the window is 12 s long.
const PAUSE: usize = 12_800;
const LATE_PAUSE: usize = 4_800;
const LATE_AFTER: usize = 12 * RATE;
/// No speech for 5 s ends a window anyway.
const SILENCE: usize = 5 * RATE;
/// A forced cut looks for the quietest frame in the last 8 s before the limit.
const LIMIT_SEARCH: usize = 8 * RATE;
/// A word ends this long after its start when the recognizer gives no duration.
const DEFAULT_TOKEN_SECONDS: f64 = 0.2;
const MIN_TOKEN_SECONDS: f64 = 0.02;
/// A pause this long inside a window starts a new passage.
pub(crate) const PASSAGE_PAUSE_SECONDS: f64 = 0.9;
/// A speaker cut needs more than this much of the window before it: 0.15 s.
const CUT_AFTER: usize = 2_400;
/// And this much audio after it, so overlap and jitter can't move it: 0.4 s.
const CUT_FOLLOWED_BY: usize = 6_400;

/// Why a window ends where it does. Stored with each window in `transcript.db`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// A pause in the speech.
    Pause,
    /// 5 s without speech.
    Silence,
    /// The window reached 27 s; it ends at the quietest moment of its last 8 s.
    Limit,
    /// The recording ended.
    Tail,
    /// One voice on the call handed over to another.
    Speaker,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Pause => "pause",
            Reason::Silence => "silence",
            Reason::Limit => "limit",
            Reason::Tail => "tail",
            Reason::Speaker => "speaker",
        }
    }
}

/// The end of the next window, relative to its start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Boundary {
    pub end: usize,
    pub reason: Reason,
}

/// Where the window that starts at `samples[0]` ends, or `None` when that needs more audio.
///
/// Waits for 800 ms of low energy and cuts inside it; after 12 s 300 ms do; it never owns more
/// than 27 s, cutting at the quietest frame of the last 8 s; 5 s without speech moves on. A
/// speaker cut (positions in `samples`, from `turn_cuts`) counts when it lies more than 0.15 s
/// into the window, within 27 s, with 0.4 s of audio after it; the earliest wins over a later
/// pause, as in Ownkey's `next_boundary`. `last` says that `samples` runs to the end of the
/// recording, so the rest becomes a window even without a pause; otherwise a cut also needs
/// [`RIGHT_CONTEXT`] after it.
pub fn next_boundary_with(samples: &[i16], last: bool, speaker_cuts: &[usize]) -> Option<Boundary> {
    let total = samples.len();
    if total == 0 {
        return None;
    }
    let energy = frame_energy(samples);
    let mut run = 0;
    let mut scratch = Vec::with_capacity(HISTORY_FRAMES);
    let mut heard = false;
    let mut boundary = None;
    for i in 0..energy.len().min(CORE_LIMIT / FRAME) {
        let quiet = quiet_frame(&energy, i, &mut scratch);
        heard |= !quiet;
        run = if quiet { run + 1 } else { 0 };
        let elapsed = (i + 1) * FRAME;
        let needed = if elapsed >= LATE_AFTER { LATE_PAUSE } else { PAUSE };
        if heard && run * FRAME >= needed {
            // Cut in the middle of the pause.
            boundary = Some(Boundary { end: elapsed - run * FRAME / 2, reason: Reason::Pause });
            break;
        }
        if !heard && elapsed >= SILENCE {
            boundary = Some(Boundary { end: elapsed, reason: Reason::Silence });
            break;
        }
    }
    let cut =
        speaker_cuts.iter().copied().filter(|&c| CUT_AFTER < c && c <= CORE_LIMIT && c + CUT_FOLLOWED_BY <= total);
    if let Some(cut) = cut.min() {
        if boundary.is_none_or(|b| cut < b.end) {
            boundary = Some(Boundary { end: cut, reason: Reason::Speaker });
        }
    }
    if boundary.is_none() && total >= CORE_LIMIT + RIGHT_CONTEXT {
        let (lo, hi) = ((CORE_LIMIT - LIMIT_SEARCH) / FRAME, CORE_LIMIT / FRAME);
        let quietest = energy[lo..hi]
            .iter()
            .enumerate()
            .fold((0, f64::INFINITY), |best, (i, &e)| if e < best.1 { (i, e) } else { best })
            .0;
        boundary = Some(Boundary { end: (lo + quietest) * FRAME + FRAME / 2, reason: Reason::Limit });
    }
    if boundary.is_none() && last {
        boundary = Some(Boundary { end: total.min(CORE_LIMIT), reason: Reason::Tail });
    }
    match boundary {
        Some(b) if !last && b.end + RIGHT_CONTEXT > total => None,
        b => b,
    }
}

/// The mean absolute sample of every whole frame.
pub(crate) fn frame_energy(samples: &[i16]) -> Vec<f64> {
    samples
        .chunks_exact(FRAME)
        .map(|frame| frame.iter().map(|&s| f64::from(s).abs()).sum::<f64>() / FRAME as f64)
        .collect()
}

/// Whether frame `i` of `energy` ([`frame_energy`]) holds no speech: it is below Ownkey's
/// threshold of the 10 s up to it, 8 % of the 90th percentile of the frames that aren't digital
/// silence, but at least 60.
pub(crate) fn quiet_frame(energy: &[f64], i: usize, heard: &mut Vec<f64>) -> bool {
    heard.clear();
    heard.extend(energy[i.saturating_sub(HISTORY_FRAMES - 1)..=i].iter().copied().filter(|&e| e > 0.0));
    if heard.is_empty() {
        return energy[i] < 60.0;
    }
    heard.sort_unstable_by(f64::total_cmp);
    // numpy's default percentile: linear between the two nearest ranks.
    let rank = 0.9 * (heard.len() - 1) as f64;
    let (lo, hi) = (rank.floor() as usize, rank.ceil() as usize);
    let percentile = heard[lo] + (heard[hi] - heard[lo]) * (rank - lo as f64);
    energy[i] < (0.08 * percentile).max(60.0)
}

/// Whether a window is worth a recognition call: at least 0.08 s, and louder than -55 dBFS.
pub fn worth_recognizing(core: &[i16]) -> bool {
    core.len() >= MIN_DECODE && rms_db(core) > SILENT_DB
}

/// The level in dBFS; -120 for nothing.
pub fn rms_db(samples: &[i16]) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let power = samples.iter().map(|&s| f64::from(s) / 32_768.0).map(|x| x * x).sum::<f64>() / samples.len() as f64;
    20.0 * power.sqrt().max(1e-6).log10()
}

/// A recognized word piece, with its start and end in seconds of meeting time.
#[derive(Clone, Debug, PartialEq)]
pub struct Token {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

/// The tokens of the words that belong to the window `[start, end)`: the window that holds a
/// word's midpoint, so a word two overlapping windows both heard is kept once, and a word said
/// twice stays twice. `timestamps` and `durations` count from `offset`, the meeting time of the
/// recognized audio's first sample.
pub fn owned_tokens(
    tokens: &[String],
    timestamps: &[f64],
    durations: &[f64],
    offset: f64,
    start: f64,
    end: f64,
) -> Vec<Token> {
    let timed: Vec<Token> = tokens
        .iter()
        .enumerate()
        .map(|(i, piece)| {
            let at = offset + timestamps.get(i).copied().unwrap_or(0.0);
            let length = durations.get(i).copied().unwrap_or(DEFAULT_TOKEN_SECONDS).max(MIN_TOKEN_SECONDS);
            Token { text: piece.clone(), start: at, end: at + length }
        })
        .collect();
    words(&timed)
        .into_iter()
        .filter(|word| {
            let midpoint = (word[0].start + word[word.len() - 1].end) / 2.0;
            start <= midpoint && midpoint < end
        })
        .flatten()
        .cloned()
        .collect()
}

/// Tokens grouped into words: a piece that starts with whitespace starts a word.
pub(crate) fn words(owned: &[Token]) -> Vec<&[Token]> {
    let mut words: Vec<&[Token]> = Vec::new();
    let mut from = 0;
    for i in 1..=owned.len() {
        if i == owned.len() || owned[i].text.chars().next().is_some_and(char::is_whitespace) {
            words.push(&owned[from..i]);
            from = i;
        }
    }
    words
}

/// A passage before it gets its id: meeting times in milliseconds, the tokens it was built from
/// if the recognizer timed them, and its speaker when speaker labels decided it.
#[derive(Clone, Debug, PartialEq)]
pub struct Draft {
    pub start: u64,
    pub end: u64,
    pub text: String,
    pub tokens: Vec<Token>,
    /// Set only by speaker labels; `None` leaves the track's own speaker (none on a labelled call).
    pub speaker: Option<String>,
}

/// Groups a window's owned tokens into passages: a pause of 0.9 s or more starts a new one.
pub fn timed_passages(owned: &[Token]) -> Vec<Draft> {
    let mut passages: Vec<(f64, f64, Vec<Token>)> = Vec::new();
    for word in words(owned) {
        let (at, until) = (word[0].start, word[word.len() - 1].end);
        match passages.last_mut() {
            Some(last) if at - last.1 < PASSAGE_PAUSE_SECONDS => {
                last.1 = last.1.max(until);
                last.2.extend_from_slice(word);
            }
            _ => passages.push((at.max(0.0), until, word.to_vec())),
        }
    }
    passages
        .into_iter()
        .filter_map(|(start, end, tokens)| {
            let text: String = tokens.iter().map(|t| t.text.as_str()).collect();
            draft(seconds_to_ms(start), seconds_to_ms(end), &text, tokens)
        })
        .collect()
}

/// Keeps a window's passages inside the window, `[start, end]` in ms: Orukeet's duration of the
/// last word before a pause runs into the pause, and clamped, neighbouring windows never overlap.
pub fn within(drafts: &mut [Draft], start: u64, end: u64) {
    for draft in drafts {
        draft.start = draft.start.clamp(start, end);
        draft.end = draft.end.clamp(draft.start, end);
    }
}

/// A passage of `text` with its whitespace collapsed; `None` without text.
pub(crate) fn draft(start: u64, end: u64, text: &str, tokens: Vec<Token>) -> Option<Draft> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then(|| Draft { start, end: end.max(start), text, tokens, speaker: None })
}

pub(crate) fn seconds_to_ms(seconds: f64) -> u64 {
    (seconds.max(0.0) * 1000.0).round() as u64
}
