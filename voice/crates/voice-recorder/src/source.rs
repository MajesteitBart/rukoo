//! Audio sources: real devices through cpal (Windows and macOS), and synthetic and file sources
//! for tests. Every source delivers interleaved `f32` blocks and failures through the same
//! [`Sink`], so a test source's simulated device loss takes exactly the path a real one does.

use std::fmt;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::record::Event;

/// What a track records. The default devices follow the default when it changes; `Input` and
/// `Output` name a device by the id `devices` prints, and an output records through loopback. The
/// rest are for tests: `Idle` is a healthy loopback endpoint with nothing playing, which delivers
/// no packets. `Tap` is a macOS process tap that, like a real one on a Mac mini's speakers,
/// delivers nothing while nothing plays, so it is padded; `sound` plays a tone between two times in
/// ms since the recorder started, `zeros` delivers exact zeros instead of nothing and `playing`
/// says another app plays sound the whole time. `File` plays a WAV in real time, then silence, or
/// looped.
#[derive(Debug, Clone, PartialEq)]
pub enum SourceSpec {
    DefaultInput,
    DefaultOutput,
    Input(String),
    Output(String),
    Tone { hz: f32, faults: Faults },
    Idle { faults: Faults },
    Tap { faults: Faults, sound: Option<(u64, Option<u64>)>, zeros: bool, playing: bool },
    File { path: PathBuf, looped: bool },
}

/// What happens to a synthetic device, in ms since the recorder started: it disappears at
/// `fail_at` and comes back at `back_at`, and at `switch_at` another device becomes the default.
/// Opening it takes `open_ms`. From `skip_at` it delivers nothing for `skip_ms` and then goes on
/// in time, the audio of that stretch lost, as a device that glitches does.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Faults {
    pub fail_at: Option<u64>,
    pub back_at: Option<u64>,
    pub switch_at: Option<u64>,
    pub open_ms: Option<u64>,
    pub skip_at: Option<u64>,
    pub skip_ms: Option<u64>,
}

impl Faults {
    pub fn unavailable(&self, elapsed_ms: u64) -> bool {
        self.fail_at.is_some_and(|f| elapsed_ms >= f) && self.back_at.is_none_or(|b| elapsed_ms < b)
    }

    /// 1 for the first default device, 2 once the default switched.
    fn device_number(&self, elapsed_ms: u64) -> u32 {
        if self.switch_at.is_some_and(|s| elapsed_ms >= s) {
            2
        } else {
            1
        }
    }
}

impl SourceSpec {
    /// Loopback endpoints deliver nothing while nothing plays, so their track is padded.
    pub fn is_loopback(&self) -> bool {
        matches!(self, Self::DefaultOutput | Self::Output(_) | Self::Idle { .. } | Self::Tap { .. })
    }

    /// Sources that move to the new default device; a synthetic one with `switch-at` plays a
    /// default device that changes.
    pub fn follows_default(&self) -> bool {
        match self {
            Self::DefaultInput | Self::DefaultOutput => true,
            Self::Tone { faults, .. } | Self::Idle { faults } | Self::Tap { faults, .. } => faults.switch_at.is_some(),
            _ => false,
        }
    }
}

impl FromStr for SourceSpec {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, String> {
        let mac = cfg!(target_os = "macos");
        match s {
            "default-input" => return Ok(SourceSpec::DefaultInput),
            "default-output" => return Ok(SourceSpec::DefaultOutput),
            _ => {}
        }
        if let Some(id) = s.strip_prefix("input:").filter(|id| !id.is_empty()) {
            return Ok(SourceSpec::Input(id.to_string()));
        }
        if let Some(id) = s.strip_prefix("output:").filter(|id| !id.is_empty()) {
            return Ok(SourceSpec::Output(id.to_string()));
        }
        if let Some(rest) = s.strip_prefix("file:") {
            let (path, looped) = rest.strip_suffix(",loop").map_or((rest, false), |path| (path, true));
            if path.is_empty() {
                return Err(format!("source {s:?} names no file"));
            }
            return Ok(SourceSpec::File { path: PathBuf::from(path), looped });
        }
        if let Some(rest) = s.strip_prefix("synthetic:") {
            let mut parts = rest.split(',');
            let kind = parts.next().unwrap_or_default();
            // The skip faults and the synthetic tap are macOS test sources.
            let tap = mac && kind == "tap";
            let mut faults = Faults::default();
            let (mut sound_at, mut sound_until, mut playing, mut zeros) = (None, None, false, false);
            for option in parts {
                match option {
                    "playing" if tap => playing = true,
                    "zeros" if tap => zeros = true,
                    _ => {
                        let (key, value) = option
                            .split_once('=')
                            .ok_or_else(|| format!("source {s:?}: expected key=value, got {option:?}"))?;
                        let ms: u64 = value.parse().map_err(|_| format!("source {s:?}: {key} needs milliseconds"))?;
                        let slot = match key {
                            "fail-at" => &mut faults.fail_at,
                            "back-at" => &mut faults.back_at,
                            "switch-at" => &mut faults.switch_at,
                            "open-ms" => &mut faults.open_ms,
                            "skip-at" if mac => &mut faults.skip_at,
                            "skip-ms" if mac => &mut faults.skip_ms,
                            "sound-at" if tap => &mut sound_at,
                            "sound-until" if tap => &mut sound_until,
                            _ => return Err(format!("source {s:?}: unknown option {key:?}")),
                        };
                        *slot = Some(ms);
                    }
                }
            }
            if let Some(hz) = kind.strip_prefix("tone:") {
                let hz: f32 = hz
                    .parse()
                    .ok()
                    .filter(|hz: &f32| hz.is_finite() && *hz > 0.0 && *hz < 24_000.0)
                    .ok_or_else(|| format!("source {s:?}: tone needs a frequency in Hz"))?;
                return Ok(SourceSpec::Tone { hz, faults });
            }
            if kind == "idle" {
                return Ok(SourceSpec::Idle { faults });
            }
            if tap {
                if sound_until.is_some() && sound_at.is_none() {
                    return Err(format!("source {s:?}: sound-until needs sound-at"));
                }
                return Ok(SourceSpec::Tap { faults, sound: sound_at.map(|at| (at, sound_until)), zeros, playing });
            }
        }
        let synthetic = if mac { "synthetic:idle, synthetic:tap" } else { "synthetic:idle" };
        Err(format!(
            "unknown source {s:?}; use default-input, default-output, input:<id>, output:<id>, \
             synthetic:tone:<hz>, {synthetic} or file:<path>"
        ))
    }
}

impl fmt::Display for SourceSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (kind, faults, sound) = match self {
            Self::DefaultInput => return f.write_str("default-input"),
            Self::DefaultOutput => return f.write_str("default-output"),
            Self::Input(id) => return write!(f, "input:{id}"),
            Self::Output(id) => return write!(f, "output:{id}"),
            Self::File { path, looped } => {
                return write!(f, "file:{}{}", path.display(), if *looped { ",loop" } else { "" })
            }
            Self::Tone { hz, faults } => (format!("tone:{hz}"), faults, None),
            Self::Idle { faults } => ("idle".into(), faults, None),
            Self::Tap { faults, sound, .. } => ("tap".into(), faults, *sound),
        };
        write!(f, "synthetic:{kind}")?;
        let options = [
            ("fail-at", faults.fail_at),
            ("back-at", faults.back_at),
            ("switch-at", faults.switch_at),
            ("open-ms", faults.open_ms),
            ("skip-at", faults.skip_at),
            ("skip-ms", faults.skip_ms),
            ("sound-at", sound.map(|(at, _)| at)),
            ("sound-until", sound.and_then(|(_, until)| until)),
        ];
        for (key, ms) in options.into_iter().filter_map(|(key, ms)| Some((key, ms?))) {
            write!(f, ",{key}={ms}")?;
        }
        if let Self::Tap { zeros, playing, .. } = self {
            f.write_str(if *zeros { ",zeros" } else { "" })?;
            f.write_str(if *playing { ",playing" } else { "" })?;
        }
        Ok(())
    }
}

/// The device a track opened.
#[derive(Debug, Clone, PartialEq)]
pub struct DeviceInfo {
    pub name: String,
    pub id: String,
}

/// Why a running stream stopped delivering.
#[derive(Debug, Clone, PartialEq)]
pub enum Failure {
    /// The device is gone; retry until it, or a new default, is available.
    Lost(String),
    /// The stream must be rebuilt, usually because the default device changed.
    Rebuild(String),
}

/// State one open stream shares with the recorder thread.
#[derive(Default)]
pub struct StreamFlags {
    /// Set when a block was dropped because the recorder fell behind.
    pub overrun: AtomicBool,
    /// The first failure the stream reported, and when it reported it.
    pub failure: Mutex<Option<(Failure, Instant)>>,
}

impl StreamFlags {
    pub fn take_failure(&self) -> Option<(Failure, Instant)> {
        self.failure.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take()
    }
}

/// Where a stream's callbacks send their audio and failures. Nothing here blocks a callback,
/// so the recorder can always drop a stream, whose callback thread it may have to wait for.
#[derive(Clone)]
pub struct Sink {
    tx: SyncSender<Event>,
    track: usize,
    generation: u64,
    flags: Arc<StreamFlags>,
}

impl Sink {
    pub(crate) fn new(tx: SyncSender<Event>, track: usize, generation: u64, flags: Arc<StreamFlags>) -> Self {
        Self { tx, track, generation, flags }
    }

    /// When the recorder has fallen this far behind, the block is dropped and the track starts a
    /// new segment, so the loss can't hide inside one.
    pub fn audio(&self, data: Vec<f32>) {
        let event = Event::Audio { track: self.track, generation: self.generation, at: Instant::now(), data };
        if let Err(TrySendError::Full(_)) = self.tx.try_send(event) {
            self.flags.overrun.store(true, Ordering::Relaxed);
        }
    }

    /// Records the failure for the recorder's next tick and wakes it. The moment of the report is
    /// when the track lost its device, however late the recorder gets to it.
    pub fn failed(&self, failure: Failure) {
        let at = Instant::now();
        self.flags.failure.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get_or_insert((failure, at));
        let _ = self.tx.try_send(Event::Failed { track: self.track, generation: self.generation });
    }
}

/// A running stream; dropping it stops the capture. Streams open on a thread of their own and
/// move to the recorder thread, so they are `Send`.
pub trait Capture: Send {}

pub struct Opened {
    pub capture: Box<dyn Capture>,
    pub device: DeviceInfo,
    pub rate: u32,
    pub channels: u16,
    /// The source records exact zeros, without an error, when the system doesn't let Voice record
    /// it: a macOS process tap without the System Audio Recording grant (`silence.rs`).
    pub silent_when_denied: bool,
}

/// Opens sources. Synthetic faults count from `started`, when the backend was ready.
///
/// Opening a device can block for long: macOS holds the first open of a process tap until the
/// user answers the System Audio Recording prompt, and a Bluetooth headset can take seconds to
/// switch profile. The recorder therefore opens on a thread of its own and shares the backend.
pub struct Backend {
    started: Instant,
    #[cfg(any(windows, target_os = "macos"))]
    host: cpal::Host,
}

impl Backend {
    pub fn prepare() -> Self {
        #[cfg(any(windows, target_os = "macos"))]
        let host = {
            use cpal::traits::{DeviceTrait, HostTrait};
            let host = cpal::default_host();
            // The first device query sets up COM and the device enumerator on Windows and Core
            // Audio's device list on macOS: do it before the meeting clock starts. A Mac without a
            // microphone has nothing to ask.
            if !no_microphone() {
                if let Some(device) = host.default_input_device() {
                    let _ = device.default_input_config();
                }
            }
            host
        };
        Self {
            started: Instant::now(),
            #[cfg(any(windows, target_os = "macos"))]
            host,
        }
    }

    fn elapsed_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    pub fn open(&self, spec: &SourceSpec, sink: Sink) -> Result<Opened, String> {
        let (signal, faults) = match spec {
            SourceSpec::Tone { hz, faults } => (Signal::Tone(*hz), *faults),
            SourceSpec::Idle { faults } => (Signal::Idle, *faults),
            SourceSpec::Tap { faults, sound, zeros, .. } => (Signal::Tap(*sound, *zeros), *faults),
            SourceSpec::File { path, looped } => {
                let wav = voice_audio::read_wav(path).map_err(|e| format!("can't read {}: {e}", path.display()))?;
                let samples = wav.samples.iter().map(|&s| voice_audio::i16_to_f32(s)).collect();
                let signal = Signal::File { channels: wav.channels, samples, looped: *looped };
                let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let device = DeviceInfo { name: format!("File {name}"), id: format!("file:{}", path.display()) };
                return Ok(self.synthetic(signal, wav.rate, wav.channels, Faults::default(), device, sink));
            }
            #[cfg(any(windows, target_os = "macos"))]
            _ => return cpal_capture::open(&self.host, spec, sink),
            #[cfg(not(any(windows, target_os = "macos")))]
            _ => return Err(UNSUPPORTED.into()),
        };
        if let Some(ms) = faults.open_ms {
            std::thread::sleep(Duration::from_millis(ms));
        }
        let elapsed = self.elapsed_ms();
        if faults.unavailable(elapsed) {
            return Err("The synthetic device is unplugged.".into());
        }
        let number = faults.device_number(elapsed);
        let mut name = match &signal {
            Signal::Tone(hz) => format!("Synthetic {hz} Hz tone"),
            Signal::Tap(..) => "Synthetic process tap".into(),
            _ => "Synthetic idle output".into(),
        };
        if number > 1 {
            name.push_str(&format!(" {number}"));
        }
        let device = DeviceInfo { name, id: synthetic_id(spec, number) };
        let mut opened = self.synthetic(signal, SYNTHETIC_RATE, SYNTHETIC_CHANNELS, faults, device, sink);
        opened.silent_when_denied = matches!(spec, SourceSpec::Tap { .. });
        Ok(opened)
    }

    /// A test source: a thread that delivers real-time paced blocks from the wall clock.
    fn synthetic(
        &self,
        signal: Signal,
        rate: u32,
        channels: u16,
        faults: Faults,
        device: DeviceInfo,
        sink: Sink,
    ) -> Opened {
        let stop = Arc::new(AtomicBool::new(false));
        let (flag, started) = (stop.clone(), self.started);
        let thread = std::thread::Builder::new()
            .name("synthetic-source".into())
            .spawn(move || run_synthetic(signal, rate, channels, faults, started, &flag, sink))
            .ok();
        Opened { capture: Box::new(Synthetic { stop, thread }), device, rate, channels, silent_when_denied: false }
    }

    /// The id of the current default device, for following it.
    pub fn default_device_id(&self, spec: &SourceSpec) -> Option<String> {
        match spec {
            SourceSpec::Tone { faults, .. } | SourceSpec::Idle { faults } | SourceSpec::Tap { faults, .. } => {
                faults.switch_at.map(|_| synthetic_id(spec, faults.device_number(self.elapsed_ms())))
            }
            #[cfg(any(windows, target_os = "macos"))]
            _ => cpal_capture::default_id(&self.host, spec),
            #[cfg(not(any(windows, target_os = "macos")))]
            _ => None,
        }
    }
}

/// Whether another app plays sound now, for a track whose source records silence when it isn't
/// allowed to record (`Opened::silent_when_denied`). `None` when nobody can tell.
pub fn others_playing(spec: &SourceSpec) -> Option<bool> {
    match spec {
        SourceSpec::Tap { playing: true, .. } => Some(true),
        SourceSpec::Tap { .. } => None,
        #[cfg(target_os = "macos")]
        SourceSpec::DefaultOutput | SourceSpec::Output(_) => crate::coreaudio::others_playing(),
        _ => None,
    }
}

/// The message for a computer without a microphone. Dictation says the same
/// (`voice-engine/src/dictation/capture.rs`).
pub const NO_MICROPHONE: &str = "No microphone is available.";

/// Whether this computer has no microphone at all. On a Mac, cpal 0.18.2 hands out a device for
/// Core Audio's `kAudioObjectUnknown` then, and every call on it fails.
#[cfg(target_os = "macos")]
pub use crate::coreaudio::no_microphone;

#[cfg(not(target_os = "macos"))]
pub fn no_microphone() -> bool {
    false
}

fn synthetic_id(spec: &SourceSpec, number: u32) -> String {
    if number > 1 {
        format!("{spec}#{number}")
    } else {
        spec.to_string()
    }
}

pub const UNSUPPORTED: &str = "Recording from audio devices is only supported on Windows and macOS in this version.";

/// Whether this build can open the source at all. Platform limits are refused at start, not
/// retried every second.
pub fn supported(spec: &SourceSpec) -> bool {
    cfg!(any(windows, target_os = "macos"))
        || matches!(
            spec,
            SourceSpec::Tone { .. } | SourceSpec::Idle { .. } | SourceSpec::Tap { .. } | SourceSpec::File { .. }
        )
}

/// Synthetic devices run at a typical shared-mode format, so tests go through the resampler.
const SYNTHETIC_RATE: u32 = 48_000;
const SYNTHETIC_CHANNELS: u16 = 2;
/// Test sources deliver 10 ms blocks, like WASAPI's device period.
const BLOCK: Duration = Duration::from_millis(10);
const TONE_LEVEL: f32 = 0.5;
/// The tone a synthetic tap plays while it has sound.
const TAP_TONE_HZ: f32 = 600.0;

enum Signal {
    Tone(f32),
    Idle,
    // Nothing, or exact zeros with `true`, with a tone between the two times.
    Tap(Option<(u64, Option<u64>)>, bool),
    File { channels: u16, samples: Vec<f32>, looped: bool },
}

struct Synthetic {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Capture for Synthetic {}

impl Drop for Synthetic {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn tone_block(hz: f32, produced: u64, frames: usize, rate: u32, channels: usize) -> Vec<f32> {
    let mut block = Vec::with_capacity(frames * channels);
    for n in produced..produced + frames as u64 {
        // The phase from an exact integer position, so long runs don't drift.
        let cycles = (n as f64 * hz as f64 / rate as f64).fract();
        block.extend(std::iter::repeat_n(TONE_LEVEL * (std::f64::consts::TAU * cycles).sin() as f32, channels));
    }
    block
}

fn run_synthetic(
    signal: Signal,
    rate: u32,
    channels: u16,
    faults: Faults,
    started: Instant,
    stop: &AtomicBool,
    sink: Sink,
) {
    let opened = Instant::now();
    let block_frames = (rate as u64 * BLOCK.as_millis() as u64 / 1000) as usize;
    let channels = channels as usize;
    let (mut produced, mut position) = (0u64, 0usize);
    while !stop.load(Ordering::Relaxed) {
        if faults.unavailable(started.elapsed().as_millis() as u64) {
            sink.failed(Failure::Lost("The synthetic device was unplugged.".into()));
            return;
        }
        let due = opened.elapsed().as_micros() as u64 * rate as u64 / 1_000_000;
        while produced + block_frames as u64 <= due {
            let block = match &signal {
                Signal::Idle => None,
                Signal::Tap(sound, zeros) => {
                    let now = started.elapsed().as_millis() as u64;
                    if sound.is_some_and(|(at, until)| now >= at && until.is_none_or(|until| now < until)) {
                        Some(tone_block(TAP_TONE_HZ, produced, block_frames, rate, channels))
                    } else {
                        zeros.then(|| vec![0.0; block_frames * channels])
                    }
                }
                Signal::Tone(hz) => Some(tone_block(*hz, produced, block_frames, rate, channels)),
                Signal::File { channels: file_channels, samples, looped } => {
                    let width = *file_channels as usize;
                    let mut block = vec![0.0f32; block_frames * width];
                    for frame in block.chunks_exact_mut(width) {
                        if position + width > samples.len() && *looped && !samples.is_empty() {
                            position = 0;
                        }
                        if position + width <= samples.len() {
                            frame.copy_from_slice(&samples[position..position + width]);
                            position += width;
                        }
                    }
                    Some(block)
                }
            };
            // A skipping device delivers nothing, without failing.
            let elapsed = started.elapsed().as_millis() as u64;
            let skipping =
                matches!((faults.skip_at, faults.skip_ms), (Some(at), Some(ms)) if elapsed >= at && elapsed < at + ms);
            if let Some(block) = block.filter(|_| !skipping) {
                sink.audio(block);
            }
            produced += block_frames as u64;
        }
        std::thread::sleep(BLOCK / 2);
    }
}

#[cfg(any(windows, target_os = "macos"))]
mod cpal_capture {
    use super::{Capture, DeviceInfo, Failure, Opened, Sink, SourceSpec, NO_MICROPHONE};
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::SampleFormat::{F32, F64, I16, I32, I8, U16, U8};
    use cpal::{Data, ErrorKind};

    /// The stream, then on macOS the tap it reads, if the recorder made one: fields drop in
    /// order, so the stream stops before its device goes.
    struct CpalStream {
        _stream: cpal::Stream,
        #[cfg(target_os = "macos")]
        _tap: Option<crate::coreaudio::Tap>,
    }

    impl Capture for CpalStream {}

    pub fn default_id(host: &cpal::Host, spec: &SourceSpec) -> Option<String> {
        let device = match spec {
            SourceSpec::DefaultInput if super::no_microphone() => None,
            SourceSpec::DefaultInput => host.default_input_device(),
            SourceSpec::DefaultOutput => host.default_output_device(),
            _ => None,
        }?;
        device.id().ok().map(|id| id.to_string())
    }

    pub fn open(host: &cpal::Host, spec: &SourceSpec, sink: Sink) -> Result<Opened, String> {
        let loopback = spec.is_loopback();
        let device = match spec {
            SourceSpec::DefaultInput if super::no_microphone() => return Err(NO_MICROPHONE.into()),
            SourceSpec::DefaultInput => host.default_input_device().ok_or(NO_MICROPHONE)?,
            SourceSpec::DefaultOutput => host.default_output_device().ok_or("No audio output device is available.")?,
            SourceSpec::Input(id) | SourceSpec::Output(id) => {
                let id: cpal::DeviceId = id.parse().map_err(|e| format!("bad device id: {e}"))?;
                host.device_by_id(&id).ok_or("The audio device is not connected.")?
            }
            _ => return Err("not a device source".into()),
        };
        #[cfg(windows)]
        let name = device.description().map(|d| d.name().to_string()).unwrap_or_else(|_| device.to_string());
        let id = device.id().map(|id| id.to_string()).unwrap_or_default();
        // `to_string` on a device whose name can't be read panics in cpal 0.18.2 on macOS; the
        // id, then a plain word, stand in.
        #[cfg(target_os = "macos")]
        let name = device
            .description()
            .map(|d| d.name().to_string())
            .ok()
            .or_else(|| (!id.is_empty()).then(|| id.clone()))
            .unwrap_or_else(|| "unnamed device".into());
        // An input stream on an output device is WASAPI loopback on Windows and a Core Audio
        // process tap on macOS. Capture in the device's own format: cpal doesn't ask the system
        // to convert capture streams, so only native formats are reliable.
        let config = if loopback { device.default_output_config() } else { device.default_input_config() }
            .map_err(|e| e.to_string())?;
        // cpal taps an output device only when it has no inputs; on one that has inputs, such as a
        // USB headset, it would open those, putting the user's microphone on the call track, so
        // the recorder makes the tap itself.
        #[cfg(target_os = "macos")]
        let (device, config, tap) =
            if loopback && device.supported_input_configs().is_ok_and(|mut configs| configs.next().is_some()) {
                own_tap(host, &id)?
            } else {
                (device, config, None)
            };
        let format = config.sample_format();
        if !matches!(format, F32 | F64 | I16 | I32 | I8 | U16 | U8) {
            return Err(format!("unsupported sample format {format:?}"));
        }
        let data_sink = sink.clone();
        let on_data = move |data: &Data, _: &cpal::InputCallbackInfo| {
            if let Some(samples) = to_f32(data) {
                data_sink.audio(samples);
            }
        };
        let on_error = move |e: cpal::Error| match e.kind() {
            // Glitches and refused real-time priority don't stop the stream.
            ErrorKind::Xrun | ErrorKind::RealtimeDenied => {}
            // The default device changed, or on macOS its sample rate did; cpal doesn't reroute
            // capture streams, so rebuild.
            ErrorKind::StreamInvalidated | ErrorKind::DeviceChanged => sink.failed(Failure::Rebuild(e.to_string())),
            _ => sink.failed(Failure::Lost(e.to_string())),
        };
        let stream = device
            .build_input_stream_raw(config.config(), format, on_data, on_error, None)
            .map_err(|e| e.to_string())?;
        stream.play().map_err(|e| e.to_string())?;
        Ok(Opened {
            capture: Box::new(CpalStream {
                _stream: stream,
                #[cfg(target_os = "macos")]
                _tap: tap,
            }),
            device: DeviceInfo { name, id },
            rate: config.sample_rate(),
            channels: config.channels(),
            // A tap without the System Audio Recording grant records exact zeros.
            silent_when_denied: cfg!(target_os = "macos") && loopback,
        })
    }

    /// Taps an output device that has inputs of its own, and finds the tap's private aggregate
    /// among this process's devices to open it as an input. The track keeps the output device's
    /// name and id, so following the default and the timeline see the device the user chose.
    #[cfg(target_os = "macos")]
    fn own_tap(
        host: &cpal::Host,
        output_id: &str,
    ) -> Result<(cpal::Device, cpal::SupportedStreamConfig, Option<crate::coreaudio::Tap>), String> {
        let uid = output_id.strip_prefix("coreaudio:").ok_or("The output device has no Core Audio id.")?;
        let tap = crate::coreaudio::Tap::of_output(uid)?;
        let aggregate_id = format!("coreaudio:{}", tap.uid);
        let aggregate = host
            .devices()
            .map_err(|e| e.to_string())?
            .find(|d| d.id().is_ok_and(|id| id.to_string() == aggregate_id))
            .ok_or("macOS made the device for the process tap, but it isn't in the device list.")?;
        let config = aggregate.default_input_config().map_err(|e| e.to_string())?;
        Ok((aggregate, config, Some(tap)))
    }

    fn to_f32(data: &Data) -> Option<Vec<f32>> {
        Some(match data.sample_format() {
            F32 => data.as_slice::<f32>()?.to_vec(),
            F64 => data.as_slice::<f64>()?.iter().map(|&s| s as f32).collect(),
            I16 => data.as_slice::<i16>()?.iter().map(|&s| s as f32 / 32_768.0).collect(),
            I32 => data.as_slice::<i32>()?.iter().map(|&s| s as f32 / 2_147_483_648.0).collect(),
            I8 => data.as_slice::<i8>()?.iter().map(|&s| s as f32 / 128.0).collect(),
            U16 => data.as_slice::<u16>()?.iter().map(|&s| (s as f32 - 32_768.0) / 32_768.0).collect(),
            U8 => data.as_slice::<u8>()?.iter().map(|&s| (s as f32 - 128.0) / 128.0).collect(),
            _ => return None,
        })
    }
}
