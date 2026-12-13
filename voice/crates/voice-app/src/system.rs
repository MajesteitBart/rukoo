//! The theme and language to start in, before the engine answers, and a way to say why Voice can't start.

use voice_engine::Locale;

/// Windows' "app mode" setting. Missing means light, Windows' default.
#[cfg(windows)]
pub fn prefers_light_theme() -> bool {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let mut value = 1u32;
    let mut size = std::mem::size_of::<u32>() as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut value as *mut u32 as *mut _),
            Some(&mut size),
        )
    };
    result.is_err() || value != 0
}

/// From the user defaults, as the engine reads it: `NSApp.effectiveAppearance` needs the main thread.
#[cfg(target_os = "macos")]
pub fn prefers_light_theme() -> bool {
    use voice_engine::services::System;
    voice_engine::SystemInfo.theme() == voice_engine::Theme::Light
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn prefers_light_theme() -> bool {
    true
}

/// Dutch when Windows' display language is Dutch (LANG_DUTCH), else English.
#[cfg(windows)]
pub fn locale() -> Locale {
    let language = unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() };
    if language & 0x3ff == 0x13 {
        Locale::Nl
    } else {
        Locale::En
    }
}

/// The first preferred language: an app started from Finder or at login has no `LANG`.
#[cfg(target_os = "macos")]
pub fn locale() -> Locale {
    let language = objc2_foundation::NSLocale::preferredLanguages().firstObject().map(|language| language.to_string());
    locale_from_language(language.as_deref())
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn locale() -> Locale {
    if std::env::var("LANG").unwrap_or_default().starts_with("nl") {
        Locale::Nl
    } else {
        Locale::En
    }
}

/// Dutch for a language tag that starts with `nl` (`nl-NL`), else English.
#[cfg(target_os = "macos")]
fn locale_from_language(language: Option<&str>) -> Locale {
    match language {
        Some(language) if language.to_ascii_lowercase().starts_with("nl") => Locale::Nl,
        _ => Locale::En,
    }
}

/// Says why Voice stops: a dialog in a release build, stderr in a debug build so tests never wait on one.
pub fn fail(text: &str) {
    // Once logging runs, a debug build's log already echoes to stderr.
    if log::max_level() == log::LevelFilter::Off {
        eprintln!("{text}");
    }
    log::error!("{text}");
    #[cfg(all(windows, not(debug_assertions)))]
    unsafe {
        use windows::core::HSTRING;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK, MB_SETFOREGROUND};
        MessageBoxW(None, &HSTRING::from(text), &HSTRING::from("Rukoo Voice"), MB_OK | MB_ICONERROR | MB_SETFOREGROUND);
    }
    #[cfg(all(target_os = "macos", not(debug_assertions)))]
    show_alert(text);
}

/// The release build's dialog, which waits for OK.
#[cfg(all(target_os = "macos", not(debug_assertions)))]
fn show_alert(text: &str) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSAlert, NSAlertStyle, NSApplication, NSApplicationActivationPolicy};
    use objc2_foundation::NSString;
    let Some(mtm) = MainThreadMarker::new() else {
        log::error!("can't show a start error outside the main thread");
        return;
    };
    // An accessory never takes the Dock icon on the way out.
    let app = NSApplication::sharedApplication(mtm);
    let _ = app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    app.activate();
    let alert = NSAlert::new(mtm);
    alert.setMessageText(&NSString::from_str("Rukoo Voice"));
    alert.setInformativeText(&NSString::from_str(text));
    alert.setAlertStyle(NSAlertStyle::Critical);
    alert.addButtonWithTitle(&NSString::from_str("OK"));
    alert.runModal();
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn only_dutch_preferences_are_dutch() {
        assert_eq!(locale_from_language(Some("nl-NL")), Locale::Nl);
        assert_eq!(locale_from_language(Some("nl")), Locale::Nl);
        assert_eq!(locale_from_language(Some("en-NL")), Locale::En);
        assert_eq!(locale_from_language(Some("en-US")), Locale::En);
        assert_eq!(locale_from_language(None), Locale::En);
    }
}
