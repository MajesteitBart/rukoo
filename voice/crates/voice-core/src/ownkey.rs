//! Read-only import of Ownkey for Windows' settings. Ownkey's `config.json` holds the user's API keys
//! and Ownkey keeps running next to Voice, so the file is only ever opened for reading. The import
//! applies Ownkey's own load-time migrations and reports what it took over without ever showing a key.

use std::path::{Path, PathBuf};
use std::{fmt, fs, io};

use serde::Serialize;
use serde_json::{json, Value};

use crate::config::{Config, Consent, ConsentMode, SAME_AS_DICTATION};
use crate::consent::ConsentState;
use crate::fsutil;
use crate::providers::provider_label;

#[derive(Debug)]
pub enum ImportError {
    NotFound(PathBuf),
    Invalid(PathBuf),
    Io(io::Error),
}

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ImportError::NotFound(path) => write!(f, "Ownkey's settings weren't found at {}.", path.display()),
            ImportError::Invalid(path) => write!(f, "Ownkey's settings at {} aren't valid JSON.", path.display()),
            ImportError::Io(error) => write!(f, "Couldn't read Ownkey's settings: {error}"),
        }
    }
}

impl std::error::Error for ImportError {}

/// One row of "What Voice took over" on the import page. `text` never contains a key.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ReportItem {
    /// A stable id for the row, such as "dictionary" or "audio_key".
    pub key: &'static str,
    pub imported: bool,
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct ImportReport {
    pub source: String,
    pub items: Vec<ReportItem>,
}

impl ImportReport {
    fn add(&mut self, key: &'static str, imported: bool, text: impl Into<String>) {
        self.items.push(ReportItem { key, imported, text: text.into() });
    }

    pub fn item(&self, key: &str) -> Option<&ReportItem> {
        self.items.iter().find(|item| item.key == key)
    }
}

/// Ownkey's settings, read and migrated, ready to apply to a Voice config.
pub struct ImportResult {
    source: PathBuf,
    settings: Config,
    live_transcription_allowed: bool,
    sample_rate: Option<u64>,
}

impl fmt::Debug for ImportResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ImportResult").field("source", &self.source).field("settings", &self.settings).finish()
    }
}

/// Reads Ownkey's settings at `path` without writing anything.
pub fn import(path: &Path) -> Result<ImportResult, ImportError> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(ImportError::NotFound(path.to_path_buf())),
        Err(error) => return Err(ImportError::Io(error)),
    };
    let Ok(Value::Object(mut raw)) = serde_json::from_slice::<Value>(&bytes) else {
        return Err(ImportError::Invalid(path.to_path_buf()));
    };
    let live_transcription_allowed =
        raw.get("meetings_live_transcription_policy").and_then(Value::as_str) == Some("allow");
    let sample_rate = raw.get("sample_rate").and_then(Value::as_u64);
    // Ownkey's meetings followed the dictation provider unless the user chose otherwise.
    raw.entry("meetings_audio_provider").or_insert_with(|| json!(SAME_AS_DICTATION));
    // Hotkeys are read with installed defaults; apply() decides whether they are used.
    let settings = Config::from_value(&Value::Object(raw), false);
    Ok(ImportResult { source: path.to_path_buf(), settings, live_transcription_allowed, sample_rate })
}

fn on_off(flag: bool) -> &'static str {
    if flag {
        "on"
    } else {
        "off"
    }
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

impl ImportResult {
    pub fn source(&self) -> &Path {
        &self.source
    }

    /// Ownkey's settings as Ownkey would load them, with Voice's defaults for everything else.
    pub fn settings(&self) -> &Config {
        &self.settings
    }

    /// Replaces Voice's settings with Ownkey's. Voice-only settings (theme, language, pill, updates,
    /// screen recording) stay. In development the hotkeys stay F13 and F14, so a dev copy never
    /// answers the installed Ownkey's keys.
    pub fn apply(&self, cfg: &mut Config, dev_mode: bool) -> ImportReport {
        let ownkey = &self.settings;
        let mut report = ImportReport { source: self.source.display().to_string(), items: Vec::new() };
        macro_rules! take {
            ($($field:ident),+) => { $(cfg.$field.clone_from(&ownkey.$field);)+ };
        }
        if dev_mode {
            report.add("hotkeys", false, "Keys: in development, Voice keeps F13 and F14.");
        } else {
            take!(hotkey, rewrite_hotkey);
            let keys = format!("Dictation key {}, rewrite key {}", ownkey.hotkey, ownkey.rewrite_hotkey);
            report.add("hotkeys", true, keys);
        }
        if cfg.meetings_stop_key == cfg.hotkey || cfg.meetings_stop_key == cfg.rewrite_hotkey {
            cfg.meetings_stop_key = "off".into();
        }
        take!(paste_mode, ready_chime);
        let dictation = format!("Paste mode {}, ready chime {}", on_off(ownkey.paste_mode), on_off(ownkey.ready_chime));
        report.add("dictation", true, dictation);
        take!(audio_provider, audio_api_key, audio_endpoint, audio_model, language, local_model_directory);
        cfg.audio_provider_chosen = true; // Ownkey's dictation provider was the user's choice
        take!(local_model_idle_timeout_minutes);
        let audio = provider_label(&ownkey.audio_provider);
        let transcription = format!("{audio}, model {}, language {}", ownkey.audio_model, ownkey.language);
        report.add("transcription", true, transcription);
        if !ownkey.audio_api_key.trim().is_empty() {
            report.add("audio_key", true, format!("{audio} key imported"));
        }
        if !ownkey.local_model_directory.is_empty() {
            report.add("model_folder", true, format!("Model folder {}", ownkey.local_model_directory));
        }
        take!(vocabulary, corrections);
        let words = plural(ownkey.vocabulary.len(), "word", "words");
        let corrections = plural(ownkey.corrections.len(), "correction", "corrections");
        report.add("dictionary", true, format!("{words}, {corrections}"));
        take!(remove_fillers, filler_languages, custom_fillers);
        let languages = match ownkey.filler_languages.join(", ") {
            languages if languages.is_empty() => "no languages".to_string(),
            languages => languages,
        };
        report.add("fillers", true, format!("Filler words {}: {languages}", on_off(ownkey.remove_fillers)));
        take!(rewrite_provider, rewrite_api_key, rewrite_endpoint, rewrite_model, auto_rewrite, rewrite_tone);
        take!(rewrite_formatting, rewrite_custom_instructions);
        let rewrite = provider_label(&ownkey.rewrite_provider);
        let auto = on_off(ownkey.auto_rewrite);
        report.add("rewriting", true, format!("{rewrite}, model {}, auto-rewrite {auto}", ownkey.rewrite_model));
        if !ownkey.rewrite_api_key.trim().is_empty() {
            report.add("rewrite_key", true, format!("{rewrite} key imported"));
        }
        take!(meetings_audio_provider, meetings_audio_api_key, meetings_audio_endpoint, meetings_audio_model);
        take!(meetings_retention, meetings_auto_speakers);
        // Voice has no "same as dictation" (voice/ui/API.md): it becomes the provider it pointed at.
        cfg.resolve_same_meeting_provider();
        // One key per provider: Ownkey's replace Voice's for the providers Ownkey has one for, as the import
        // replaces every other setting. A key entered in Voice for another provider stays, and a feature on
        // that provider's own host gets it.
        cfg.api_keys.extend(ownkey.api_keys.iter().map(|(provider, key)| (provider.clone(), key.clone())));
        cfg.share_keys();
        let meeting = provider_label(&cfg.meetings_audio_provider);
        let keep = ownkey.meetings_retention.label().to_lowercase();
        report.add("meetings", true, format!("Meeting transcription {meeting}, keep audio {keep}"));
        if ownkey.meetings_audio_provider != SAME_AS_DICTATION && !ownkey.meetings_audio_api_key.trim().is_empty() {
            let provider = provider_label(&ownkey.meetings_audio_provider);
            report.add("meetings_key", true, format!("{provider} key for meetings imported"));
        }
        // Decision 10: Ownkey's "don't ask again" for live transcription is the only answer that
        // means the same as Voice's consent, so only that one carries over.
        if let ConsentState::Required { provider, label, host, mode } = cfg.meeting_consent() {
            // Ownkey sent recorded windows, so its answer never covers streaming: a realtime
            // meeting model asks in Settings.
            if self.live_transcription_allowed && mode == ConsentMode::Windows {
                cfg.meetings_transcription_consent =
                    Some(Consent { provider, host: host.clone(), mode: ConsentMode::Windows });
                report.add("consent", true, format!("Meeting audio may go to {label} at {host}, as Ownkey allowed"));
            } else {
                report.add("consent", false, format!("Sending meeting audio to {label}: Voice asks in Settings first"));
            }
        }
        report.add(
            "summaries",
            false,
            "Summaries and remote analysis: Rukoo's agent writes meeting notes now, so Voice sends no meeting text to a rewrite provider",
        );
        if let Some(rate) = self.sample_rate.filter(|rate| *rate != 16_000) {
            report.add("sample_rate", false, format!("Sample rate {rate} Hz: Voice always records at 16 kHz"));
        }
        cfg.ownkey_imported_at = Some(fsutil::now_ms());
        report
    }
}
