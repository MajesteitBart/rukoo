//! Each UI command needs registration in Tauri and permission for the calling window.
use std::collections::BTreeSet;

type Names = BTreeSet<String>;

fn between<'a>(source: &'a str, start: &str, end: &str) -> &'a str {
    source.split_once(start).unwrap().1.split_once(end).unwrap().0
}

fn allowed(source: &str) -> Names {
    let json: serde_json::Value = serde_json::from_str(source).unwrap();
    json["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|permission| permission.as_str()?.strip_prefix("allow-").map(|name| name.replace('-', "_")))
        .collect()
}

fn invoked(source: &str) -> Names {
    assert_eq!(source.matches("invoke(").count(), source.matches("invoke('").count(), "a nonliteral command");
    source.split("invoke('").skip(1).map(|call| call.split_once('\'').unwrap().0.to_owned()).collect()
}

#[test]
fn every_command_the_pages_invoke_is_registered_and_allowed() {
    let handler: Names = between(include_str!("../src/commands.rs"), "tauri::generate_handler![", "\n    ]")
        .split(',')
        .map(|entry| entry.rsplit(']').next().unwrap().trim())
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect();
    let mut build = Names::new();
    for list in ["const COMMANDS: &[&str] = &[", "const MACOS_COMMANDS: &[&str] = &["] {
        let entries = between(include_str!("../build.rs"), list, "];");
        build.extend(entries.split('"').skip(1).step_by(2).map(str::to_owned));
    }
    assert_eq!(handler, build, "build permissions and handler registration");
    let mut pages = invoked(include_str!("../../../ui/settings.js"));
    pages.extend(invoked(include_str!("../../../ui/pill.js")));
    assert_eq!(handler, pages, "page calls and handler registration");

    let mut settings = allowed(include_str!("../capabilities/settings.json"));
    settings.extend(allowed(include_str!("../capabilities/settings-macos.json")));
    let pill = allowed(include_str!("../capabilities/pill.json"));
    for command in &handler {
        let window = if command.starts_with("pill_") { &pill } else { &settings };
        assert!(window.contains(command), "missing permission for {command}");
    }
    assert!(settings.is_subset(&handler) && pill.is_subset(&handler), "unregistered allowed command");
}
