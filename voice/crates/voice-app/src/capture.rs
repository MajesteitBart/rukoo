//! A PNG of one of the app's own pages (WebView2's CapturePreview, WKWebView's snapshot), never the screen.

use std::path::Path;

use serde_json::{json, Value};
use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
use crate::capture_mac::capture_png;
#[cfg(windows)]
use win::capture_png;

/// Writes `window`'s page to `path` as a PNG, or says why not as `{ file, error }`.
pub fn capture(window: Option<WebviewWindow>, path: &Path) -> Result<(), Value> {
    let error = |error: String| json!({ "file": path.display().to_string(), "error": error });
    #[cfg(any(windows, target_os = "macos"))]
    {
        let window = window.ok_or_else(|| error("no window".into()))?;
        capture_png(&window, path).map_err(error)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = window;
        Err(error("captures need WebView2".into()))
    }
}

#[cfg(windows)]
mod win {
    use std::fs;
    use std::path::Path;
    use std::sync::mpsc;
    use std::time::Duration;

    use tauri::WebviewWindow;
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::Win32::System::Com::{IStream, STREAM_SEEK_SET};
    use windows::Win32::UI::Shell::SHCreateMemStream;

    type Done = mpsc::Sender<Result<Vec<u8>, String>>;

    pub fn capture_png(window: &WebviewWindow, path: &Path) -> Result<(), String> {
        let (tx, rx) = mpsc::channel();
        window
            .with_webview(move |webview| {
                if let Err(error) = start(webview.controller(), tx.clone()) {
                    let _ = tx.send(Err(error));
                }
            })
            .map_err(|e| e.to_string())?;
        let png = rx
            .recv_timeout(Duration::from_secs(15))
            .map_err(|_| format!("No capture of {} within 15 s", path.display()))??;
        fs::write(path, png).map_err(|e| format!("{}: {e}", path.display()))
    }

    // WebView2 writes into memory; the file is written once it's complete, so nobody reads it half done.
    fn start(controller: ICoreWebView2Controller, done: Done) -> Result<(), String> {
        unsafe {
            let core = controller.CoreWebView2().map_err(|e| e.message())?;
            let stream = SHCreateMemStream(None).ok_or("Could not make a memory stream")?;
            let filled = stream.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let _ = done.send(result.map_err(|e| e.message()).and_then(|()| read_all(&filled)));
                Ok(())
            }));
            core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler)
                .map_err(|e| e.message())
        }
    }

    fn read_all(stream: &IStream) -> Result<Vec<u8>, String> {
        let (mut out, mut buf) = (Vec::new(), vec![0u8; 64 * 1024]);
        unsafe {
            stream.Seek(0, STREAM_SEEK_SET, None).map_err(|e| e.message())?;
            loop {
                let mut read = 0u32;
                stream
                    .Read(buf.as_mut_ptr().cast(), buf.len() as u32, Some(&mut read))
                    .ok()
                    .map_err(|e| e.message())?;
                if read == 0 {
                    return Ok(out);
                }
                out.extend_from_slice(&buf[..read as usize]);
            }
        }
    }
}
