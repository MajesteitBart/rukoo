//! Dictation's own microphone: the default input via cpal at 16 kHz mono, opened per press (ownkey-dictation.md 4.3).

use crate::services::{AudioSink, MicLost, MicOpen, MicStream, Microphone};

/// What the user sees without a microphone; a Mac, a PC and a meeting's microphone track say it the same way.
#[cfg(any(windows, target_os = "macos"))]
pub(crate) const NO_MICROPHONE: &str = voice_recorder::source::NO_MICROPHONE;

pub struct DefaultMicrophone;

type Opened = Result<Box<dyn MicStream>, String>;

impl Microphone for DefaultMicrophone {
    fn open(&self, on_audio: AudioSink) -> Opened {
        open_capture(on_audio, Box::new(|| {}), None)
    }

    /// On macOS a dictation hears when its microphone stops, to open it again, and logs what it opened.
    #[cfg(target_os = "macos")]
    fn open_watched(&self, on_audio: AudioSink, on_lost: MicLost, about: MicOpen) -> Opened {
        open_capture(on_audio, on_lost, Some(about))
    }
}

/// Opens the default microphone, logging what it opened only when a dictation asked for it.
fn open_capture(on_audio: AudioSink, on_lost: MicLost, about: Option<MicOpen>) -> Opened {
    #[cfg(any(windows, target_os = "macos"))]
    {
        cpal_mic::open(on_audio, on_lost, about).map(|mic| Box::new(mic) as Box<dyn MicStream>)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (on_audio, on_lost, about);
        Err("Dictation isn't supported on this platform yet.".into())
    }
}

/// cpal 0.18.2 pauses a Core Audio stream whose device went or changed; an overrun or a followed default passes.
#[cfg(target_os = "macos")]
pub(crate) fn ends_stream(kind: cpal::ErrorKind) -> bool {
    matches!(kind, cpal::ErrorKind::DeviceNotAvailable | cpal::ErrorKind::StreamInvalidated)
}

#[cfg(any(windows, target_os = "macos"))]
mod cpal_mic {
    use std::sync::mpsc;
    #[cfg(target_os = "macos")]
    use std::sync::{Arc, Mutex, PoisonError};
    use std::thread::{self, JoinHandle};

    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{Data, SampleFormat};
    use voice_audio::Resampler;

    use super::NO_MICROPHONE;
    use crate::services::{AudioSink, MicLost, MicOpen, MicStream};

    /// The stream lives on its own thread, which drops it when the microphone closes.
    pub struct CpalMic {
        stop: Option<mpsc::Sender<()>>,
        thread: Option<JoinHandle<()>>,
    }

    impl MicStream for CpalMic {}

    impl Drop for CpalMic {
        fn drop(&mut self) {
            drop(self.stop.take());
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    pub fn open(on_audio: AudioSink, on_lost: MicLost, about: Option<MicOpen>) -> Result<CpalMic, String> {
        let (opened_tx, opened_rx) = mpsc::channel::<Result<(), String>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let thread = thread::Builder::new()
            .name("dictation-mic".into())
            .spawn(move || match build(on_audio, on_lost, about) {
                Ok(stream) => {
                    let _ = opened_tx.send(Ok(()));
                    // Until the release drops the sender.
                    let _ = stop_rx.recv();
                    drop(stream);
                }
                Err(e) => {
                    let _ = opened_tx.send(Err(e));
                }
            })
            .map_err(|e| format!("Couldn't start the microphone: {e}"))?;
        let error = match opened_rx.recv() {
            Ok(Ok(())) => return Ok(CpalMic { stop: Some(stop_tx), thread: Some(thread) }),
            Ok(Err(e)) => e,
            Err(_) => "The microphone stopped while it opened.".into(),
        };
        let _ = thread.join();
        Err(error)
    }

    fn build(mut on_audio: AudioSink, on_lost: MicLost, about: Option<MicOpen>) -> Result<cpal::Stream, String> {
        // Without an input, cpal 0.18.2 still gives a Mac `kAudioObjectUnknown`; meetings use the recorder's check too.
        if voice_recorder::source::no_microphone() {
            return Err(NO_MICROPHONE.into());
        }
        let host = cpal::default_host();
        let device = host.default_input_device().ok_or(NO_MICROPHONE)?;
        // The device's own format: cpal doesn't ask Windows to convert capture streams.
        let config = device.default_input_config().map_err(|e| e.to_string())?;
        let format = config.sample_format();
        let mut resampler = Resampler::new(config.sample_rate(), config.channels())
            .ok_or_else(|| format!("The microphone's format ({} Hz) isn't supported.", config.sample_rate()))?;
        let on_data = move |data: &Data, _: &cpal::InputCallbackInfo| {
            if let Some(samples) = to_f32(data) {
                let pcm = resampler.process(&samples);
                if !pcm.is_empty() {
                    on_audio(&pcm);
                }
            }
        };
        // A lost device just stops delivering; the release ends the dictation as usual.
        #[cfg(not(target_os = "macos"))]
        let on_error = {
            let _ = on_lost;
            |_: cpal::Error| {}
        };
        // On macOS the dictation hears it once, on its own thread: replacing this stream joins the thread holding it.
        #[cfg(target_os = "macos")]
        let on_lost = Arc::new(Mutex::new(Some(on_lost)));
        #[cfg(target_os = "macos")]
        let on_error = move |error: cpal::Error| {
            if !super::ends_stream(error.kind()) {
                return;
            }
            let taken = on_lost.lock().unwrap_or_else(PoisonError::into_inner).take();
            if let Some(on_lost) = taken {
                let _ = thread::Builder::new().name("dictation-mic-lost".into()).spawn(on_lost);
            }
        };
        let stream = device
            .build_input_stream_raw(config.config(), format, on_data, on_error, None)
            .map_err(|e| e.to_string())?;
        stream.play().map_err(|e| e.to_string())?;
        // Only after the stream plays, so a failed open never reads as one that delivered nothing.
        if let Some(about) = about {
            let which = if about.reopen == 0 { "first".to_string() } else { format!("reopen {}", about.reopen) };
            let channels = config.channels();
            let channels = if channels == 1 { "1 channel".to_string() } else { format!("{channels} channels") };
            log::info!(
                "dictation {} capture open ({which}): {:?} at {} Hz, {channels}, {format}, resampled to {} Hz",
                about.dictation,
                device_name(&device),
                config.sample_rate(),
                voice_audio::SAMPLE_RATE
            );
        }
        Ok(stream)
    }

    /// cpal 0.18.2's `to_string` panics on a nameless macOS device; the id, then a plain word, stand in.
    fn device_name(device: &cpal::Device) -> String {
        let id = device.id().map(|id| id.to_string()).unwrap_or_default();
        match device.description() {
            Ok(description) => description.name().to_string(),
            Err(_) if !id.is_empty() => id,
            Err(_) => "unnamed device".into(),
        }
    }

    fn to_f32(data: &Data) -> Option<Vec<f32>> {
        Some(match data.sample_format() {
            SampleFormat::F32 => data.as_slice::<f32>()?.to_vec(),
            SampleFormat::F64 => data.as_slice::<f64>()?.iter().map(|&s| s as f32).collect(),
            SampleFormat::I16 => data.as_slice::<i16>()?.iter().map(|&s| f32::from(s) / 32_768.0).collect(),
            SampleFormat::I32 => data.as_slice::<i32>()?.iter().map(|&s| s as f32 / 2_147_483_648.0).collect(),
            SampleFormat::U16 => {
                data.as_slice::<u16>()?.iter().map(|&s| (f32::from(s) - 32_768.0) / 32_768.0).collect()
            }
            SampleFormat::U8 => data.as_slice::<u8>()?.iter().map(|&s| (f32::from(s) - 128.0) / 128.0).collect(),
            SampleFormat::I8 => data.as_slice::<i8>()?.iter().map(|&s| f32::from(s) / 128.0).collect(),
            _ => return None,
        })
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use super::{ends_stream, DefaultMicrophone, NO_MICROPHONE};
    use crate::services::{AudioSink, Microphone};

    #[test]
    fn the_missing_microphone_reads_as_a_message_for_the_user() {
        assert_eq!(NO_MICROPHONE, "No microphone is available.");
    }

    #[test]
    #[ignore = "needs a microphone: opens and closes the real input device"]
    fn opens_the_real_microphone() {
        let seen = Arc::new(Mutex::new(0usize));
        let counter = Arc::clone(&seen);
        let sink: AudioSink = Box::new(move |pcm: &[i16]| *counter.lock().unwrap() += pcm.len());
        let mic = DefaultMicrophone.open(sink).expect("a microphone on this machine");
        std::thread::sleep(Duration::from_millis(300));
        drop(mic);
        assert!(*seen.lock().unwrap() > 0, "the microphone delivered no samples");
    }

    #[test]
    fn only_a_device_that_went_or_changed_ends_the_stream() {
        assert!(ends_stream(cpal::ErrorKind::DeviceNotAvailable));
        assert!(ends_stream(cpal::ErrorKind::StreamInvalidated));
        assert!(!ends_stream(cpal::ErrorKind::BackendError));
        assert!(!ends_stream(cpal::ErrorKind::Xrun));
        assert!(!ends_stream(cpal::ErrorKind::DeviceChanged), "cpal rerouted the stream itself");
    }
}
