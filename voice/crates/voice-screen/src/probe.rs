//! `rukoo-voice-screen probe`: what this computer can record, for Voice's Settings and CI logs.

use voice_screen_files::caps::Capabilities;
use voice_screen_files::journal::FORMAT_VERSION;

#[cfg(windows)]
pub fn probe() -> Capabilities {
    use crate::capture::{monitors_win, wgc};
    use crate::video::{encoders, mf};

    crate::com::init_mta();
    crate::com::dpi_aware();
    let encoders = mf::shared().map(encoders::all_h264).unwrap_or_default();
    Capabilities {
        version: FORMAT_VERSION,
        capture: wgc::supported(),
        screen_recording: None,
        hardware_encoder: encoders.iter().find(|e| e.hardware).cloned(),
        encoders,
        ocr: crate::frames::ocr::languages(),
        monitors: monitors_win::list(),
    }
}

/// VideoToolbox's encoders, the hardware one from its own `ave` id and a session that requires hardware, and
/// the monitors. ScreenCaptureKit is part of the system; `screen_recording` says whether this process holds
/// the grant, asked without ever prompting, so a Mac without it starts a screen process that says why.
#[cfg(target_os = "macos")]
pub fn probe() -> Capabilities {
    let encoders = crate::video::vt::h264_encoders();
    Capabilities {
        version: FORMAT_VERSION,
        capture: true,
        screen_recording: Some(crate::capture::monitors_mac::has_permission()),
        hardware_encoder: encoders.iter().find(|e| e.hardware).cloned(),
        encoders,
        ocr: crate::frames::languages(),
        monitors: crate::capture::monitors_mac::list(),
    }
}
