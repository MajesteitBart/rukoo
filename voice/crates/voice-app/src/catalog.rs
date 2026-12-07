//! The app's own text from the pages' catalogs (`voice/ui/i18n`; keys in voice/ui/API.md).

use std::collections::HashMap;

use serde_json::Value;
use voice_engine::Locale;

pub mod keys {
    pub const STOP_BUTTON: &str = "pill.stopButton";
    /// The title of the native window over the pill's screen button.
    pub const SCREEN_BUTTON: &str = "pill.screenButton";
    pub const SCREEN_OFF: &str = "app.pill.screenOff";
    pub const SCREEN_FRAMES: &str = "app.pill.screenFrames";
    pub const SCREEN_VIDEO: &str = "app.pill.screenVideo";
    pub const SCREEN_MONITOR: &str = "app.pill.screenMonitor";
    pub const SETTINGS_TITLE: &str = "settings.title";
    pub const FOLDER_MODELS: &str = "settings.model.folder";
    pub const FOLDER_RECORDINGS: &str = "settings.storage.folder";
    pub const TRAY_TOOLTIP: &str = "app.tray.tooltip";
    pub const TRAY_TOOLTIP_RECORDING: &str = "app.tray.tooltipRecording";
    pub const TRAY_SETTINGS: &str = "app.tray.settings";
    pub const TRAY_START: &str = "app.tray.startMeeting";
    pub const TRAY_PAUSE: &str = "app.tray.pauseMeeting";
    pub const TRAY_RESUME: &str = "app.tray.resumeMeeting";
    pub const TRAY_STOP: &str = "app.tray.stopMeeting";
    pub const TRAY_QUIT: &str = "app.tray.quit";
}

/// English and Dutch strings by key. Plural messages keep their `other` form; the app has no counts.
#[derive(Debug, Default)]
pub struct Catalog {
    en: HashMap<String, String>,
    nl: HashMap<String, String>,
}

impl Catalog {
    /// The catalogs built into the binary, the same files the pages load.
    pub fn embedded() -> Catalog {
        Catalog::parse(include_str!("../../../ui/i18n/en.json"), include_str!("../../../ui/i18n/nl.json"))
            .expect("voice/ui/i18n catalogs are valid JSON")
    }
    /// `en` is `{ key: { message, description } }`, `nl` `{ key: message }`; a message may be plural forms.
    fn parse(en: &str, nl: &str) -> Result<Catalog, String> {
        let en: Value = serde_json::from_str(en).map_err(|e| format!("en.json: {e}"))?;
        let nl: Value = serde_json::from_str(nl).map_err(|e| format!("nl.json: {e}"))?;
        let text = |value: &Value| match value {
            Value::String(text) => Some(text.clone()),
            Value::Object(forms) => forms.get("other").and_then(Value::as_str).map(str::to_string),
            _ => None,
        };
        let read = |json: &Value, name: &str, message: fn(&Value) -> Option<&Value>| {
            let entries = json.as_object().ok_or(format!("{name} is not an object"))?;
            Ok::<_, String>(
                entries.iter().filter_map(|(key, entry)| Some((key.clone(), text(message(entry)?)?))).collect(),
            )
        };
        Ok(Catalog {
            en: read(&en, "en.json", |entry| entry.get("message"))?,
            nl: read(&nl, "nl.json", |entry| Some(entry))?,
        })
    }
    /// The string in `locale`, falling back to English.
    pub fn get(&self, locale: Locale, key: &str) -> Option<&str> {
        let local = if locale == Locale::Nl { self.nl.get(key) } else { None };
        local.or_else(|| self.en.get(key)).map(String::as_str)
    }
    /// Like [`Catalog::get`], but never empty: a missing key shows as itself, which a test prevents.
    pub fn text(&self, locale: Locale, key: &str) -> String {
        self.get(locale, key).unwrap_or(key).to_string()
    }
}
