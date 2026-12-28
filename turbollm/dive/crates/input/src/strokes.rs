//! The key presses behind text and key combinations.

use dive_core::{Key, KeyCombo, Modifiers};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stroke {
    /// A Windows virtual key number.
    Down(u16),
    Up(u16),
    /// One UTF-16 unit, whatever the keyboard layout.
    Text(u16),
}

pub const CTRL: u16 = 0x11;
pub const SHIFT: u16 = 0x10;
pub const ALT: u16 = 0x12;
pub const WIN: u16 = 0x5B;
const RETURN: u16 = 0x0D;

/// Text as it is, with line breaks as Enter.
pub fn text(text: &str) -> Vec<Stroke> {
    let mut out = Vec::new();
    for c in text.replace("\r\n", "\n").chars() {
        if c == '\n' {
            out.extend([Stroke::Down(RETURN), Stroke::Up(RETURN)]);
        } else {
            out.extend(c.encode_utf16(&mut [0; 2]).iter().map(|u| Stroke::Text(*u)));
        }
    }
    out
}

/// Selects all of a field with one line. Ctrl+A does not in every field.
pub fn select_all() -> Vec<Stroke> {
    let press = |modifiers, key| combo(&KeyCombo { modifiers, key }, |_| None).unwrap_or_default();
    [
        press(Modifiers::NONE, Key::Home),
        press(
            Modifiers {
                shift: true,
                ..Modifiers::NONE
            },
            Key::End,
        ),
    ]
    .concat()
}

/// A combination: modifiers down, the key, modifiers up in reverse. Every
/// key that goes down comes up again. `layout` finds the key and the extra
/// modifiers for a character on the user's keyboard.
pub fn combo(k: &KeyCombo, layout: impl Fn(char) -> Option<(u16, bool)>) -> Option<Vec<Stroke>> {
    let (key, needs_shift) = match k.key {
        Key::Char(c @ ('A'..='Z' | '0'..='9')) => (c as u16, false),
        Key::Char(c) => layout(c)?,
        Key::F(n) => (0x70 + u16::from(n) - 1, false),
        Key::Enter => (RETURN, false),
        Key::Escape => (0x1B, false),
        Key::Tab => (0x09, false),
        Key::Space => (0x20, false),
        Key::Backspace => (0x08, false),
        Key::Delete => (0x2E, false),
        Key::Insert => (0x2D, false),
        Key::Home => (0x24, false),
        Key::End => (0x23, false),
        Key::PageUp => (0x21, false),
        Key::PageDown => (0x22, false),
        Key::Left => (0x25, false),
        Key::Up => (0x26, false),
        Key::Right => (0x27, false),
        Key::Down => (0x28, false),
    };
    let m = &k.modifiers;
    let held: Vec<u16> = [
        (m.ctrl, CTRL),
        (m.alt, ALT),
        (m.shift || needs_shift, SHIFT),
        (m.win, WIN),
    ]
    .into_iter()
    .filter(|h| h.0)
    .map(|h| h.1)
    .collect();
    let mut out: Vec<Stroke> = held.iter().map(|h| Stroke::Down(*h)).collect();
    out.extend([Stroke::Down(key), Stroke::Up(key)]);
    out.extend(held.iter().rev().map(|h| Stroke::Up(*h)));
    Some(out)
}

/// Keys that share a number with the number pad and need a mark to tell
/// them apart.
pub fn is_extended(key: u16) -> bool {
    matches!(key, 0x21..=0x28 | 0x2D | 0x2E | WIN)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Stroke::*;

    fn keys(s: &str) -> Vec<Stroke> {
        combo(&s.parse().unwrap(), |c| (c == '+').then_some((0xBB, true))).unwrap()
    }

    #[test]
    fn whatever_goes_down_comes_up_in_reverse() {
        assert_eq!(
            keys("Ctrl+Shift+S"),
            [
                Down(CTRL),
                Down(SHIFT),
                Down(0x53),
                Up(0x53),
                Up(SHIFT),
                Up(CTRL)
            ]
        );
        assert_eq!(keys("Alt+F4"), [Down(ALT), Down(0x73), Up(0x73), Up(ALT)]);
        assert_eq!(
            keys("Ctrl++"),
            [
                Down(CTRL),
                Down(SHIFT),
                Down(0xBB),
                Up(0xBB),
                Up(SHIFT),
                Up(CTRL)
            ]
        );
        assert_eq!(combo(&"Ctrl+é".parse().unwrap(), |_| None), None);
    }

    #[test]
    fn text_goes_in_unit_by_unit() {
        assert_eq!(
            text("a\r\né"),
            [Text(97), Down(RETURN), Up(RETURN), Text(233)]
        );
        assert_eq!(text("😀").len(), 2);
    }
}
