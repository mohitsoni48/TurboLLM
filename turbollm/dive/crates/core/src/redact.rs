//! A wrapper for text that must never reach a log.
//!
//! Typed text and anything read near a password field travels through the
//! app inside `Redacted`. `Debug`, `Display` and `Serialize` only ever show
//! what kind of text it is and how long it is. The real value is reachable
//! through [`Redacted::expose`] alone, which makes every use easy to audit.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::fmt;

#[derive(Clone, PartialEq, Eq, Default)]
pub struct Redacted<T>(T);

impl<T> Redacted<T> {
    pub fn new(value: T) -> Self {
        Self(value)
    }

    /// The real value. Call sites are the full list of places typed text can go.
    pub fn expose(&self) -> &T {
        &self.0
    }

    pub fn into_inner(self) -> T {
        self.0
    }
}

impl<T> From<T> for Redacted<T> {
    fn from(value: T) -> Self {
        Self(value)
    }
}

/// What a log may say about a piece of text: its kind and its length.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextKind {
    Empty,
    Digits,
    Letters,
    Mixed,
}

pub fn text_kind(s: &str) -> TextKind {
    if s.is_empty() {
        TextKind::Empty
    } else if s.chars().all(|c| c.is_ascii_digit()) {
        TextKind::Digits
    } else if s.chars().all(|c| c.is_alphabetic() || c.is_whitespace()) {
        TextKind::Letters
    } else {
        TextKind::Mixed
    }
}

impl Redacted<String> {
    pub fn len_chars(&self) -> usize {
        self.0.chars().count()
    }

    pub fn kind(&self) -> TextKind {
        text_kind(&self.0)
    }
}

impl fmt::Debug for Redacted<String> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "<redacted {:?}, {} chars>",
            self.kind(),
            self.len_chars()
        )
    }
}

impl fmt::Display for Redacted<String> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(self, f)
    }
}

/// Serializes as `{"redacted": true, "kind": .., "chars": ..}`. The text is never written.
impl Serialize for Redacted<String> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("Redacted", 3)?;
        s.serialize_field("redacted", &true)?;
        s.serialize_field("kind", &self.kind())?;
        s.serialize_field("chars", &self.len_chars())?;
        s.end()
    }
}

/// Accepts a plain string, which is how typed text arrives from the command bar.
impl<'de> Deserialize<'de> for Redacted<String> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(Redacted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_and_display_never_show_the_text() {
        let secret = Redacted::new("hunter2 is my password".to_string());
        let shown = format!("{secret:?} {secret}");
        assert!(!shown.contains("hunter2"));
        assert!(shown.contains("22 chars"));
    }

    #[test]
    fn serialized_form_never_contains_the_text() {
        let secret = Redacted::new("4111 1111 1111 1111".to_string());
        let json = serde_json::to_string(&secret).unwrap();
        assert!(!json.contains("4111"));
        assert_eq!(json, r#"{"redacted":true,"kind":"mixed","chars":19}"#);
    }

    #[test]
    fn deserializes_from_a_plain_string_and_exposes_it_only_on_request() {
        let r: Redacted<String> = serde_json::from_str(r#""hello""#).unwrap();
        assert_eq!(r.expose(), "hello");
        assert_eq!(r.kind(), TextKind::Letters);
    }

    #[test]
    fn kind_reports_shape_not_content() {
        assert_eq!(text_kind(""), TextKind::Empty);
        assert_eq!(text_kind("12345"), TextKind::Digits);
        assert_eq!(text_kind("hello there"), TextKind::Letters);
        assert_eq!(text_kind("p@ss1"), TextKind::Mixed);
    }

    #[test]
    fn length_counts_characters_not_bytes() {
        assert_eq!(Redacted::new("héllo".to_string()).len_chars(), 5);
    }
}
