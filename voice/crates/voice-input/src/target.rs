//! Whether the focused window looks like it takes text, as Ownkey's `is_text_input_selected` judged.

/// Only `NotSelected` has an effect, a warning: many apps' text fields can't be detected.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TextTarget {
    /// A caret is showing or a known edit control has focus.
    Selected,
    NotSelected,
    Unknown,
}

const TEXT_INPUT_CLASSES: [&str; 4] = ["Edit", "RichEdit20W", "RICHEDIT50W", "Scintilla"];
/// The taskbar, the desktop (two classes) and the Start menu.
const NON_INPUT_CLASSES: [&str; 4] = ["Shell_TrayWnd", "Progman", "WorkerW", "DV2ControlHost"];

/// Classifies the focused control's window class, `None` when the focus couldn't be read.
pub fn classify(focus_class: Option<&str>, has_caret: bool) -> TextTarget {
    match focus_class {
        None => TextTarget::Unknown,
        Some(class) if has_caret || TEXT_INPUT_CLASSES.contains(&class) => TextTarget::Selected,
        Some(class) if NON_INPUT_CLASSES.contains(&class) => TextTarget::NotSelected,
        Some(_) => TextTarget::Unknown,
    }
}

#[cfg(target_os = "macos")]
const MAC_TEXT_ROLES: [&str; 4] = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"];
/// Finder's desktop and the Dock; Finder's search and rename fields are text roles, which win.
#[cfg(target_os = "macos")]
const MAC_NON_TEXT_BUNDLES: [&str; 2] = ["com.apple.finder", "com.apple.dock"];

/// Classifies macOS' frontmost app by bundle id and the AX role of its focused element.
#[cfg(target_os = "macos")]
pub fn classify_mac(bundle_id: Option<&str>, ax_role: Option<&str>) -> TextTarget {
    match (ax_role, bundle_id) {
        (Some(role), _) if MAC_TEXT_ROLES.contains(&role) => TextTarget::Selected,
        (_, Some(bundle)) if MAC_NON_TEXT_BUNDLES.contains(&bundle) => TextTarget::NotSelected,
        _ => TextTarget::Unknown,
    }
}
