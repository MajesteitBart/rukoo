// Every command in voice/ui/API.md, each with an `allow-<command>` permission for the capabilities.
const COMMANDS: &[&str] = &[
    "pill_snapshot",
    "pill_ack",
    "pill_layout",
    "settings_state",
    "settings_rolling",
    "settings_set",
    "settings_save_provider",
    "settings_save_key",
    "settings_remove_key",
    "settings_list_models",
    "settings_test_diarization",
    "settings_model",
    "settings_choose_folder",
    "settings_open_folder",
    "settings_open_link",
    "settings_clean_preview",
    "settings_check_updates",
    "settings_new_token",
    "settings_import_ownkey",
    "settings_sync_test",
    "settings_sync_save_secret",
    "settings_sync_key",
    "settings_sync_key_copy",
    "settings_sync_restore",
    "settings_protect",
    "settings_close",
];

/// macOS only: Settings' Open buttons for the privacy panes, with capabilities/settings-macos.json.
const MACOS_COMMANDS: &[&str] = &["settings_open_permission"];

/// The recording tray icon's resource id: above the app icon's 32512, which Explorer shows as the exe's.
const TRAY_RECORDING: u16 = 32513;

fn main() {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR");
    let tray_recording = std::path::Path::new(&manifest_dir).join("icons/tray-recording.ico");
    println!("cargo:rerun-if-changed=icons/tray-recording.ico");
    // An .rc string doubles its backslashes and quotes.
    let path = tray_recording.display().to_string().replace('\\', "\\\\").replace('"', "\"\"");
    let commands: &'static [&'static str] = if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        Box::leak([COMMANDS, MACOS_COMMANDS].concat().into_boxed_slice())
    } else {
        COMMANDS
    };
    // The C runtime is linked statically (+crt-static); Tauri's option would import the UCRT again.
    let windows = tauri_build::WindowsAttributes::new()
        .append_rc_content(format!("{TRAY_RECORDING} ICON \"{path}\""))
        .static_vc_runtime(false);
    let attributes = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(commands))
        .windows_attributes(windows);
    tauri_build::try_build(attributes).expect("tauri-build failed");
}
