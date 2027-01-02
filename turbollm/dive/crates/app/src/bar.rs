//! What the command bar can do by itself, without a model and without
//! touching other programs. Everything else goes to the agent.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Builtin {
    /// The Turbo Dive page in TurboLLM.
    Settings,
    /// The models page in TurboLLM.
    Models,
    Hide,
    Stop,
    /// After a pause.
    Continue,
    Help,
}

pub const HELP: &str = "Say what should happen in the window you were using, such as “click Save” or “open YouTube”, or ask a question about it. Press Esc twice to stop. You can also type: settings, history, models, hide.";

/// Understands a few fixed phrases, whatever the case and politeness.
pub fn builtin(text: &str) -> Option<Builtin> {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| {
            !matches!(
                *w,
                "" | "please"
                    | "the"
                    | "a"
                    | "open"
                    | "show"
                    | "me"
                    | "turbo"
                    | "dive"
                    | "turbollm"
            )
        })
        .collect();
    Some(match words[..] {
        ["settings"] | ["options"] | ["preferences"] | ["history"] => Builtin::Settings,
        ["models"]
        | ["set", "up", "model"]
        | ["load", "model"]
        | ["choose", "model"]
        | ["change", "model"] => Builtin::Models,
        ["stop"] | ["cancel"] => Builtin::Stop,
        ["continue"] | ["go", "on"] | ["resume"] => Builtin::Continue,
        ["hide"] | ["close"] => Builtin::Hide,
        ["help"] | ["what", "can", "you", "do"] | ["what", "can", "i", "type"] => Builtin::Help,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_phrases_are_understood_and_nothing_else() {
        for (text, want) in [
            ("Open Settings", Some(Builtin::Settings)),
            ("please show me the settings.", Some(Builtin::Settings)),
            ("load a model", Some(Builtin::Models)),
            ("open the models", Some(Builtin::Models)),
            ("show history", Some(Builtin::Settings)),
            ("Stop!", Some(Builtin::Stop)),
            ("stop the music", None),
            ("go on", Some(Builtin::Continue)),
            ("continue reading", None),
            ("quit", None),
            ("open Turbo Dive settings", Some(Builtin::Settings)),
            ("What can you do?", Some(Builtin::Help)),
            ("close the window in Notepad", None),
            ("quit Notepad", None),
            ("open display settings", None),
            ("", None),
            ("open", None),
        ] {
            assert_eq!(builtin(text), want, "{text:?}");
        }
    }
}
