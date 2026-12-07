//! The macOS privacy permissions Voice needs, from preflight calls that never ask (an ad-hoc signed
//! update is a new app to TCC). Elsewhere every permission is `None`, so Settings shows no rows.

use serde_json::{Map, Value};

/// A permission Voice needs, named as Settings lists it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Permission {
    Microphone,
    /// The other side of a meeting, through a Core Audio process tap.
    SystemAudio,
    InputMonitoring,
    Accessibility,
    ScreenRecording,
}

impl Permission {
    /// Every permission in Settings' order, with its id in `SettingsState.permissions` (voice/ui/API.md).
    pub const ALL: [(Permission, &'static str); 5] = [
        (Permission::Microphone, "microphone"),
        (Permission::SystemAudio, "systemAudio"),
        (Permission::InputMonitoring, "inputMonitoring"),
        (Permission::Accessibility, "accessibility"),
        (Permission::ScreenRecording, "screenRecording"),
    ];
}

/// What the preflight calls say about a permission.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PermissionState {
    Granted,
    /// Switched off, or never asked and off; the Settings row says what to do.
    Denied,
    /// macOS hasn't asked yet, so there is nothing to fix.
    NotAsked,
    /// No way to tell on this system, such as System Audio Recording before a tap can be checked.
    Unknown,
}

impl PermissionState {
    /// The value in `SettingsState.permissions`.
    pub fn as_str(self) -> &'static str {
        match self {
            PermissionState::Granted => "granted",
            PermissionState::Denied => "denied",
            PermissionState::NotAsked => "notAsked",
            PermissionState::Unknown => "unknown",
        }
    }
}

/// What the engine reads about the system's permissions.
pub trait Permissions: Send + Sync {
    /// `None` where the platform has no such permission.
    fn state(&self, permission: Permission) -> Option<PermissionState>;
    /// Shows macOS's own dialog for a permission that can be asked for; opens no pane. Voice asks once a run.
    fn request(&self, _permission: Permission) {}
}

/// `SettingsState.permissions`, with `unknown` where the service can't tell; `None` on other platforms.
pub fn view(permissions: &dyn Permissions) -> Option<Value> {
    view_learning(permissions, None)
}

/// [`view`], with System Audio Recording learned from the last meeting's call track where unknown.
pub fn view_learning(permissions: &dyn Permissions, system_audio: Option<PermissionState>) -> Option<Value> {
    let states: Vec<(&str, Option<PermissionState>)> = Permission::ALL
        .iter()
        .map(|&(permission, id)| match (permissions.state(permission), system_audio) {
            (Some(PermissionState::Unknown), Some(learned)) if permission == Permission::SystemAudio => {
                (id, Some(learned))
            }
            (state, _) => (id, state),
        })
        .collect();
    if states.iter().all(|(_, state)| state.is_none()) {
        return None;
    }
    let map: Map<String, Value> = states
        .into_iter()
        .map(|(id, state)| (id.into(), Value::String(state.unwrap_or(PermissionState::Unknown).as_str().into())))
        .collect();
    Some(Value::Object(map))
}

/// The computer's own permissions.
pub struct SystemPermissions;

#[cfg(target_os = "macos")]
impl Permissions for SystemPermissions {
    fn state(&self, permission: Permission) -> Option<PermissionState> {
        use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio};
        use objc2_core_graphics::CGPreflightScreenCaptureAccess;
        use objc2_io_kit::{IOHIDCheckAccess, IOHIDRequestType};

        Some(match permission {
            // Never prompts; a missing framework constant reads unknown, as a Settings read must not panic.
            Permission::Microphone => {
                let media_type = unsafe { AVMediaTypeAudio };
                media_type.map_or(PermissionState::Unknown, |media_type| {
                    let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(media_type) };
                    microphone_state(status.0)
                })
            }
            // No public preflight exists for a process tap's System Audio Recording grant.
            Permission::SystemAudio => PermissionState::Unknown,
            Permission::InputMonitoring => input_monitoring_state(IOHIDCheckAccess(IOHIDRequestType::ListenEvent).0),
            Permission::Accessibility => preflight_state(voice_input::accessibility_trusted()),
            Permission::ScreenRecording => preflight_state(CGPreflightScreenCaptureAccess()),
        })
    }

    /// Only Accessibility has a dialog of its own; the others ask on first use or from their row.
    fn request(&self, permission: Permission) {
        if permission == Permission::Accessibility {
            voice_input::prompt_accessibility();
        }
    }
}

#[cfg(not(target_os = "macos"))]
impl Permissions for SystemPermissions {
    fn state(&self, _permission: Permission) -> Option<PermissionState> {
        None
    }
}

/// `AVAuthorizationStatus`: 0 not determined, 1 restricted, 2 denied, 3 authorized.
pub fn microphone_state(status: isize) -> PermissionState {
    match status {
        3 => PermissionState::Granted,
        0 => PermissionState::NotAsked,
        // Restricted by policy or denied by the user: either way the switch is off.
        _ => PermissionState::Denied,
    }
}

/// `IOHIDAccessType`: 0 granted, 1 denied, 2 unknown, which means not asked yet; anything newer is unknown.
pub fn input_monitoring_state(access: u32) -> PermissionState {
    match access {
        0 => PermissionState::Granted,
        1 => PermissionState::Denied,
        2 => PermissionState::NotAsked,
        _ => PermissionState::Unknown,
    }
}

/// `CGPreflightScreenCaptureAccess` and `AXIsProcessTrusted` only say allowed or not; never asked reads denied.
pub fn preflight_state(allowed: bool) -> PermissionState {
    if allowed {
        PermissionState::Granted
    } else {
        PermissionState::Denied
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use PermissionState::{Denied, Granted, NotAsked, Unknown};

    struct States(Vec<(Permission, PermissionState)>);
    impl Permissions for States {
        fn state(&self, permission: Permission) -> Option<PermissionState> {
            self.0.iter().find(|(kind, _)| *kind == permission).map(|(_, state)| *state)
        }
    }

    #[test]
    fn native_permissions_distinguish_unknown_unasked_and_denied() {
        assert_eq!([0, 1, 2, 3, 9].map(microphone_state), [NotAsked, Denied, Denied, Granted, Denied]);
        assert_eq!([0, 1, 2, 9].map(input_monitoring_state), [Granted, Denied, NotAsked, Unknown]);
        assert_eq!([false, true].map(preflight_state), [Denied, Granted]);
    }

    #[test]
    fn settings_reports_unknown_permissions_and_learns_system_audio_from_the_last_meeting() {
        let mac = States(vec![
            (Permission::SystemAudio, Unknown),
            (Permission::Microphone, Granted),
            (Permission::InputMonitoring, NotAsked),
            (Permission::Accessibility, Denied),
            (Permission::ScreenRecording, Granted),
        ]);
        assert_eq!(
            view(&mac),
            Some(serde_json::json!({
                "microphone": "granted", "systemAudio": "unknown", "inputMonitoring": "notAsked",
                "accessibility": "denied", "screenRecording": "granted"
            }))
        );
        for state in [Granted, Denied] {
            let learned = view_learning(&mac, Some(state)).unwrap();
            assert_eq!(learned["systemAudio"], state.as_str());
            assert_eq!(learned["microphone"], "granted");
        }
        let unsupported = States(vec![]);
        assert!(view(&unsupported).is_none());
        assert!(view_learning(&unsupported, Some(Denied)).is_none());
    }
}
