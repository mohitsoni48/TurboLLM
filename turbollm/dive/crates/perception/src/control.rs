//! From UI Automation's description of a control to [`UiElement`].

use dive_core::{PatternFlags, Rect, Role, UiElement};

/// One control exactly as UI Automation reported it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RawControl {
    /// The control type number, 50000 (button) to 50040.
    pub control_type: i32,
    pub name: String,
    pub bounds: Rect,
    pub enabled: bool,
    pub is_password: bool,
    /// Off = 0, on = 1, mixed = 2; `None` when it cannot be toggled.
    pub toggle: Option<i32>,
    /// Whether it is the selected one; `None` when it cannot be selected.
    pub selected: Option<bool>,
    pub value: Option<String>,
    pub can_invoke: bool,
    pub can_expand: bool,
}

pub fn role_of(control_type: i32, can_toggle: bool) -> Role {
    match control_type {
        // Windows describes its on/off switches as buttons that toggle.
        50000 if can_toggle => Role::Switch,
        50000 | 50031 => Role::Button, // button, split button
        50002 => Role::CheckBox,
        50003 => Role::ComboBox,
        50004 => Role::Edit,
        50005 => Role::Link,
        50006 => Role::Image,
        50007 | 50029 => Role::ListItem, // list item, data item
        50008 | 50028 => Role::List,     // list, data grid
        50009 | 50010 => Role::Menu,     // menu, menu bar
        50011 => Role::MenuItem,
        50013 => Role::RadioButton,
        50015 | 50016 => Role::Slider, // slider, spinner
        50018 => Role::Tab,
        50019 => Role::TabItem,
        50020 => Role::Text,
        50021 => Role::ToolBar,
        50023 => Role::Tree,
        50024 => Role::TreeItem,
        50026 => Role::Group,
        50030 => Role::Document,
        50032 => Role::Window,
        50033 => Role::Pane,
        _ => Role::Other,
    }
}

/// `None` for a control with no size: it is not on the screen.
pub fn element(raw: RawControl, id: u32) -> Option<UiElement> {
    if raw.bounds.is_empty() {
        return None;
    }
    let role = role_of(raw.control_type, raw.toggle.is_some());
    let mut patterns = PatternFlags::NONE;
    for (has, flag) in [
        (raw.can_invoke, PatternFlags::INVOKE),
        (raw.toggle.is_some(), PatternFlags::TOGGLE),
        (raw.selected.is_some(), PatternFlags::SELECTION_ITEM),
        (raw.value.is_some(), PatternFlags::VALUE),
        (raw.can_expand, PatternFlags::EXPAND_COLLAPSE),
    ] {
        if has {
            patterns |= flag;
        }
    }
    let word = |on: bool, yes: &str, no: &str| Some(if on { yes } else { no }.to_string());
    let value = if raw.is_password {
        None
    } else {
        match (role, raw.toggle, raw.selected) {
            (Role::CheckBox, Some(2), _) => Some("partly checked".to_string()),
            (Role::CheckBox, Some(t), _) => word(t == 1, "checked", "not checked"),
            (_, Some(t), _) => word(t == 1, "on", "off"),
            (Role::RadioButton | Role::TabItem | Role::ListItem | Role::TreeItem, _, Some(s)) => {
                word(s, "selected", "not selected")
            }
            _ => raw.value.filter(|v| !v.is_empty()),
        }
    };
    Some(UiElement {
        id,
        role,
        name: raw.name,
        value,
        bounds: raw.bounds,
        enabled: raw.enabled,
        is_password: raw.is_password,
        patterns,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(control_type: i32) -> RawControl {
        RawControl {
            control_type,
            name: "x".into(),
            bounds: Rect::new(1, 2, 30, 20),
            enabled: true,
            ..RawControl::default()
        }
    }

    #[test]
    fn a_button_that_toggles_is_a_switch() {
        let on = element(
            RawControl {
                toggle: Some(1),
                ..raw(50000)
            },
            3,
        )
        .unwrap();
        assert_eq!(
            (on.id, on.role, on.value.as_deref()),
            (3, Role::Switch, Some("on"))
        );
        assert!(on.patterns.contains(PatternFlags::TOGGLE));
        assert_eq!(element(raw(50000), 0).unwrap().role, Role::Button);
    }

    #[test]
    fn states_use_the_same_words_as_the_practice_window() {
        let value = |r: RawControl| element(r, 0).unwrap().value;
        assert_eq!(
            value(RawControl {
                toggle: Some(0),
                ..raw(50002)
            })
            .as_deref(),
            Some("not checked")
        );
        assert_eq!(
            value(RawControl {
                toggle: Some(2),
                ..raw(50002)
            })
            .as_deref(),
            Some("partly checked")
        );
        assert_eq!(
            value(RawControl {
                selected: Some(true),
                ..raw(50019)
            })
            .as_deref(),
            Some("selected")
        );
        assert_eq!(
            value(RawControl {
                selected: Some(false),
                ..raw(50013)
            })
            .as_deref(),
            Some("not selected")
        );
        assert_eq!(
            value(RawControl {
                value: Some("hello".into()),
                ..raw(50004)
            })
            .as_deref(),
            Some("hello")
        );
        assert_eq!(
            value(RawControl {
                value: Some(String::new()),
                ..raw(50004)
            }),
            None
        );
    }

    #[test]
    fn a_password_never_leaves_the_reader() {
        let e = element(
            RawControl {
                is_password: true,
                value: Some("hunter2".into()),
                ..raw(50004)
            },
            0,
        )
        .unwrap();
        assert!(e.is_password && e.value.is_none());
        assert!(
            e.patterns.contains(PatternFlags::VALUE),
            "it can still be typed into"
        );
    }

    #[test]
    fn controls_without_a_size_are_dropped() {
        assert!(
            element(
                RawControl {
                    bounds: Rect::new(5, 5, 0, 0),
                    ..raw(50000)
                },
                0
            )
            .is_none()
        );
    }

    #[test]
    fn unknown_types_are_other_and_not_clickable() {
        assert_eq!(role_of(50040, false), Role::Other);
        assert!(!role_of(12, false).is_actionable());
    }
}
