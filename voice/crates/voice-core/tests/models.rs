//! The runtime must load the same Nemotron model both installers fetch.
#[path = "../../voice-speakers/tests/common/model_pin.rs"]
mod model_pin;
use voice_core::local::ModelSpec;

#[test]
fn the_asset_scripts_pin_the_same_nemotron() {
    let model = ModelSpec::nemotron();
    let file = &model.files[0];
    for [url, size, hash] in model_pin::installers() {
        assert_eq!(Some(url), file.url.as_deref());
        assert_eq!(size.parse::<u64>().unwrap(), file.size);
        assert!(hash.eq_ignore_ascii_case(&file.sha256));
    }
}
