//! Whether the Windows session is locked or disconnected. Capture then shows the lock screen or nothing, so the
//! screen process stops capturing and writes `lock`, and on `unlock` it starts a new capture session.

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::RemoteDesktop::{
    WTSDisconnected, WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW,
    WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetUserObjectInformationW, OpenInputDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, UOI_NAME,
};

/// `WTS_SESSIONSTATE_LOCK` in `WTSINFOEX_LEVEL1_W.SessionFlags` (reversed only on Windows 7 and Server 2008 R2,
/// which Voice doesn't run on).
const SESSION_LOCKED: i32 = 0;

/// Locked, disconnected, or showing another desktop than `Default` (the lock screen's `Winlogon`, a UAC prompt).
pub fn locked() -> bool {
    session_locked().unwrap_or(false) || input_desktop().is_some_and(|name| name != "Default")
}

fn session_locked() -> Option<bool> {
    let (mut buffer, mut len) = (windows::core::PWSTR::null(), 0u32);
    unsafe {
        let server = Some(WTS_CURRENT_SERVER_HANDLE);
        WTSQuerySessionInformationW(server, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut len).ok()?;
        let info = ((len as usize) >= size_of::<WTSINFOEXW>() && !buffer.is_null())
            .then(|| &*(buffer.0 as *const WTSINFOEXW))
            .filter(|info| info.Level == 1);
        let result = info.map(|info| {
            let level = info.Data.WTSInfoExLevel1;
            level.SessionFlags == SESSION_LOCKED || level.SessionState == WTSDisconnected
        });
        WTSFreeMemory(buffer.0.cast());
        result
    }
}

/// The input desktop's name. A process can't open the secure desktop, so failing to open it counts as `Winlogon`.
fn input_desktop() -> Option<String> {
    unsafe {
        let Ok(desk) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) else {
            return Some("Winlogon".into());
        };
        let mut name = [0u16; 64];
        let size = (name.len() * 2) as u32;
        let read = GetUserObjectInformationW(HANDLE(desk.0), UOI_NAME, Some(name.as_mut_ptr().cast()), size, None);
        let _ = CloseDesktop(desk);
        read.ok()?;
        let end = name.iter().position(|&c| c == 0).unwrap_or(name.len());
        Some(String::from_utf16_lossy(&name[..end]))
    }
}
