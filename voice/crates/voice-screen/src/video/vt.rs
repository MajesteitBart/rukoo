//! A VideoToolbox H.264 encoder: pixel buffers in, AVCC samples out, a hardware one unless the `software-encoder`
//! test switch asks for Apple's software encoder (CI). Real-time, no reordering, a keyframe every 15 frames and
//! the Windows bitrate rule (2 bits per pixel a second, at most 8 Mbit/s); samples come back in display order.

use std::collections::VecDeque;
use std::ffi::c_void;
use std::ptr::{null_mut, NonNull};
use std::sync::{Condvar, Mutex, MutexGuard};

use objc2_core_foundation::{
    kCFBooleanFalse, kCFBooleanTrue, CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType,
};
use objc2_core_media::{
    kCMSampleAttachmentKey_NotSync, CMBlockBuffer, CMFormatDescription, CMSampleBuffer, CMTime, CMVideoCodecType,
    CMVideoFormatDescriptionGetDimensions, CMVideoFormatDescriptionGetH264ParameterSetAtIndex,
};
use objc2_core_video::{CVImageBuffer, CVPixelBuffer};
use objc2_video_toolbox::{
    kVTCompressionPropertyKey_AllowFrameReordering, kVTCompressionPropertyKey_AverageBitRate,
    kVTCompressionPropertyKey_EncoderID, kVTCompressionPropertyKey_ExpectedFrameRate,
    kVTCompressionPropertyKey_MaxKeyFrameInterval, kVTCompressionPropertyKey_ProfileLevel,
    kVTCompressionPropertyKey_RealTime, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder,
    kVTEncodeFrameOptionKey_ForceKeyFrame, kVTProfileLevel_H264_High_AutoLevel, kVTVideoEncoderList_CodecType,
    kVTVideoEncoderList_DisplayName, kVTVideoEncoderList_EncoderID, kVTVideoEncoderList_EncoderName,
    kVTVideoEncoderList_IsHardwareAccelerated, kVTVideoEncoderSpecification_EncoderID,
    kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder, VTCompressionSession, VTCopyVideoEncoderList,
    VTEncodeInfoFlags, VTSessionCopyProperty, VTSessionSetProperty,
};
use voice_screen_files::caps::EncoderInfo;

use crate::capture::mac::PixelBuffer;
use crate::video::FPS;

/// `avc1`.
const CODEC_H264: CMVideoCodecType = 0x6176_6331;
const SOFTWARE_ENCODER: &str = "com.apple.videotoolbox.videoencoder.h264";

/// The callback's results: samples, frames handed over and returned, the first failure, and the first format's
/// parameter sets and size.
#[derive(Default)]
struct Sink {
    state: Mutex<SinkState>,
    ready: Condvar,
}

#[derive(Default)]
struct SinkState {
    samples: VecDeque<Sample>,
    submitted: u64,
    completed: u64,
    failure: Option<i32>,
    sets: Option<(Vec<u8>, Vec<u8>)>,
    width: u32,
    height: u32,
}

impl Sink {
    fn state(&self) -> MutexGuard<'_, SinkState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// One encoded frame: whether it is a keyframe, and AVCC data (each NAL unit after its 4-byte length).
#[derive(Debug)]
pub struct Sample {
    pub sync: bool,
    pub data: Vec<u8>,
}

/// Which encoder a session asks for: a required hardware one, or Apple's software H.264 encoder.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Hardware,
    Software,
}

impl Kind {
    fn specification(self) -> Option<CFRetained<CFDictionary<CFString, CFType>>> {
        Some(match self {
            // SAFETY: the static keys and boolean outlive the dictionary, which retains them.
            Kind::Hardware => CFDictionary::from_slices(
                &[unsafe { kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder }],
                &[cast::<CFBoolean, CFType>(unsafe { kCFBooleanTrue }?)],
            ),
            Kind::Software => CFDictionary::from_slices(
                &[unsafe { kVTVideoEncoderSpecification_EncoderID }],
                &[cast::<CFString, CFType>(&CFString::from_static_str(SOFTWARE_ENCODER))],
            ),
        })
    }
}

pub struct Encoder {
    session: CFRetained<VTCompressionSession>,
    /// The callback's refcon, boxed so the pointer stays put when the encoder moves.
    sink: Box<Sink>,
    width: u32,
    height: u32,
    kind: Kind,
    name: String,
    hardware: bool,
}

// SAFETY: the encoder is made and used on the video thread only; a VideoToolbox session may be used from a thread
// of its own, and the sink is behind a mutex.
unsafe impl Send for Encoder {}

fn check(status: i32, what: &str) -> Result<(), String> {
    (status == 0).then_some(()).ok_or_else(|| format!("{what} failed: {status}"))
}

impl Encoder {
    pub fn create(width: u32, height: u32, kind: Kind) -> Result<Encoder, String> {
        let (width, height) = (width.max(2) as i32, height.max(2) as i32);
        let sink = Box::new(Sink::default());
        let refcon = &*sink as *const Sink as *mut c_void;
        let specification = kind.specification();
        let mut session: *mut VTCompressionSession = null_mut();
        // SAFETY: the specification is a dictionary or absent, the refcon outlives the session (it is the
        // encoder's field), and `session` receives the retained session.
        let status = unsafe {
            VTCompressionSession::create(
                None,
                width,
                height,
                CODEC_H264,
                specification.as_deref().map(cast),
                None,
                None,
                Some(output_callback),
                refcon,
                NonNull::new(&mut session).expect("a pointer to the session"),
            )
        };
        if status != 0 || session.is_null() {
            return Err(format!("VTCompressionSessionCreate failed: {status}"));
        }
        // SAFETY: the call returns a session with a reference of its own.
        let session = unsafe { CFRetained::from_raw(NonNull::new(session).expect("a session")) };
        let (width, height) = (width as u32, height as u32);
        let encoder = Encoder { session, sink, width, height, kind, name: String::new(), hardware: false };
        let bitrate = (u64::from(width) * u64::from(height) * 2).min(8_000_000) as i32;
        let (frames, bitrate) = (CFNumber::new_i32(FPS as i32), CFNumber::new_i32(bitrate));
        // SAFETY: the keys and values are CF objects that outlive the calls, and the session retains the values.
        unsafe {
            let (yes, no) = (kCFBooleanTrue.map(cast), kCFBooleanFalse.map(cast));
            for (key, value) in [
                (kVTCompressionPropertyKey_MaxKeyFrameInterval, Some(cast(&*frames))),
                (kVTCompressionPropertyKey_RealTime, yes),
                (kVTCompressionPropertyKey_AllowFrameReordering, no),
                (kVTCompressionPropertyKey_AverageBitRate, Some(cast(&*bitrate))),
                (kVTCompressionPropertyKey_ExpectedFrameRate, Some(cast(&*frames))),
                (kVTCompressionPropertyKey_ProfileLevel, Some(cast(kVTProfileLevel_H264_High_AutoLevel))),
            ] {
                // An encoder that refuses one setting still records, as on Windows.
                if let Some(value) = value {
                    let _ = VTSessionSetProperty(cast(&*encoder.session), key, Some(value));
                }
            }
            check(encoder.session.prepare_to_encode_frames(), "VTCompressionSessionPrepareToEncodeFrames")?;
        }
        Ok(encoder)
    }

    /// Encodes `picture` at meeting time `at_ms`, a keyframe if asked; no samples when the encoder dropped it.
    pub fn encode(&mut self, picture: &PixelBuffer, at_ms: u64, keyframe: bool) -> Result<Vec<Sample>, String> {
        let size = (picture.width(), picture.height());
        if size != (self.width, self.height) {
            return Err(format!(
                "a {}x{} frame doesn't fit the {}x{} encoder",
                size.0, size.1, self.width, self.height
            ));
        }
        let submitted = {
            let mut state = self.sink.state();
            state.submitted += 1;
            state.submitted
        };
        // SAFETY: the time values are valid, the static key and boolean outlive the dictionary, the pixel buffer is
        // an image buffer, and the callback receives the sink through the refcon.
        unsafe {
            let pts = CMTime::new((at_ms as i64) * i64::from(FPS), 1_000 * FPS as i32);
            let duration = CMTime::new(1_000, 1_000 * FPS as i32);
            let properties = keyframe.then(|| {
                let flag = cast::<CFBoolean, CFType>(kCFBooleanTrue.expect("the true singleton"));
                CFDictionary::from_slices(&[kVTEncodeFrameOptionKey_ForceKeyFrame], &[flag])
            });
            let image: &CVImageBuffer = &*(picture.buffer() as *const CVPixelBuffer as *const CVImageBuffer);
            let options = properties.as_deref().map(cast);
            let status = self.session.encode_frame(image, pts, duration, options, null_mut(), null_mut());
            check(status, "VTCompressionSessionEncodeFrame")?;
            // This frame's samples come before returning, so the writer sees them in order: completing with a
            // non-numeric time flushes every pending frame.
            check(self.session.complete_frames(CMTime::new(0, 0)), "VTCompressionSessionCompleteFrames")?;
        }
        let mut state = self.sink.state();
        while state.completed < submitted {
            state = self.sink.ready.wait(state).unwrap_or_else(|e| e.into_inner());
        }
        if let Some(status) = state.failure.take() {
            return Err(format!("the encoder failed: {status}"));
        }
        Ok(state.samples.drain(..).collect())
    }

    pub fn parameter_sets(&self) -> Option<(Vec<u8>, Vec<u8>)> {
        self.sink.state().sets.clone()
    }

    pub fn size(&self) -> (u32, u32) {
        let state = self.sink.state();
        if state.width > 0 && state.height > 0 {
            (state.width, state.height)
        } else {
            (self.width, self.height)
        }
    }

    /// Asks the session which encoder it loaded and whether it is hardware, once it settled on one.
    pub fn identify(&mut self) {
        let id =
            self.copy(unsafe { kVTCompressionPropertyKey_EncoderID }).map(|id| cast::<_, CFString>(&*id).to_string());
        let hardware = self.copy(unsafe { kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder });
        self.hardware = hardware.map_or(self.kind == Kind::Hardware, |flag| cast::<_, CFBoolean>(&*flag).value());
        // Without a list entry, a name that says what the session was asked for.
        let listed = id.and_then(|id| encoder_list().into_iter().find(|e| e.id == id).map(|e| e.name));
        self.name = listed.unwrap_or_else(|| {
            match self.kind {
                Kind::Hardware => "Hardware H.264 encoder",
                Kind::Software => "Apple H.264 (SW)",
            }
            .into()
        });
    }

    pub fn description(&self) -> (&str, bool) {
        (&self.name, self.hardware)
    }

    fn copy(&self, key: &CFString) -> Option<CFRetained<CFType>> {
        let mut out: *mut c_void = null_mut();
        // SAFETY: the session is valid and `out` receives a retained property value.
        let status =
            unsafe { VTSessionCopyProperty(cast(&*self.session), key, None, &mut out as *mut _ as *mut c_void) };
        if status != 0 {
            return None;
        }
        // SAFETY: the property came back with a reference of its own.
        Some(unsafe { CFRetained::from_raw(NonNull::new(out.cast::<CFType>())?) })
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        // SAFETY: invalidating a session we own stops its callbacks before the sink drops.
        unsafe { self.session.invalidate() };
    }
}

/// The callback for every frame; it only reads the sink, which the encoder keeps until the session is invalidated.
unsafe extern "C-unwind" fn output_callback(
    refcon: *mut c_void,
    _source: *mut c_void,
    status: i32,
    flags: VTEncodeInfoFlags,
    sample_buffer: *mut CMSampleBuffer,
) {
    let Some(sink) = NonNull::new(refcon.cast::<Sink>()).map(|p| unsafe { p.as_ref() }) else { return };
    if status != 0 {
        let mut state = sink.state();
        state.completed += 1;
        state.failure.get_or_insert(status);
        sink.ready.notify_all();
        return;
    }
    // A real-time session may drop a frame: the sample buffer is NULL "if compression was not successful or the
    // frame was dropped" (`VTCompressionSession.h`). Done without a sample, `encode` returns none for it.
    if sample_buffer.is_null() || flags.contains(VTEncodeInfoFlags::FrameDropped) {
        sink.state().completed += 1;
        sink.ready.notify_all();
        return;
    }
    // SAFETY: the callback's sample buffer is valid for the call.
    let sample = unsafe { &*sample_buffer };
    let data = unsafe { sample.data_buffer() }.and_then(|buffer| read_block(&buffer));
    let sync = unsafe { !is_not_sync(sample) };
    if let Some(format) = unsafe { sample.format_description() } {
        let mut state = sink.state();
        let dimensions = unsafe { CMVideoFormatDescriptionGetDimensions(&format) };
        if state.width == 0 {
            state.width = dimensions.width.max(0) as u32;
            state.height = dimensions.height.max(0) as u32;
        }
        if state.sets.is_none() {
            state.sets = parameter_sets(&format);
        }
    }
    if let Some(data) = data {
        sink.state().samples.push_back(Sample { sync, data });
    }
    sink.state().completed += 1;
    sink.ready.notify_all();
}

fn read_block(buffer: &CMBlockBuffer) -> Option<Vec<u8>> {
    let len = unsafe { buffer.data_length() };
    let mut bytes = vec![0u8; len];
    let destination = NonNull::new(bytes.as_mut_ptr().cast::<c_void>())?;
    // SAFETY: the destination has `len` bytes and the block buffer is at least that long.
    (len > 0 && unsafe { buffer.copy_data_bytes(0, len, destination) } == 0).then_some(bytes)
}

/// Whether the sample's attachments say it isn't a sync sample.
unsafe fn is_not_sync(sample: &CMSampleBuffer) -> bool {
    // SAFETY: `false` asks for the attachments only when there are any, one dictionary per sample.
    let Some(array) = (unsafe { sample.sample_attachments_array(false) }) else { return false };
    if CFArray::count(&array) == 0 {
        return false;
    }
    let Some(dict) = NonNull::new(unsafe { CFArray::value_at_index(&array, 0) }.cast_mut()) else { return false };
    let dict: &CFDictionary<CFString, CFBoolean> = unsafe { &*dict.as_ptr().cast() };
    dict.get(unsafe { kCMSampleAttachmentKey_NotSync }).is_some_and(|value| value.value())
}

fn parameter_sets(format: &CMFormatDescription) -> Option<(Vec<u8>, Vec<u8>)> {
    let (mut count, mut header_length) = (0usize, 0i32);
    // SAFETY: the count and header length pointers are valid; the rest is null.
    let status = unsafe {
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
            format,
            0,
            null_mut(),
            null_mut(),
            &mut count,
            &mut header_length,
        )
    };
    if status != 0 || count < 2 || header_length != 4 {
        return None;
    }
    let set = |index| {
        let (mut pointer, mut size) = (std::ptr::null::<u8>(), 0usize);
        // SAFETY: the pointers receive the set's address and length; the description holds it while it lives.
        let status = unsafe {
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                format,
                index,
                &mut pointer,
                &mut size,
                null_mut(),
                null_mut(),
            )
        };
        (status == 0 && !pointer.is_null() && size > 0)
            .then(|| unsafe { std::slice::from_raw_parts(pointer, size) }.to_vec())
    };
    let sets = (0..count).map(set).collect::<Option<Vec<_>>>()?;
    Some((sets[0].clone(), sets[1].clone()))
}

struct ListedEncoder {
    name: String,
    id: String,
    hardware: bool,
}

/// The H.264 encoders `VTCopyVideoEncoderList` reports, hardware first: by `IsHardwareAccelerated`, else by the
/// `.ave.` in Apple's hardware encoder id.
fn encoder_list() -> Vec<ListedEncoder> {
    let mut list: *const CFArray = std::ptr::null();
    // SAFETY: the call fills in the array pointer, which is released below.
    let status = unsafe { VTCopyVideoEncoderList(None, NonNull::new(&mut list).expect("a pointer")) };
    let Some(list) = NonNull::new(list.cast_mut()) else { return Vec::new() };
    if status != 0 {
        return Vec::new();
    }
    // SAFETY: the call returned a retained array of dictionaries.
    let list = unsafe { CFRetained::from_raw(list) };
    let mut encoders: Vec<ListedEncoder> = (0..CFArray::count(&list))
        .filter_map(|index| {
            let entry = NonNull::new(unsafe { CFArray::value_at_index(&list, index) }.cast_mut())?;
            let entry: &CFDictionary<CFString, CFType> = unsafe { &*entry.as_ptr().cast() };
            let get = |key: &CFString| entry.get(key);
            let string = |value: CFRetained<CFType>| cast::<_, CFString>(&*value).to_string();
            let codec = get(unsafe { kVTVideoEncoderList_CodecType }).and_then(|v| cast::<_, CFNumber>(&*v).as_i32());
            if codec.is_some_and(|codec| codec as u32 != CODEC_H264) {
                return None;
            }
            let id = get(unsafe { kVTVideoEncoderList_EncoderID }).map(string).unwrap_or_default();
            let name = get(unsafe { kVTVideoEncoderList_EncoderName })
                .or_else(|| get(unsafe { kVTVideoEncoderList_DisplayName }))
                .map(string)
                .unwrap_or_else(|| id.clone());
            let hardware = get(unsafe { kVTVideoEncoderList_IsHardwareAccelerated })
                .map_or_else(|| id.contains(".ave."), |v| cast::<_, CFBoolean>(&*v).value());
            Some(ListedEncoder { name, id, hardware })
        })
        .collect();
    encoders.sort_by_key(|e| !e.hardware);
    encoders
}

/// Whether a hardware H.264 encoder is listed (a hint) and a session that requires one starts (the proof); cached.
pub fn hardware_available() -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE
        .get_or_init(|| encoder_list().iter().any(|e| e.hardware) && Encoder::create(320, 180, Kind::Hardware).is_ok())
}

pub fn h264_encoders() -> Vec<EncoderInfo> {
    let listed = encoder_list();
    let mut encoders: Vec<EncoderInfo> =
        listed.iter().map(|e| EncoderInfo { name: e.name.clone(), hardware: e.hardware, vendor: None }).collect();
    // A session that requires hardware is the second opinion; its encoder joins the list when the listing missed it.
    if let Ok(mut session) = Encoder::create(320, 180, Kind::Hardware) {
        session.identify();
        let (name, hardware) = session.description();
        if hardware && !listed.iter().any(|e| e.name == name) {
            encoders.insert(0, EncoderInfo { name: name.to_string(), hardware: true, vendor: None });
        }
    }
    encoders
}

/// One Core Foundation or VideoToolbox object as another type it is: an untyped dictionary, a `CFType`, a
/// `VTSession`, or a property value whose type the key says.
fn cast<T, U>(value: &T) -> &U {
    // SAFETY: only Core Foundation objects are cast, to a type they are.
    unsafe { &*(value as *const T as *const U) }
}
