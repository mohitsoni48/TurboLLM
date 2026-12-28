//! Which way an action goes in.

use dive_core::{Action, MouseButton, PatternFlags, Role, TargetRef, UiElement};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Way {
    // Told directly.
    Toggle,
    Select,
    Invoke,
    /// Opens a closed list or menu, and closes an open one.
    Expand,
    SetValue,
    Focus,
    // Mouse and keyboard.
    Mouse,
    /// Puts the keyboard on the control, then types.
    FocusAndType,
    ClickAndType,
    /// The same, in place of what is there.
    FocusAndReplace,
    Keys,
    Wheel,
    /// Moves the mouse with its left button down.
    Pen,
}

/// The ways to try, in order. Empty for actions that send nothing.
pub fn ways(action: &Action, on: Option<&UiElement>) -> Vec<Way> {
    let can = |p| on.is_some_and(|e| e.patterns.contains(p));
    match action {
        Action::Click {
            button: MouseButton::Left,
            count: 1,
            ..
        } => {
            let mut ways = Vec::new();
            if on.is_some_and(|e| matches!(e.role, Role::Edit | Role::Document)) {
                ways.push(Way::Focus);
            } else {
                for (pattern, way) in [
                    (PatternFlags::TOGGLE, Way::Toggle),
                    (PatternFlags::SELECTION_ITEM, Way::Select),
                    (PatternFlags::INVOKE, Way::Invoke),
                    (PatternFlags::EXPAND_COLLAPSE, Way::Expand),
                ] {
                    if can(pattern) {
                        ways.push(way);
                        break;
                    }
                }
            }
            ways.push(Way::Mouse);
            ways
        }
        Action::Click { .. } => vec![Way::Mouse],
        // An address is never added to. Setting its value would not go there.
        Action::Type {
            target: Some(_), ..
        } if on.is_some_and(UiElement::is_address_bar) => vec![Way::FocusAndReplace],
        // Setting the value replaces what is there, so only an empty field.
        Action::Type {
            target: Some(_), ..
        } if can(PatternFlags::VALUE)
            && on.is_some_and(|e| e.value.is_none() && !e.is_password) =>
        {
            vec![Way::SetValue, Way::FocusAndType]
        }
        // A place in the picture: click there, then type.
        Action::Type {
            target: Some(TargetRef::Point { .. }),
            ..
        } => vec![Way::ClickAndType],
        Action::Type {
            target: Some(_), ..
        } => vec![Way::FocusAndType],
        Action::Type { target: None, .. } | Action::Key { .. } => vec![Way::Keys],
        Action::Scroll { .. } => vec![Way::Wheel],
        Action::Draw { .. } => vec![Way::Pen],
        // These are not about a control; see `dispatch::open_program` and on.
        Action::OpenApp { .. } | Action::OpenSite { .. } | Action::SwitchWindow { .. } => vec![],
        Action::Point { .. } | Action::Answer { .. } | Action::AskUser { .. } | Action::Done => {
            vec![]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_core::{Rect, Redacted, TargetRef};

    fn el(role: Role, patterns: PatternFlags, value: Option<&str>) -> UiElement {
        UiElement {
            id: 1,
            role,
            name: "x".into(),
            value: value.map(Into::into),
            bounds: Rect::new(0, 0, 9, 9),
            enabled: true,
            is_password: false,
            patterns,
        }
    }

    const T: TargetRef = TargetRef::Element { id: 1 };

    #[test]
    fn a_control_is_told_directly_when_it_can_be() {
        let click = Action::click(T);
        let ways_of = |r, p| ways(&click, Some(&el(r, p, None)));
        assert_eq!(
            ways_of(Role::Switch, PatternFlags::TOGGLE | PatternFlags::INVOKE),
            [Way::Toggle, Way::Mouse]
        );
        assert_eq!(
            ways_of(Role::TabItem, PatternFlags::SELECTION_ITEM),
            [Way::Select, Way::Mouse]
        );
        assert_eq!(
            ways_of(Role::Button, PatternFlags::INVOKE),
            [Way::Invoke, Way::Mouse]
        );
        assert_eq!(
            ways_of(
                Role::ComboBox,
                PatternFlags::EXPAND_COLLAPSE | PatternFlags::VALUE
            ),
            [Way::Expand, Way::Mouse]
        );
        assert_eq!(
            ways_of(Role::Edit, PatternFlags::VALUE),
            [Way::Focus, Way::Mouse]
        );
        assert_eq!(ways_of(Role::Button, PatternFlags::NONE), [Way::Mouse]);
    }

    #[test]
    fn double_and_right_clicks_need_the_mouse() {
        let e = el(Role::ListItem, PatternFlags::SELECTION_ITEM, None);
        assert_eq!(
            ways(
                &Action::Click {
                    target: T,
                    button: MouseButton::Left,
                    count: 2
                },
                Some(&e)
            ),
            [Way::Mouse]
        );
        assert_eq!(
            ways(
                &Action::Click {
                    target: T,
                    button: MouseButton::Right,
                    count: 1
                },
                Some(&e)
            ),
            [Way::Mouse]
        );
    }

    #[test]
    fn typing_never_wipes_what_is_there_and_passwords_are_typed() {
        let text = Action::Type {
            text: Redacted::new("a".into()),
            target: Some(T),
        };
        assert_eq!(
            ways(&text, Some(&el(Role::Edit, PatternFlags::VALUE, None))),
            [Way::SetValue, Way::FocusAndType]
        );
        assert_eq!(
            ways(
                &text,
                Some(&el(Role::Edit, PatternFlags::VALUE, Some("old")))
            ),
            [Way::FocusAndType]
        );
        let secret = UiElement {
            is_password: true,
            ..el(Role::Edit, PatternFlags::VALUE, None)
        };
        assert_eq!(ways(&text, Some(&secret)), [Way::FocusAndType]);
        assert_eq!(
            ways(
                &Action::Type {
                    text: Redacted::new("a".into()),
                    target: None
                },
                None
            ),
            [Way::Keys]
        );
        let address = UiElement {
            name: "Address and search bar".into(),
            ..el(Role::Edit, PatternFlags::VALUE, Some("https://example.com"))
        };
        assert_eq!(
            ways(&text, Some(&address)),
            [Way::FocusAndReplace],
            "an address is replaced as a whole"
        );
        let place = Some(TargetRef::Point { x: 5, y: 5 });
        assert_eq!(
            ways(
                &Action::Type {
                    text: Redacted::new("a".into()),
                    target: place
                },
                None
            ),
            [Way::ClickAndType]
        );
        assert_eq!(
            ways(&Action::click(TargetRef::Point { x: 5, y: 5 }), None),
            [Way::Mouse]
        );
    }

    #[test]
    fn pointing_and_talking_send_nothing() {
        for a in [
            Action::Point {
                target: T,
                note: String::new(),
            },
            Action::Answer {
                text: String::new(),
            },
            Action::AskUser {
                question: String::new(),
            },
            Action::Done,
        ] {
            assert!(ways(&a, None).is_empty());
        }
    }
}
