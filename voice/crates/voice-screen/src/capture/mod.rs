//! Where frames come from: Windows.Graphics.Capture (`wgc`) or ScreenCaptureKit (`sck`) on one monitor, or the
//! synthetic screen of the tests and live runs. Each frame is a picture the process owns, handed to the main thread:
//! a Direct3D texture on Windows, a `CVPixelBuffer` on macOS (`mac`).

#[cfg(windows)]
pub mod d3d;
#[cfg(windows)]
pub mod monitors_win;
#[cfg(windows)]
pub mod session;
#[cfg(any(windows, target_os = "macos"))]
mod slides;
#[cfg(windows)]
pub mod synthetic;
#[cfg(windows)]
pub mod wgc;

#[cfg(target_os = "macos")]
pub mod mac;
#[cfg(target_os = "macos")]
pub mod monitors_mac;
#[cfg(target_os = "macos")]
pub mod sck;
#[cfg(target_os = "macos")]
pub mod session_mac;
#[cfg(target_os = "macos")]
pub mod synthetic_mac;

/// A frame's picture on Windows: a texture of the process's own, copied out of the capture.
#[cfg(windows)]
#[derive(Clone)]
pub struct Texture(pub windows::Win32::Graphics::Direct3D11::ID3D11Texture2D);

// SAFETY: Direct3D textures are free-threaded, and a frame's is only read after the copy, on the main thread and
// the encoder's.
#[cfg(windows)]
unsafe impl Send for Texture {}

#[cfg(windows)]
pub type CapturedFrame = crate::platform::Frame<Texture>;
