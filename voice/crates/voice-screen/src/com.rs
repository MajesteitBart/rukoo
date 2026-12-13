//! Per-thread COM setup: every thread that touches Direct3D, Media Foundation or WinRT joins the
//! multithreaded apartment, so WinRT's async calls block with `join()`.

use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};

/// Joins the multithreaded apartment; S_FALSE when the thread is in it already, and RPC_E_CHANGED_MODE
/// can't happen on the threads this process makes.
pub fn init_mta() {
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
}

/// Monitor rectangles and capture sizes in physical pixels, whatever the scaling.
pub fn dpi_aware() {
    let _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
}

/// A Windows error's code as the log shows it: `0x887a0005`.
pub fn hresult(e: &windows::core::Error) -> String {
    format!("{:#010x}", e.code().0)
}
