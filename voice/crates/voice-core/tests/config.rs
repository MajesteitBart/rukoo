//! Loading a damaged settings file preserves its exact bytes.
mod support;
use support::TempDir;
use voice_core::config::{Config, ConfigError};

#[test]
fn a_damaged_file_is_kept_aside() {
    let dir = TempDir::new("config-damaged");
    std::fs::write(dir.join("config.json"), b"{\"audio_api_key\": \"sk-keep\", broken").unwrap();
    let error = Config::load_as(dir.path(), false).unwrap_err();
    let ConfigError::Damaged { kept_at } = error else {
        panic!("expected Damaged, got {error:?}");
    };
    assert_eq!(std::fs::read(&kept_at).unwrap(), b"{\"audio_api_key\": \"sk-keep\", broken");
    assert!(!dir.join("config.json").exists());
    assert_eq!(Config::load_as(dir.path(), false).unwrap(), Config::defaults(false));
}
