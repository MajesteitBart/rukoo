//! Captures one display through ScreenCaptureKit, started off the control thread, leaving out Voice, Rukoo and the
//! `--exclude-pid` apps. Frames are 420f IOSurface buffers; the stream's stop reason tells a display change from a
//! lost permission.

use std::ptr::NonNull;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use block2::{DynBlock, RcBlock};
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFString, CFType, CGRect};
use objc2_core_graphics::{
    kCGColorSpaceSRGB, kCGDisplayStreamYCbCrMatrix_ITU_R_709_2, CGRectMakeWithDictionaryRepresentation,
};
use objc2_core_media::{CMSampleBuffer, CMTime, CMTimeFlags};
use objc2_core_video::kCVPixelFormatType_420YpCbCr8BiPlanarFullRange;
use objc2_foundation::{NSArray, NSError, NSString, NSValue};
use objc2_screen_capture_kit::{
    SCContentFilter, SCDisplay, SCFrameStatus, SCRunningApplication, SCShareableContent, SCStream,
    SCStreamConfiguration, SCStreamDelegate, SCStreamErrorCode, SCStreamFrameInfoDirtyRects, SCStreamFrameInfoStatus,
    SCStreamOutput, SCStreamOutputType, SCWindow,
};
use voice_screen_files::caps::video_size;
use voice_screen_files::monitors::MonitorInfo;

use super::mac::PixelBuffer;
use crate::clock_mac;
use crate::platform::{Frame, PlatformError, Source};
use crate::record::{CaptureStop, Ev};
use crate::video::FPS;

/// Rukoo's and Voice's bundle ids; a development Rukoo runs from Electron, which only `--exclude-pid` tells apart.
pub const EXCLUDED_BUNDLES: [&str; 3] = ["nl.bvdm.rukoo-mail", "nl.bvdm.rukoo.voice", "nl.bvdm.rukoo.voice.dev"];

/// How long the shareable content and a starting stream may take.
const ANSWER_WAIT: Duration = Duration::from_secs(5);
/// How much longer an unanswered start is waited for, so a late stream is stopped instead of running unheld.
const LATE_START_WAIT: Duration = Duration::from_secs(60);
/// How long a stopping stream may take before its frames are dropped by their generation anyway.
const STOP_WAIT: Duration = Duration::from_secs(2);
/// A stream without any output callback this long, idle samples included, is stalled and started again.
const STALL_AFTER: Duration = Duration::from_secs(10);
/// How often the running stream's exclusions are read again, for apps that start after it began.
const REFRESH_EVERY: Duration = Duration::from_secs(2);

/// A completion's error as the log's words and whether it is the grant; `None` for success.
type Answer = Option<(String, bool)>;

/// The real screen; starts run on their own thread, so the main thread never waits on ScreenCaptureKit.
pub struct ScreenSource {
    to_main: SyncSender<Ev<PixelBuffer>>,
    exclude_pids: Vec<u32>,
    shared: Arc<Mutex<Shared>>,
    last_start: Option<(u32, (u32, u32))>,
    /// When the exclusions are read again next, on the awake clock.
    next_refresh: u64,
}

#[derive(Default)]
struct Shared {
    /// The generation whose capture is wanted, 0 once stopped; a start for another one stops its stream again.
    wanted: u64,
    live: Option<Live>,
    /// A failed start or a re-read refused for the permission, for `health`: its event can be lost in a full queue.
    failed: Option<(u64, CaptureStop)>,
    refreshing: bool,
    /// The last reason a re-read failed, so the log says it once.
    refresh_error: Option<String>,
}

struct Live {
    generation: u64,
    /// On the awake clock.
    started: u64,
    restarted: bool,
    display: u32,
    applied: Matched,
    stream: Retained<SCStream>,
    /// Held until the stream stopped: whether a stream retains its delegate isn't in the header.
    output: Retained<Output>,
    _queue: DispatchRetained<DispatchQueue>,
}

// SAFETY: ScreenCaptureKit's objects may be called from any thread. A `Live` is made on a starting thread and
// from then on used under the `Shared` lock or by the one thread that took it out to stop it.
unsafe impl Send for Live {}

impl ScreenSource {
    pub fn new(to_main: SyncSender<Ev<PixelBuffer>>, exclude_pids: Vec<u32>) -> ScreenSource {
        ScreenSource { to_main, exclude_pids, shared: Arc::default(), last_start: None, next_refresh: 0 }
    }

    /// Re-reads the exclusions on a thread of its own, at most every `REFRESH_EVERY` and one read at a time.
    fn refresh(&mut self) {
        let now = clock_mac::awake_100ns();
        if now < self.next_refresh {
            return;
        }
        self.next_refresh = now + REFRESH_EVERY.as_nanos() as u64 / 100;
        let generation = {
            let mut shared = lock(&self.shared);
            match shared.live.as_ref().map(|live| live.generation) {
                Some(generation) if !shared.refreshing => {
                    shared.refreshing = true;
                    generation
                }
                _ => return,
            }
        };
        let (pids, shared) = (ScreenSource::excluded_pids(&self.exclude_pids), self.shared.clone());
        let spawned = std::thread::Builder::new().name("screen-filter".into()).spawn(move || {
            refresh_filter(generation, &pids, &shared);
            lock(&shared).refreshing = false;
        });
        if spawned.is_err() {
            lock(&self.shared).refreshing = false;
        }
    }

    fn spawn(&mut self, at: (u32, (u32, u32)), generation: u64, restarted: bool) -> Result<(), PlatformError> {
        self.last_start = Some(at);
        let (display, fallback) = at;
        let pids = ScreenSource::excluded_pids(&self.exclude_pids);
        let (to_main, shared) = (self.to_main.clone(), self.shared.clone());
        let job = StartJob { display, fallback, pids, generation, restarted, to_main, shared };
        std::thread::Builder::new()
            .name("screen-start".into())
            .spawn(move || job.run())
            .map(|_| ())
            .map_err(|e| PlatformError::new(format!("can't start the capture's thread: {e}")))
    }

    /// This process, its parent (the Voice app that started it), and the pids the command line names.
    pub fn excluded_pids(from_args: &[u32]) -> Vec<u32> {
        // SAFETY: the call takes no arguments and only reads this process's parent.
        let parent = unsafe { libc::getppid() };
        let mut pids = vec![std::process::id()];
        pids.extend((parent > 1).then_some(parent as u32));
        pids.extend(from_args.iter().copied().filter(|&pid| pid != 0));
        pids.sort_unstable();
        pids.dedup();
        pids
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn stop_of(why: String, permission_lost: bool) -> CaptureStop {
    CaptureStop { why, permission_lost, by_user: false }
}

impl Source for ScreenSource {
    fn start(&mut self, monitor: &MonitorInfo, generation: u64) -> Result<(), PlatformError> {
        self.stop();
        let display: u32 = monitor
            .id
            .parse()
            .map_err(|_| PlatformError::new(format!("display {} isn't a display this Mac has", monitor.id)))?;
        lock(&self.shared).wanted = generation;
        self.spawn((display, (monitor.width, monitor.height)), generation, false)
    }

    fn stop(&mut self) {
        let live = {
            let mut shared = lock(&self.shared);
            shared.wanted = 0;
            shared.failed = None;
            shared.live.take()
        };
        if let Some(live) = live {
            close(live);
        }
    }

    fn exclude(&mut self, pids: &[u32]) {
        self.exclude_pids = pids.to_vec();
        self.next_refresh = 0;
    }

    fn health(&mut self) -> Option<CaptureStop> {
        self.refresh();
        let mut shared = lock(&self.shared);
        let wanted = shared.wanted;
        if let Some((_, stop)) = shared.failed.take().filter(|(generation, _)| *generation == wanted) {
            return Some(stop);
        }
        let live = shared.live.as_ref()?;
        if let Some(stop) = live.output.take_stop() {
            return Some(stop);
        }
        let seen = live.output.last_callback();
        if clock_mac::awake_100ns().saturating_sub(seen.max(live.started)) <= STALL_AFTER.as_nanos() as u64 / 100 {
            return None;
        }
        let live = shared.live.take()?;
        drop(shared);
        let (generation, restarted) = (live.generation, live.restarted);
        close(live);
        let after = STALL_AFTER.as_secs();
        if restarted && seen == 0 {
            let why = format!("the stream was started again after {after} s without a sample and sent none either");
            return Some(stop_of(why, false));
        }
        crate::log(format_args!("the stream sent nothing for {after} s; starting it again"));
        self.spawn(self.last_start?, generation, true).err().map(|e| stop_of(e.to_string(), false))
    }
}

impl Drop for ScreenSource {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Ends the stream when ScreenCaptureKit refused for the permission: a stream doesn't stop when the grant goes.
fn revoked(shared: &mut Shared, generation: u64, e: &PlatformError) -> bool {
    let revoked = e.permission && shared.wanted == generation;
    if revoked {
        shared.failed = Some((generation, stop_of(e.to_string(), true)));
    }
    revoked
}

/// One re-read of the exclusions of `generation`'s stream, which gets a new filter when they changed.
fn refresh_filter(generation: u64, pids: &[u32], shared: &Mutex<Shared>) {
    let content = match shareable() {
        Ok(content) => content,
        Err(e) => {
            let mut shared = lock(shared);
            if !revoked(&mut shared, generation, &e) && shared.refresh_error.as_deref() != Some(e.message.as_str()) {
                crate::log(format_args!("can't read the screen's applications again: {e}"));
                shared.refresh_error = Some(e.message.clone());
            }
            return;
        }
    };
    let exclusions = Exclusions::of(&content, pids);
    let (stream, display) = {
        let mut shared = lock(shared);
        shared.refresh_error = None;
        match shared.live.as_ref().filter(|live| live.generation == generation) {
            Some(live) if live.applied != exclusions.matched => (live.stream.clone(), live.display),
            _ => return,
        }
    };
    // A display that went is the monitor rules' business.
    let Some(display) = display_of(&content, display) else { return };
    let filter = content_filter(&display, &exclusions);
    let updated = wait_for("the capture's filter wasn't updated", ANSWER_WAIT, |done| {
        // SAFETY: the handler is called once the filter is in place or refused.
        unsafe { stream.updateContentFilter_completionHandler(&filter, Some(done)) };
    });
    match updated {
        Ok(()) => {
            crate::log(format_args!("the capture now {}", exclusions.matched.describe()));
            if let Some(live) = lock(shared).live.as_mut().filter(|live| live.generation == generation) {
                live.applied = exclusions.matched;
            }
        }
        Err(e) => {
            let mut shared = lock(shared);
            if !revoked(&mut shared, generation, &e) {
                crate::log(format_args!("{e}"));
            }
        }
    }
}

/// One start of the stream, on a thread of its own; `fallback` is the monitor's size, for a filter without one.
struct StartJob {
    display: u32,
    fallback: (u32, u32),
    pids: Vec<u32>,
    generation: u64,
    restarted: bool,
    to_main: SyncSender<Ev<PixelBuffer>>,
    shared: Arc<Mutex<Shared>>,
}

/// How a start ended. `Late` had no answer in time, and its stream may still start.
enum Opened {
    Running(Live),
    Failed(CaptureStop),
    Late(CaptureStop, Live, Receiver<Answer>),
}

impl StartJob {
    fn run(self) {
        match self.open() {
            Opened::Running(live) => {
                let mut shared = lock(&self.shared);
                if shared.wanted == self.generation {
                    shared.live = Some(live);
                } else {
                    // Stopped, or started again, while this start ran.
                    drop(shared);
                    close(live);
                }
            }
            Opened::Failed(stop) => self.report(stop),
            Opened::Late(stop, live, answer) => {
                self.report(stop);
                remove_output(&live);
                match answer.recv_timeout(LATE_START_WAIT) {
                    Ok(None) => {
                        crate::log("a late capture start answered; stopping it");
                        close(live);
                    }
                    Ok(Some(_)) => {}
                    Err(_) => crate::log(format_args!(
                        "a capture start never answered within {} s",
                        (ANSWER_WAIT + LATE_START_WAIT).as_secs()
                    )),
                }
            }
        }
    }

    /// A start that failed, for the main thread to decide on; one nobody wants any more says nothing.
    fn report(&self, stop: CaptureStop) {
        let mut shared = lock(&self.shared);
        if shared.wanted != self.generation {
            return;
        }
        shared.failed = Some((self.generation, stop.clone()));
        drop(shared);
        // `health` hands it over too when the queue is full; the main thread takes it once.
        let _ = self.to_main.try_send(Ev::CaptureStopped(self.generation, stop));
    }

    fn open(&self) -> Opened {
        let failed = |e: PlatformError| Opened::Failed(stop_of(e.to_string(), e.permission));
        let content = match shareable() {
            Ok(content) => content,
            Err(e) => return failed(e),
        };
        let Some(display) = display_of(&content, self.display) else {
            return failed(PlatformError::new(format!("display {} isn't there", self.display)));
        };
        let exclusions = Exclusions::of(&content, &self.pids);
        crate::log(format_args!("the capture {}", exclusions.matched.describe()));
        let filter = content_filter(&display, &exclusions);
        // The display's own pixels at its current mode, so OCR reads sharp text, scaled on the GPU for the encoder.
        let (width, height) = filter_pixels(&filter).unwrap_or(self.fallback);
        let (width, height) = video_size(width, height);
        let configuration = unsafe { SCStreamConfiguration::new() };
        // SAFETY: a fresh configuration, and a pixel format ScreenCaptureKit documents for it.
        unsafe {
            configuration.setWidth(width as usize);
            configuration.setHeight(height as usize);
            configuration.setPixelFormat(kCVPixelFormatType_420YpCbCr8BiPlanarFullRange);
            configuration.setMinimumFrameInterval(CMTime::new(1, FPS as i32));
            configuration.setShowsCursor(false);
            configuration.setCapturesAudio(false);
            // The encoder's matrix and sRGB, not the display's P3: the JPEG says sRGB and BT.709 has its primaries.
            configuration.setColorMatrix(kCGDisplayStreamYCbCrMatrix_ITU_R_709_2);
            configuration.setColorSpaceName(kCGColorSpaceSRGB);
        }
        let output = Output::new(self.to_main.clone(), self.generation, width, height);
        let queue = DispatchQueue::new("nl.bvdm.rukoo.voice.screen", None);
        let delegate = Some(ProtocolObject::from_ref(&*output));
        // SAFETY: the delegate and the output outlive the stream, which `Live` holds.
        let stream = unsafe {
            SCStream::initWithFilter_configuration_delegate(SCStream::alloc(), &filter, &configuration, delegate)
        };
        let (handler, screen) = (ProtocolObject::from_ref(&*output), SCStreamOutputType::Screen);
        if let Err(error) =
            unsafe { stream.addStreamOutput_type_sampleHandlerQueue_error(handler, screen, Some(&queue)) }
        {
            let why =
                format!("SCError {} the screen output wasn't taken: {}", error.code(), error.localizedDescription());
            return Opened::Failed(stop_of(why, permission_lost(error.code())));
        }
        let (sender, answer) = mpsc::channel();
        let block = answer_block(sender);
        // SAFETY: the handler is called once the stream started or gave up.
        unsafe { stream.startCaptureWithCompletionHandler(Some(&block)) };
        let (generation, restarted, display) = (self.generation, self.restarted, self.display);
        let (started, applied) = (clock_mac::awake_100ns(), exclusions.matched.clone());
        let live = Live { generation, started, restarted, display, applied, stream, output, _queue: queue };
        match answer.recv_timeout(ANSWER_WAIT) {
            Ok(None) => {
                crate::log(format_args!("capturing display {display} at {width}x{height}"));
                Opened::Running(live)
            }
            Ok(Some((why, permission))) => {
                remove_output(&live);
                Opened::Failed(stop_of(format!("the screen capture didn't start: {why}"), permission))
            }
            Err(_) => {
                let why = format!("the screen capture didn't start: no answer within {} s", ANSWER_WAIT.as_secs());
                Opened::Late(stop_of(why, false), live, answer)
            }
        }
    }
}

fn remove_output(live: &Live) {
    // SAFETY: the output was added for the screen; a second removal fails and is ignored.
    let _ = unsafe {
        live.stream.removeStreamOutput_type_error(ProtocolObject::from_ref(&*live.output), SCStreamOutputType::Screen)
    };
}

fn close(live: Live) {
    remove_output(&live);
    if let Err(e) = wait_for("the screen capture didn't stop", STOP_WAIT, |done| {
        // SAFETY: the handler is called once the stream stopped.
        unsafe { live.stream.stopCaptureWithCompletionHandler(Some(done)) };
    }) {
        crate::log(format_args!("generation {}: {e}", live.generation));
    }
}

fn display_of(content: &SCShareableContent, id: u32) -> Option<Retained<SCDisplay>> {
    unsafe { content.displays() }.to_vec().into_iter().find(|display| unsafe { display.displayID() } == id)
}

fn content_filter(display: &SCDisplay, exclusions: &Exclusions) -> Retained<SCContentFilter> {
    let applications = NSArray::from_retained_slice(&exclusions.applications);
    // SAFETY: the objects live until the filter retained them; the empty windows array excepts none.
    unsafe {
        SCContentFilter::initWithDisplay_excludingApplications_exceptingWindows(
            SCContentFilter::alloc(),
            display,
            &applications,
            &NSArray::<SCWindow>::from_slice(&[]),
        )
    }
}

/// The filter's rectangle in points times its point-to-pixel scale (macOS 14), which follows the display's mode.
fn filter_pixels(filter: &SCContentFilter) -> Option<(u32, u32)> {
    // SAFETY: both are plain getters of the filter.
    let (rect, scale) = unsafe { (filter.contentRect(), f64::from(filter.pointPixelScale())) };
    let (width, height) = ((rect.size.width * scale).round(), (rect.size.height * scale).round());
    (width.is_finite() && height.is_finite() && width >= 2.0 && height >= 2.0).then_some((width as u32, height as u32))
}

fn excludes(pid: i32, bundle: &str, exclude_pids: &[u32]) -> bool {
    pid > 0 && (exclude_pids.contains(&(pid as u32)) || EXCLUDED_BUNDLES.contains(&bundle))
}

struct Exclusions {
    applications: Vec<Retained<SCRunningApplication>>,
    matched: Matched,
}

/// The pids (sorted) and bundle ids that matched, and the asked-for pids no shareable application has.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Matched {
    pids: Vec<u32>,
    bundles: Vec<String>,
    unmatched: Vec<u32>,
}

impl Exclusions {
    fn of(content: &SCShareableContent, pids: &[u32]) -> Exclusions {
        let all = unsafe { content.applications() }.to_vec();
        let listed: Vec<(i32, String)> = all.iter().map(|app| (unsafe { app.processID() }, bundle_id(app))).collect();
        let (chosen, matched) = matching(&listed, pids);
        Exclusions { applications: chosen.into_iter().map(|n| all[n].clone()).collect(), matched }
    }
}

impl Matched {
    /// For the log: pids and bundle ids only, never window titles.
    fn describe(&self) -> String {
        let mut line = format!("leaves out pids {:?} (bundles {:?})", self.pids, self.bundles);
        if !self.unmatched.is_empty() {
            line.push_str(&format!("; no shareable application has pids {:?}", self.unmatched));
        }
        line
    }
}

/// Which of the `listed` applications (pid, bundle id) a filter leaves out for `pids`, by index.
fn matching(listed: &[(i32, String)], pids: &[u32]) -> (Vec<usize>, Matched) {
    let mut chosen = Vec::new();
    let mut matched = Matched::default();
    for (n, (pid, bundle)) in listed.iter().enumerate().filter(|(_, (pid, bundle))| excludes(*pid, bundle, pids)) {
        chosen.push(n);
        matched.pids.push(*pid as u32);
        if EXCLUDED_BUNDLES.contains(&bundle.as_str()) && !matched.bundles.contains(bundle) {
            matched.bundles.push(bundle.clone());
        }
    }
    matched.pids.sort_unstable();
    matched.pids.dedup();
    matched.bundles.sort();
    matched.unmatched = pids.iter().copied().filter(|pid| !matched.pids.contains(pid)).collect();
    (chosen, matched)
}

/// An application's bundle id, or `""`: the binding panics on nil, which a process without a bundle has.
fn bundle_id(application: &SCRunningApplication) -> String {
    // SAFETY: `bundleIdentifier` takes no arguments and returns an `NSString` or nil.
    let bundle: Option<Retained<NSString>> = unsafe { msg_send![application, bundleIdentifier] };
    bundle.map(|bundle| bundle.to_string()).unwrap_or_default()
}

/// The shareable content, waited for: ScreenCaptureKit only answers through its completion handler.
fn shareable() -> Result<Retained<SCShareableContent>, PlatformError> {
    let (sender, receiver) = mpsc::channel();
    // The handler's arguments are borrowed for the call: retain what is kept.
    let block = RcBlock::new(move |content: *mut SCShareableContent, error: *mut NSError| {
        let answer = match (NonNull::new(content), NonNull::new(error)) {
            (Some(content), _) => unsafe { Retained::retain(content.as_ptr()) }
                .ok_or_else(|| (String::from("the shareable content went away"), false)),
            (None, error) => Err(error
                .and_then(|error| unsafe { Retained::retain(error.as_ptr()) })
                .map(|error| answer(&error))
                .unwrap_or_else(|| ("no reason given".into(), false))),
        };
        let _ = sender.send(answer);
    });
    unsafe { SCShareableContent::getShareableContentWithCompletionHandler(&block) };
    match receiver.recv_timeout(ANSWER_WAIT) {
        Ok(Ok(content)) => Ok(content),
        Ok(Err((why, permission))) => Err(PlatformError {
            permission,
            ..PlatformError::new(format!("the screen's content wasn't readable ({why}); Screen Recording may be off"))
        }),
        Err(_) => Err(PlatformError::new("ScreenCaptureKit didn't answer within 5 s")),
    }
}

fn answer_block(sender: mpsc::Sender<Answer>) -> RcBlock<dyn Fn(*mut NSError)> {
    RcBlock::new(move |error: *mut NSError| {
        // SAFETY: the error is a live `NSError` for the length of the call, or null.
        let _ = sender.send(unsafe { Retained::retain(error) }.map(|error| answer(&error)));
    })
}

fn wait_for(
    why: &str,
    wait: Duration,
    start: impl FnOnce(&DynBlock<dyn Fn(*mut NSError)>),
) -> Result<(), PlatformError> {
    let (sender, receiver) = mpsc::channel();
    let block = answer_block(sender);
    start(&block);
    match receiver.recv_timeout(wait) {
        Ok(None) => Ok(()),
        Ok(Some((reason, permission))) => {
            Err(PlatformError { permission, ..PlatformError::new(format!("{why}: {reason}")) })
        }
        Err(_) => Err(PlatformError::new(format!("{why}: no answer within {} s", wait.as_secs()))),
    }
}

/// An `NSError` as a log line (its code and its own words), and whether it is about the grant.
fn answer(error: &NSError) -> (String, bool) {
    (format!("{} {}", error.code(), error.localizedDescription()), permission_lost(error.code()))
}

/// The frame's status and the share its dirty rectangles cover, from its first sample attachment dictionary.
fn info(sample: &CMSampleBuffer, width: u32, height: u32) -> Option<(isize, Option<f32>)> {
    // SAFETY: the sample owns the attachments array, which holds one dictionary per sample.
    let list = unsafe { sample.sample_attachments_array(false) }?;
    let list = unsafe { &*(&*list as *const CFArray as *const CFArray<CFDictionary<CFString, CFType>>) };
    let values = list.get(0)?;
    let status = values.get(cf(unsafe { SCStreamFrameInfoStatus }))?.downcast_ref::<CFNumber>()?.as_f64()?;
    let dirty =
        values.get(cf(unsafe { SCStreamFrameInfoDirtyRects })).and_then(|rects| dirty_fraction(&rects, width, height));
    Some((status.round() as isize, dirty))
}

fn cf(key: &'static NSString) -> &'static CFString {
    // SAFETY: the keys are `NSString` constants, toll-free bridged to `CFString`, and statics.
    unsafe { &*(key as *const NSString as *const CFString) }
}

/// The share of the picture the dirty rectangles cover, capped at 1 (they may overlap); `None` if unreadable.
fn dirty_fraction(rects: &CFType, width: u32, height: u32) -> Option<f32> {
    let rects = rects.downcast_ref::<CFArray>()?;
    // SAFETY: the elements are only inspected through their own type.
    let rects = unsafe { &*(rects as *const CFArray as *const CFArray<CFType>) };
    let mut area = 0f64;
    for rect in rects.iter() {
        let rect = rect_of(&rect)?;
        area += rect.size.width.max(0.0) * rect.size.height.max(0.0);
    }
    let total = f64::from(width) * f64::from(height);
    (total > 0.0).then(|| (area / total).min(1.0) as f32)
}

/// One dirty rectangle: Core Graphics' dictionary form, or an `NSValue` holding a `CGRect`.
fn rect_of(value: &CFType) -> Option<CGRect> {
    if let Some(dict) = value.downcast_ref::<CFDictionary>() {
        let mut rect = CGRect::default();
        // SAFETY: the call writes only `rect`.
        return unsafe { CGRectMakeWithDictionaryRepresentation(Some(dict), &mut rect) }.then_some(rect);
    }
    // SAFETY: an element that isn't a dictionary is an `NSValue`, whose class is checked here.
    let value = unsafe { &*(value as *const CFType as *const NSObject) }.downcast_ref::<NSValue>()?;
    // SAFETY: the encoding check says the value holds a `CGRect`.
    value.contains_encoding::<CGRect>().then(|| unsafe { value.get::<CGRect>() })
}

struct OutputIvars {
    to_main: SyncSender<Ev<PixelBuffer>>,
    generation: u64,
    width: u32,
    height: u32,
    /// The dirty share of frames that never reached the main thread, which goes with the next one.
    carried: Mutex<f32>,
    /// The stream's last call of the output, idle samples included, on the awake clock; 0 before the first.
    seen: AtomicU64,
    /// The delegate's stop, kept besides the event that may be lost in a full queue.
    stop: Mutex<Option<CaptureStop>>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the class has no `Drop`.
    #[unsafe(super(NSObject))]
    #[ivars = OutputIvars]
    struct Output;

    unsafe impl NSObjectProtocol for Output {}

    unsafe impl SCStreamOutput for Output {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        unsafe fn output(&self, _stream: &SCStream, sample: &CMSampleBuffer, kind: SCStreamOutputType) {
            if kind == SCStreamOutputType::Screen {
                self.on_sample(sample);
            }
        }
    }

    unsafe impl SCStreamDelegate for Output {
        #[unsafe(method(stream:didStopWithError:))]
        unsafe fn stopped(&self, _stream: &SCStream, error: &NSError) {
            let (why, permission_lost) = answer(error);
            self.on_stop(CaptureStop {
                why,
                permission_lost,
                by_user: error.code() == SCStreamErrorCode::UserStopped.0,
            });
        }
    }
);

impl Output {
    fn new(to_main: SyncSender<Ev<PixelBuffer>>, generation: u64, width: u32, height: u32) -> Retained<Output> {
        let (carried, seen, stop) = (Mutex::new(0.0), AtomicU64::new(0), Mutex::new(None));
        let this = Output::alloc().set_ivars(OutputIvars { to_main, generation, width, height, carried, seen, stop });
        // SAFETY: the ivars are set, and NSObject's `init` takes no arguments.
        unsafe { msg_send![super(this), init] }
    }

    /// The stream stopped by itself: kept for `health`, and sent to the main thread when the queue has room.
    fn on_stop(&self, stop: CaptureStop) {
        let ivars = self.ivars();
        *lock(&ivars.stop) = Some(stop.clone());
        let _ = ivars.to_main.try_send(Ev::CaptureStopped(ivars.generation, stop));
    }

    fn take_stop(&self) -> Option<CaptureStop> {
        lock(&self.ivars().stop).take()
    }

    fn last_callback(&self) -> u64 {
        self.ivars().seen.load(Ordering::Relaxed)
    }

    /// One delivered sample. Idle frames, which say that nothing changed, aren't frames, but show the stream lives.
    fn on_sample(&self, sample: &CMSampleBuffer) {
        let ivars = self.ivars();
        ivars.seen.store(clock_mac::awake_100ns().max(1), Ordering::Relaxed);
        // Unreadable attachments count as new content of which nothing is known about what changed.
        let (status, dirty) = info(sample, ivars.width, ivars.height).unwrap_or((SCFrameStatus::Complete.0, None));
        let status = SCFrameStatus(status);
        if [SCFrameStatus::Idle, SCFrameStatus::Blank, SCFrameStatus::Suspended, SCFrameStatus::Stopped]
            .contains(&status)
        {
            return;
        }
        // SAFETY: a screen sample holds a pixel buffer.
        let Some(image) = (unsafe { sample.image_buffer() }) else { return };
        let Some(boot) = boot_time(unsafe { sample.presentation_time_stamp() }) else { return };
        // The share that changed since the last frame the main thread got: all of it for the first frame.
        let carried = *lock(&ivars.carried);
        let dirty = if status == SCFrameStatus::Started { Some(1.0) } else { dirty.map(|d| (carried + d).min(1.0)) };
        // A sample has the configuration's size (`SCStream.h`); a new mode is scaled in until the restart.
        let picture = PixelBuffer::from_image(image);
        let (width, height) = (picture.width() & !1, picture.height() & !1);
        let frame = Frame { width, height, picture, boot, dirty, generation: ivars.generation };
        // A full queue means the main thread is behind: drop the frame rather than block, and carry its changes.
        let sent = ivars.to_main.try_send(Ev::Frame(frame));
        *lock(&ivars.carried) = if sent.is_ok() { 0.0 } else { dirty.unwrap_or(1.0) };
    }
}

/// A sample's time on the boot clock: the host clock stops in sleep, so only the frame's age carries over.
fn boot_time(time: CMTime) -> Option<u64> {
    if !time.flags.contains(CMTimeFlags::Valid) {
        return None;
    }
    // SAFETY: the call only reads the time value.
    let seconds = unsafe { time.seconds() };
    (seconds.is_finite() && seconds >= 0.0).then(|| clock_mac::frame_boot((seconds * 1e7) as u64))
}

/// Whether a stream error means the grant was refused or revoked, the user stopped it, or entitlements are missing.
fn permission_lost(code: isize) -> bool {
    [SCStreamErrorCode::UserDeclined, SCStreamErrorCode::UserStopped, SCStreamErrorCode::MissingEntitlements]
        .iter()
        .any(|known| known.0 == code)
}

#[cfg(test)]
mod tests {
    use objc2_core_foundation::CFRetained;
    use objc2_core_media::{
        kCMTimeInvalid, CMSampleTimingInfo, CMVideoFormatDescription, CMVideoFormatDescriptionCreateForImageBuffer,
    };

    use super::*;
    use crate::capture::monitors_mac;

    /// The filter leaves out the pids asked for and Voice's and Rukoo's bundles, and names unmatched pids.
    #[test]
    fn the_filter_leaves_out_pids_and_bundles() {
        let listed: Vec<(i32, String)> = [
            (10, "com.apple.finder"),
            (20, "nl.bvdm.rukoo-mail"),
            (30, ""),
            (40, "nl.bvdm.rukoo.voice.dev"),
            (50, "com.github.Electron"),
            (0, "nl.bvdm.rukoo.voice"),
        ]
        .map(|(pid, bundle)| (pid, bundle.to_string()))
        .into();
        let (chosen, matched) = matching(&listed, &[50, 30, 77]);
        assert_eq!(chosen, [1, 2, 3, 4]);
        assert_eq!(matched.pids, [20, 30, 40, 50]);
        assert_eq!(matched.bundles, ["nl.bvdm.rukoo-mail", "nl.bvdm.rukoo.voice.dev"]);
        assert_eq!(matched.unmatched, [77]);
        assert!(matched.describe().contains("[77]"), "{}", matched.describe());
        // A restarted Voice is a new pid with the same bundle: the set the filter needs changes.
        let mut restarted = listed.clone();
        restarted[3].0 = 41;
        assert_ne!(matching(&restarted, &[50, 30, 77]).1, matched);
    }

    /// Voice, a development Voice and Rukoo are left out by bundle id, and anything else by pid.
    #[test]
    fn the_excluded_applications_are_voice_rukoo_and_the_named_pids() {
        assert!(excludes(10, "nl.bvdm.rukoo-mail", &[]));
        assert!(excludes(11, "nl.bvdm.rukoo.voice", &[]));
        assert!(excludes(12, "nl.bvdm.rukoo.voice.dev", &[]));
        assert!(excludes(13, "com.github.Electron", &[13]));
        assert!(!excludes(14, "com.github.Electron", &[13]));
        assert!(!excludes(15, "com.apple.Safari", &[]));
        // A process without a bundle id, as some helpers have, is still excluded by pid.
        assert!(excludes(16, "", &[16]));
        assert!(!excludes(0, "nl.bvdm.rukoo-mail", &[]));
    }

    /// A screen sample of `picture` as ScreenCaptureKit hands one over, presented at `pts` on the host clock.
    fn sample(picture: &PixelBuffer, pts: CMTime) -> CFRetained<CMSampleBuffer> {
        let image: &objc2_core_video::CVImageBuffer = picture.buffer();
        let mut format: *const CMVideoFormatDescription = std::ptr::null();
        // SAFETY: the out pointers are valid, and the calls return retained objects.
        let status = unsafe { CMVideoFormatDescriptionCreateForImageBuffer(None, image, NonNull::from(&mut format)) };
        assert_eq!(status, 0);
        let format = unsafe { CFRetained::from_raw(NonNull::new(format.cast_mut()).unwrap()) };
        let (duration, decode) = unsafe { (CMTime::new(1, FPS as i32), kCMTimeInvalid) };
        let mut timing = CMSampleTimingInfo { duration, presentationTimeStamp: pts, decodeTimeStamp: decode };
        let (mut out, timing) = (std::ptr::null_mut(), NonNull::from(&mut timing));
        let status = unsafe {
            CMSampleBuffer::create_ready_with_image_buffer(None, image, &format, timing, NonNull::from(&mut out))
        };
        assert_eq!(status, 0);
        unsafe { CFRetained::from_raw(NonNull::new(out).unwrap()) }
    }

    fn host_time(ms_ago: u64) -> CMTime {
        unsafe { CMTime::new(clock_mac::awake_100ns().saturating_sub(ms_ago * 10_000) as i64, 10_000_000) }
    }

    /// A sample's age crosses to the boot clock; an invalid time, or one before the clock began, has none.
    #[test]
    fn a_samples_time_crosses_to_the_boot_clock() {
        let boot = boot_time(host_time(40)).unwrap();
        let age = clock_mac::boot_100ns().saturating_sub(boot);
        assert!((350_000..=1_500_000).contains(&age), "{age}");
        assert_eq!(boot_time(unsafe { kCMTimeInvalid }), None);
        assert_eq!(boot_time(unsafe { CMTime::new(-5, 1) }), None);
        // A time in the future counts as now.
        let ahead = unsafe { CMTime::new(clock_mac::awake_100ns() as i64 + 50_000_000, 10_000_000) };
        assert!(boot_time(ahead).unwrap() <= clock_mac::boot_100ns());
    }

    /// The delegate's stop reaches the main thread, and is kept for `health` when the queue is full.
    #[test]
    fn a_stop_is_kept_when_the_queue_is_full() {
        let (sender, receiver) = mpsc::sync_channel(1);
        let output = Output::new(sender.clone(), 3, 64, 48);
        let stop = stop_of("-3821 the system stopped the stream".into(), false);
        output.on_stop(stop.clone());
        assert!(matches!(receiver.try_recv(), Ok(Ev::CaptureStopped(3, s)) if s == stop));
        assert_eq!(output.take_stop(), Some(stop.clone()));
        assert_eq!(output.take_stop(), None, "taken once");
        // A full queue loses the event; `health` still finds the stop.
        sender.try_send(Ev::DeviceLost(0)).expect("room for one event");
        output.on_stop(stop.clone());
        assert_eq!(output.take_stop(), Some(stop));
        assert!(matches!(receiver.try_recv(), Ok(Ev::DeviceLost(0))));
        assert!(receiver.try_recv().is_err());
        // Any sample, an idle one too, shows the stream lives.
        assert_eq!(output.last_callback(), 0);
        let slide = super::super::synthetic_mac::slide("Slide 1", 1, 64, 48).unwrap();
        output.on_sample(&sample(&PixelBuffer::from_pixels_420f(&slide).unwrap(), host_time(5)));
        assert!(output.last_callback() > 0);
    }

    /// The real screen, which needs the Screen Recording grant: run it at a Mac with `--ignored`.
    #[test]
    #[ignore = "needs the Screen Recording grant and captures the real screen"]
    fn captures_the_real_screen() {
        assert!(monitors_mac::has_permission(), "grant Screen Recording to this test binary first");
        let Some(monitor) = monitors_mac::list().into_iter().next() else { return eprintln!("no display to record") };
        let (sender, receiver) = mpsc::sync_channel(8);
        let mut source = ScreenSource::new(sender, Vec::new());
        // The start runs on a thread of its own; a failure comes back as an event.
        source.start(&monitor, 1).expect("the capture didn't start");
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        let first = loop {
            assert!(std::time::Instant::now() < deadline, "the real screen sent no frame");
            match receiver.recv_timeout(Duration::from_millis(500)) {
                Ok(Ev::Frame(frame)) => break frame,
                Ok(Ev::CaptureStopped(_, stop)) => panic!("the capture stopped: {}", stop.why),
                _ => {}
            }
        };
        assert_eq!(first.generation, 1);
        assert!(first.width >= 2 && first.height >= 2);
        assert_eq!((first.width % 2, first.height % 2), (0, 0));
        // The stream asks for 420f: the encoder takes that buffer as it is.
        assert_eq!(first.picture.pixel_format(), kCVPixelFormatType_420YpCbCr8BiPlanarFullRange);
        let pixels = first.picture.pixels().expect("the frame's pixels");
        assert_eq!((pixels.width, pixels.height), (first.width, first.height));
        // A real screen isn't uniform: some pixels differ from the first.
        let corner = &pixels.bgra[..4];
        assert!(pixels.bgra.chunks_exact(4).skip(1).any(|px| px != corner), "the captured frame is one colour");
        eprintln!(
            "the first frame is {}x{} for a {}x{} monitor",
            first.width, first.height, monitor.width, monitor.height
        );
        let watch = std::time::Instant::now() + Duration::from_secs(3);
        let mut more = 0;
        while std::time::Instant::now() < watch {
            more += matches!(receiver.recv_timeout(Duration::from_millis(100)), Ok(Ev::Frame(_))) as u32;
        }
        eprintln!("{more} more frames with a change in 3 s");
        assert_eq!(source.health(), None, "the stream counts as stopped or stalled");
        source.stop();
    }

    /// The real shareable content: every application left out matches a pid or bundle asked for, none is missed,
    /// and the filter knows its display's size. It needs the grant.
    #[test]
    #[ignore = "needs the Screen Recording grant"]
    fn the_exclusions_reach_the_shareable_applications() {
        assert!(monitors_mac::has_permission());
        let content = shareable().expect("no shareable content");
        let pids = ScreenSource::excluded_pids(&[]);
        let exclusions = Exclusions::of(&content, &pids);
        eprintln!("the filter {}", exclusions.matched.describe());
        for application in &exclusions.applications {
            let pid = unsafe { application.processID() };
            assert!(excludes(pid, &bundle_id(application), &pids), "pid {pid} is left out without a reason");
        }
        for application in unsafe { content.applications() }.iter() {
            if EXCLUDED_BUNDLES.contains(&bundle_id(&application).as_str()) {
                let pid = unsafe { application.processID() } as u32;
                assert!(exclusions.matched.pids.contains(&pid), "pid {pid} is missed");
            }
        }
        // A pid asked for that matches nothing is named, not lost.
        assert!(exclusions.matched.unmatched.iter().all(|pid| pids.contains(pid)));
        let Some(display) = unsafe { content.displays() }.to_vec().into_iter().next() else {
            return eprintln!("no display");
        };
        let pixels = filter_pixels(&content_filter(&display, &exclusions)).expect("the filter's size");
        let id = unsafe { display.displayID() }.to_string();
        if let Some(monitor) = monitors_mac::list().into_iter().find(|m| m.id == id) {
            assert_eq!(pixels, (monitor.width, monitor.height), "the filter's pixels and the monitor list's differ");
        }
    }
}
