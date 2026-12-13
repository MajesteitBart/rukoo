//! Start at login (decision 6): the HKCU Run value, or macOS' `SMAppService.mainAppService`. Unlike
//! Ownkey (ownkey-dictation.md 17.3) the engine registers an installed copy once, never in dev mode.

use std::sync::Arc;

use crate::services::Autostart;

/// The login item of the real computer, whatever the platform calls it.
pub fn system() -> Arc<dyn Autostart> {
    #[cfg(windows)]
    let login = run_value::RunValue::for_current_exe();
    #[cfg(target_os = "macos")]
    let login = macos::LoginItem::for_current_exe();
    #[cfg(not(any(windows, target_os = "macos")))]
    let login = unsupported::Unsupported;
    Arc::new(login)
}

#[cfg(windows)]
mod run_value {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows::Win32::System::Registry::{
        RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
    };

    use super::Autostart;

    pub const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    pub const VALUE_NAME: &str = "Rukoo Voice";

    /// The Run value for one command line.
    pub struct RunValue {
        pub(super) command: String,
    }

    impl RunValue {
        /// The running app, quoted, as the Run value's command.
        pub fn for_current_exe() -> RunValue {
            RunValue { command: quoted(&std::env::current_exe().unwrap_or_default().display().to_string()) }
        }
    }

    pub fn quoted(path: &str) -> String {
        format!("\"{path}\"")
    }

    impl Autostart for RunValue {
        fn is_on(&self) -> bool {
            let (key, value) = (HSTRING::from(RUN_KEY), HSTRING::from(VALUE_NAME));
            let status = unsafe { RegGetValueW(HKEY_CURRENT_USER, &key, &value, RRF_RT_REG_SZ, None, None, None) };
            status == ERROR_SUCCESS
        }

        fn set(&self, on: bool) -> Result<(), String> {
            let (key, value) = (HSTRING::from(RUN_KEY), HSTRING::from(VALUE_NAME));
            let status = if on {
                let wide: Vec<u16> = self.command.encode_utf16().chain(std::iter::once(0)).collect();
                let bytes = (wide.len() * 2) as u32;
                unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &key, &value, REG_SZ.0, Some(wide.as_ptr().cast()), bytes) }
            } else {
                let status = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, &key, &value) };
                // Already off.
                if status == ERROR_FILE_NOT_FOUND {
                    ERROR_SUCCESS
                } else {
                    status
                }
            };
            if status == ERROR_SUCCESS {
                Ok(())
            } else {
                Err(format!("Windows refused to change Start at login (error {}).", status.0))
            }
        }
    }
}

// At the file's level, so the test keeps the name it had before macOS: autostart::tests.
#[cfg(all(test, windows))]
mod tests {
    use super::run_value::{quoted, RunValue};

    #[test]
    fn the_command_is_the_quoted_exe() {
        let path = "C:\\Program Files\\Rukoo Voice\\rukoo-voice.exe";
        assert_eq!(quoted(path), "\"C:\\Program Files\\Rukoo Voice\\rukoo-voice.exe\"");
        assert!(RunValue::for_current_exe().command.starts_with('"'));
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::path::{Path, PathBuf};

    use objc2_service_management::{
        kSMErrorAlreadyRegistered, kSMErrorJobNotFound, kSMErrorLaunchDeniedByUser, SMAppService, SMAppServiceStatus,
    };

    use super::Autostart;

    /// Rukoo Voice's main app as a login item: the `.app` the program runs in, `None` outside one.
    pub struct LoginItem(Option<PathBuf>);

    impl LoginItem {
        pub fn for_current_exe() -> LoginItem {
            // `…/Rukoo Voice.app/Contents/MacOS/rukoo-voice`
            let exe = std::env::current_exe().unwrap_or_default();
            LoginItem(
                exe.ancestors().find(|path| path.extension().is_some_and(|ext| ext == "app")).map(Path::to_path_buf),
            )
        }
    }

    impl Autostart for LoginItem {
        fn is_on(&self) -> bool {
            // `RequiresApproval` means macOS won't start Voice until the user allows it, so it is off here.
            self.0.is_some() && unsafe { SMAppService::mainAppService().status() } == SMAppServiceStatus::Enabled
        }

        fn set(&self, on: bool) -> Result<(), String> {
            let Some(bundle) = &self.0 else {
                return Err("Start at login needs Rukoo Voice's app bundle; this copy runs outside one.".to_string());
            };
            log::info!("start at login: {} {}", if on { "registering" } else { "unregistering" }, bundle.display());
            let service = unsafe { SMAppService::mainAppService() };
            let result = unsafe {
                if on {
                    service.registerAndReturnError()
                } else {
                    service.unregisterAndReturnError()
                }
            };
            match result {
                Ok(()) => Ok(()),
                // Already in the state the setting asks for.
                Err(error) if on && error.code() == kSMErrorAlreadyRegistered as isize => Ok(()),
                Err(error) if !on && error.code() == kSMErrorJobNotFound as isize => Ok(()),
                Err(error) if on && error.code() == kSMErrorLaunchDeniedByUser as isize => Err("macOS didn't allow Rukoo Voice to start at login. Allow it in System Settings > General > Login Items & Extensions.".to_string()),
                Err(error) => Err(format!(
                    "macOS couldn't {} Rukoo Voice in Login Items (ServiceManagement error {}: {}).",
                    if on { "add" } else { "remove" },
                    error.code(),
                    error.localizedDescription()
                )),
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod unsupported {
    pub struct Unsupported;

    impl super::Autostart for Unsupported {
        fn is_on(&self) -> bool {
            false
        }

        fn set(&self, _on: bool) -> Result<(), String> {
            Err("Start at login isn't supported on this platform yet.".into())
        }
    }
}
