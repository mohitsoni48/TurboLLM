//! What the assistant can decide to do, and how a target is named.

use crate::redact::Redacted;
use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

/// Which of the three routes resolved a step. Cheapest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// Simple command matched directly against control names. No model call.
    Direct,
    /// A model picked one control from a short lettered list.
    Choice,
    /// A vision model looked at the screen.
    Vision,
}

/// "Show me" only points. "Do it" sends input.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    ShowMe,
    DoIt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

/// A target is either a control from the current observation or a screen point.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind")]
pub enum TargetRef {
    /// `UiElement::id` from the observation this action was decided on.
    Element { id: u32 },
    /// Physical screen pixels, from text recognition or the vision model.
    Point { x: i32, y: i32 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "type")]
pub enum Action {
    Click {
        target: TargetRef,
        button: MouseButton,
        count: u8,
    },
    Type {
        text: Redacted<String>,
        target: Option<TargetRef>,
    },
    Key {
        combo: KeyCombo,
    },
    Scroll {
        direction: Direction,
        amount: i32,
    },
    /// Draws lines with the left button held down, in screen pixels.
    Draw {
        strokes: Vec<Vec<(i32, i32)>>,
    },
    OpenApp {
        name: String,
    },
    /// Opens a page in the user's own browser. The address may hold what the
    /// user is looking for, so it is kept out of logs.
    OpenSite {
        name: String,
        url: Redacted<String>,
    },
    /// Brings an open window to the front, found by its title.
    SwitchWindow {
        title: String,
    },
    /// "Show me": highlight the target and explain. Sends no input.
    Point {
        target: TargetRef,
        note: String,
    },
    Answer {
        text: String,
    },
    AskUser {
        question: String,
    },
    Done,
}

impl Action {
    pub fn click(target: TargetRef) -> Self {
        Action::Click {
            target,
            button: MouseButton::Left,
            count: 1,
        }
    }

    /// True for actions that send mouse or keyboard input to another app.
    pub fn sends_input(&self) -> bool {
        matches!(
            self,
            Action::Click { .. }
                | Action::Type { .. }
                | Action::Key { .. }
                | Action::Scroll { .. }
                | Action::Draw { .. }
                | Action::OpenApp { .. }
                | Action::OpenSite { .. }
                | Action::SwitchWindow { .. }
        )
    }

    /// Short name for logs and history. Never includes typed text.
    pub fn kind(&self) -> &'static str {
        match self {
            Action::Click { .. } => "click",
            Action::Type { .. } => "type",
            Action::Key { .. } => "key",
            Action::Scroll { .. } => "scroll",
            Action::Draw { .. } => "draw",
            Action::OpenApp { .. } => "open_app",
            Action::OpenSite { .. } => "open_site",
            Action::SwitchWindow { .. } => "switch_window",
            Action::Point { .. } => "point",
            Action::Answer { .. } => "answer",
            Action::AskUser { .. } => "ask_user",
            Action::Done => "done",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub struct Modifiers {
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub win: bool,
}

impl Modifiers {
    pub const NONE: Modifiers = Modifiers {
        ctrl: false,
        shift: false,
        alt: false,
        win: false,
    };

    pub fn is_empty(&self) -> bool {
        *self == Self::NONE
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Key {
    /// A letter, digit or punctuation key, stored upper-case.
    Char(char),
    /// F1 to F24.
    F(u8),
    Enter,
    Escape,
    Tab,
    Space,
    Backspace,
    Delete,
    Insert,
    Home,
    End,
    PageUp,
    PageDown,
    Up,
    Down,
    Left,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct KeyCombo {
    #[serde(default)]
    pub modifiers: Modifiers,
    pub key: Key,
}

impl KeyCombo {
    pub fn plain(key: Key) -> Self {
        Self {
            modifiers: Modifiers::NONE,
            key,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("cannot read key combination {input:?}: {reason}")]
pub struct KeyComboParseError {
    pub input: String,
    pub reason: &'static str,
}

impl FromStr for KeyCombo {
    type Err = KeyComboParseError;

    /// Reads forms such as `Ctrl+Shift+S`, `alt + f4`, `Esc`, `Page Down`.
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let err = |reason| KeyComboParseError {
            input: s.to_string(),
            reason,
        };
        let mut modifiers = Modifiers::NONE;
        let mut key = None;
        // "Ctrl++" means Ctrl and the plus key: keep a trailing "+" as the key.
        let trimmed = s.trim();
        let (body, plus_key) = match trimmed.strip_suffix("++") {
            Some(rest) => (rest, true),
            None if trimmed == "+" => ("", true),
            None => (trimmed, false),
        };
        for part in body.split('+').map(str::trim).filter(|p| !p.is_empty()) {
            let lower = part.to_ascii_lowercase().replace([' ', '_', '-'], "");
            match lower.as_str() {
                "ctrl" | "control" => modifiers.ctrl = true,
                "shift" => modifiers.shift = true,
                "alt" => modifiers.alt = true,
                "win" | "windows" | "super" | "meta" | "cmd" => modifiers.win = true,
                other => {
                    if key.is_some() {
                        return Err(err("more than one non-modifier key"));
                    }
                    key = Some(parse_key(other).ok_or_else(|| err("unknown key"))?);
                }
            }
        }
        if plus_key {
            if key.is_some() {
                return Err(err("more than one non-modifier key"));
            }
            key = Some(Key::Char('+'));
        }
        let key = key.ok_or_else(|| err("no key, only modifiers"))?;
        Ok(KeyCombo { modifiers, key })
    }
}

fn parse_key(lower: &str) -> Option<Key> {
    Some(match lower {
        "enter" | "return" => Key::Enter,
        "esc" | "escape" => Key::Escape,
        "tab" => Key::Tab,
        "space" | "spacebar" => Key::Space,
        "backspace" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        "insert" | "ins" => Key::Insert,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" | "pgup" => Key::PageUp,
        "pagedown" | "pgdn" | "pgdown" => Key::PageDown,
        "up" | "uparrow" | "arrowup" => Key::Up,
        "down" | "downarrow" | "arrowdown" => Key::Down,
        "left" | "leftarrow" | "arrowleft" => Key::Left,
        "right" | "rightarrow" | "arrowright" => Key::Right,
        _ => {
            if let Some(n) = lower.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()) {
                if (1..=24).contains(&n) {
                    return Some(Key::F(n));
                }
                return None;
            }
            let mut chars = lower.chars();
            match (chars.next(), chars.next()) {
                (Some(c), None) if !c.is_control() => Key::Char(c.to_ascii_uppercase()),
                _ => return None,
            }
        }
    })
}

impl fmt::Display for KeyCombo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let m = &self.modifiers;
        for (on, name) in [
            (m.ctrl, "Ctrl"),
            (m.alt, "Alt"),
            (m.shift, "Shift"),
            (m.win, "Win"),
        ] {
            if on {
                write!(f, "{name}+")?;
            }
        }
        match self.key {
            Key::Char(c) => write!(f, "{c}"),
            Key::F(n) => write!(f, "F{n}"),
            Key::Enter => f.write_str("Enter"),
            Key::Escape => f.write_str("Esc"),
            Key::Tab => f.write_str("Tab"),
            Key::Space => f.write_str("Space"),
            Key::Backspace => f.write_str("Backspace"),
            Key::Delete => f.write_str("Delete"),
            Key::Insert => f.write_str("Insert"),
            Key::Home => f.write_str("Home"),
            Key::End => f.write_str("End"),
            Key::PageUp => f.write_str("Page Up"),
            Key::PageDown => f.write_str("Page Down"),
            Key::Up => f.write_str("Up"),
            Key::Down => f.write_str("Down"),
            Key::Left => f.write_str("Left"),
            Key::Right => f.write_str("Right"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_combinations() {
        let c: KeyCombo = "Ctrl+Shift+S".parse().unwrap();
        assert!(c.modifiers.ctrl && c.modifiers.shift && !c.modifiers.alt);
        assert_eq!(c.key, Key::Char('S'));
        assert_eq!("alt + f4".parse::<KeyCombo>().unwrap().key, Key::F(4));
        assert_eq!(
            "Esc".parse::<KeyCombo>().unwrap(),
            KeyCombo::plain(Key::Escape)
        );
        assert_eq!("Page Down".parse::<KeyCombo>().unwrap().key, Key::PageDown);
        assert!("win+d".parse::<KeyCombo>().unwrap().modifiers.win);
    }

    #[test]
    fn plus_key_is_reachable() {
        let c: KeyCombo = "Ctrl++".parse().unwrap();
        assert!(c.modifiers.ctrl);
        assert_eq!(c.key, Key::Char('+'));
        assert_eq!("+".parse::<KeyCombo>().unwrap().key, Key::Char('+'));
    }

    #[test]
    fn rejects_nonsense() {
        assert!("Ctrl+Shift".parse::<KeyCombo>().is_err());
        assert!("Ctrl+A+B".parse::<KeyCombo>().is_err());
        assert!("F99".parse::<KeyCombo>().is_err());
        assert!("banana".parse::<KeyCombo>().is_err());
        assert!("".parse::<KeyCombo>().is_err());
    }

    #[test]
    fn display_round_trips() {
        for text in [
            "Ctrl+Shift+S",
            "Alt+F4",
            "Esc",
            "Ctrl+Alt+Delete",
            "Win+D",
            "Page Up",
        ] {
            let combo: KeyCombo = text.parse().unwrap();
            assert_eq!(combo.to_string(), text);
            assert_eq!(combo.to_string().parse::<KeyCombo>().unwrap(), combo);
        }
    }

    #[test]
    fn typed_text_stays_out_of_serialized_actions() {
        let action = Action::Type {
            text: Redacted::new("my secret".into()),
            target: None,
        };
        let json = serde_json::to_string(&action).unwrap();
        assert!(!json.contains("secret"), "{json}");
        assert!(json.contains(r#""type":"type""#));
        assert!(!format!("{action:?}").contains("secret"));
    }

    #[test]
    fn only_input_actions_report_sending_input() {
        let t = TargetRef::Element { id: 1 };
        assert!(Action::click(t).sends_input());
        assert!(
            !Action::Point {
                target: t,
                note: String::new()
            }
            .sends_input()
        );
        assert!(
            !Action::Answer {
                text: String::new()
            }
            .sends_input()
        );
        assert!(
            !Action::AskUser {
                question: String::new()
            }
            .sends_input()
        );
        assert!(!Action::Done.sends_input());
    }
}
