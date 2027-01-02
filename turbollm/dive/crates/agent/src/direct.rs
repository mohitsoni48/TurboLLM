//! Tier 0: simple commands, understood without a model.
//!
//! A command names what to do and, usually, a control by its own name:
//! "click Save", "turn on dark mode", "type hello into Search". Anything
//! else is left to the model. A name is accepted only when one control is
//! clearly ahead of all others.

use dive_core::{Action, Direction, Key, KeyCombo, MouseButton, Role, UiElement, WindowSnapshot};
use dive_perception::shortlist::words;
use rapidfuzz::fuzz;

#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    Click {
        name: String,
        button: MouseButton,
        count: u8,
    },
    /// "press X": a control called X, or else the key X.
    Press {
        name: String,
        key: Option<KeyCombo>,
    },
    /// Turn a switch or checkbox on or off.
    Set {
        name: String,
        on: bool,
    },
    Type {
        text: String,
        into: Option<String>,
    },
    Scroll {
        direction: Direction,
        amount: i32,
    },
    /// A control called that, or else a program.
    Open {
        name: String,
    },
    /// A tab or option called that, or else a window.
    SwitchTo {
        name: String,
    },
    /// Looks for something on a website, in the user's browser.
    Search {
        page: Action,
    },
}

/// A name must be at least this alike to be taken without being the same.
const ALIKE: f64 = 0.86;
/// And this far ahead of the next one.
const AHEAD: f64 = 0.1;

const POLITE_START: &[&str] = &[
    "please ",
    "can you ",
    "could you ",
    "would you ",
    "i want you to ",
    "now ",
    "ok ",
    "okay ",
    "hey ",
];
const POLITE_END: &[&str] = &[" please", " for me", " now", " thanks", " thank you"];

pub(crate) fn cut_start<'a>(text: &'a str, start: &str) -> Option<&'a str> {
    text.get(..start.len())
        .filter(|s| s.eq_ignore_ascii_case(start))
        .map(|_| text[start.len()..].trim_start())
}

fn cut_end<'a>(text: &'a str, end: &str) -> Option<&'a str> {
    let at = text.len().checked_sub(end.len())?;
    text.get(at..)
        .filter(|s| s.eq_ignore_ascii_case(end))
        .map(|_| text[..at].trim_end())
}

/// Without "please", "can you", and the full stop at the end.
pub(crate) fn plain(request: &str) -> &str {
    let mut s = request.trim();
    loop {
        let before = s;
        s = s.trim_end_matches(['.', '!', '?', ',']).trim();
        if let Some(rest) = POLITE_START.iter().find_map(|p| cut_start(s, p)) {
            s = rest;
        }
        if let Some(rest) = POLITE_END.iter().find_map(|p| cut_end(s, p)) {
            s = rest;
        }
        if s == before {
            return s;
        }
    }
}

fn unquoted(s: &str) -> &str {
    let s = s.trim();
    for (open, close) in [('"', '"'), ('\u{201c}', '\u{201d}'), ('\'', '\'')] {
        if let Some(inner) = s.strip_prefix(open).and_then(|r| r.strip_suffix(close)) {
            return inner;
        }
    }
    s
}

/// The control's name out of "the Save button".
fn name_in(s: &str) -> String {
    let mut s = unquoted(s);
    for article in ["the ", "on the ", "on ", "my ", "a "] {
        if let Some(rest) = cut_start(s, article) {
            s = rest;
            break;
        }
    }
    for kind in [
        " button",
        " checkbox",
        " check box",
        " switch",
        " toggle",
        " tab",
        " link",
        " option",
        " menu item",
        " box",
        " field",
    ] {
        if let Some(rest) = cut_end(s, kind).filter(|r| !r.is_empty()) {
            s = rest;
            break;
        }
    }
    unquoted(s).to_string()
}

/// "red" for "red colour" and "oval" for "oval shape": what is left when the
/// kind of thing is left out. For when nothing has the whole name.
pub fn without_kind(name: &str) -> Option<&str> {
    [
        " colour", " color", " shape", " tool", " icon", " symbol", " key", " video",
    ]
    .iter()
    .find_map(|k| cut_end(name, k))
    .filter(|r| !r.is_empty())
}

/// Whether one of these words is in the text.
pub(crate) fn mentions(text: &str, any: &[&str]) -> bool {
    words(text).iter().any(|w| any.contains(&w.as_str()))
}

/// What the user wants found, in their own words, for looking in the picture:
/// "click the red pin" gives "the red pin". `None` when they say what should
/// happen and not what to use.
pub fn thing(request: &str) -> Option<String> {
    let s = plain(request);
    match parse(request)? {
        Command::Type {
            into: Some(field), ..
        } => Some(format!("the {field} field")),
        Command::Set { name, .. } => Some(format!("the {name} switch")),
        Command::Click { .. }
        | Command::Press { .. }
        | Command::Open { .. }
        | Command::SwitchTo { .. } => {
            let verbs = [
                "double-click ",
                "double click ",
                "right-click ",
                "right click ",
                "switch to ",
                "change to ",
                "click ",
                "tap ",
                "select ",
                "choose ",
                "pick ",
                "press ",
                "hit ",
                "open ",
                "launch ",
                "start ",
            ];
            let rest = verbs.iter().find_map(|v| cut_start(s, v))?;
            Some(unquoted(cut_start(rest, "on ").unwrap_or(rest)).to_string())
        }
        _ => None,
    }
}

/// Reads one simple command. `None`: not one of the known forms.
pub fn parse(request: &str) -> Option<Command> {
    let s = plain(request);
    let after = |starts: &[&str]| {
        starts
            .iter()
            .find_map(|v| cut_start(s, v))
            .filter(|r| !r.is_empty())
    };
    let click = |name: &str, button, count| {
        Some(Command::Click {
            name: name_in(name),
            button,
            count,
        })
    };

    if let Some(page) = crate::sites::search(s) {
        return Some(Command::Search { page });
    }
    if let Some(r) = after(&["scroll "]) {
        return scroll(r);
    }
    if s.eq_ignore_ascii_case("scroll") {
        return scroll("down");
    }
    if let Some(r) = after(&["double-click ", "double click "]) {
        return click(r, MouseButton::Left, 2);
    }
    if let Some(r) = after(&["right-click ", "right click "]) {
        return click(r, MouseButton::Right, 1);
    }
    if let Some(r) = after(&["click ", "tap ", "select ", "choose ", "pick "]) {
        return click(r, MouseButton::Left, 1);
    }
    if let Some(r) = after(&["press ", "hit "]) {
        let key = unquoted(r)
            .trim_end_matches(" key")
            .trim_start_matches("the ")
            .parse()
            .ok();
        return Some(Command::Press {
            name: name_in(r),
            key,
        });
    }
    for (on, verbs, end) in [
        (
            true,
            &["turn on ", "switch on ", "enable ", "check ", "tick "][..],
            " on",
        ),
        (
            false,
            &[
                "turn off ",
                "switch off ",
                "disable ",
                "uncheck ",
                "untick ",
            ][..],
            " off",
        ),
    ] {
        if let Some(r) = after(verbs) {
            return Some(Command::Set {
                name: name_in(r),
                on,
            });
        }
        // "turn dark mode on"
        if let Some(r) = after(&["turn ", "switch "])
            .and_then(|r| cut_end(r, end))
            .filter(|r| !r.is_empty())
        {
            return Some(Command::Set {
                name: name_in(r),
                on,
            });
        }
    }
    if let Some(r) = after(&["type ", "write "]) {
        return Some(typed(r));
    }
    // "enter X in Y" only: "enter" alone is a key, and "enter the shop" is not typing.
    if let Some(Command::Type {
        text,
        into: Some(into),
    }) = after(&["enter "]).map(typed)
    {
        return Some(Command::Type {
            text,
            into: Some(into),
        });
    }
    if let Some(r) = after(&["switch to ", "change to "]) {
        return Some(Command::SwitchTo { name: name_in(r) });
    }
    // "start over" is no program.
    if let Some(r) = after(&["open ", "launch ", "start "])
        .filter(|r| !matches!(r.to_lowercase().as_str(), "over" | "again"))
    {
        return Some(Command::Open { name: name_in(r) });
    }
    None
}

fn scroll(rest: &str) -> Option<Command> {
    let w = words(rest);
    let has = |x: &str| w.iter().any(|y| y == x);
    let direction = match () {
        () if has("down") || has("bottom") => Direction::Down,
        () if has("up") || has("top") => Direction::Up,
        () if has("left") => Direction::Left,
        () if has("right") => Direction::Right,
        () => return None,
    };
    // Notches of a mouse wheel.
    let amount = if has("bottom") || has("top") {
        100
    } else if has("bit") || has("little") {
        2
    } else if has("lot") {
        15
    } else {
        5
    };
    Some(Command::Scroll { direction, amount })
}

/// Splits "hello into Search" into the text and the field. Quoted text is
/// taken as it stands.
fn typed(rest: &str) -> Command {
    let rest = rest.trim();
    for (open, close) in [('"', '"'), ('\u{201c}', '\u{201d}')] {
        if let Some((text, after)) = rest.strip_prefix(open).and_then(|r| r.split_once(close)) {
            let after = after.trim();
            let field = [" into ", " in "]
                .iter()
                .find_map(|p| cut_start(after, p.trim_start()))
                .map(name_in);
            return Command::Type {
                text: text.to_string(),
                into: field,
            };
        }
    }
    let lower = rest.to_ascii_lowercase();
    for sep in [" into ", " in the ", " in "] {
        if let Some(at) = lower.rfind(sep).filter(|at| rest.is_char_boundary(*at)) {
            // " in the X" may also be part of the text; the caller checks
            // whether a field has that name.
            return Command::Type {
                text: rest[..at].trim().to_string(),
                into: Some(name_in(&rest[at + sep.len()..])),
            };
        }
    }
    Command::Type {
        text: rest.to_string(),
        into: None,
    }
}

/// "click Save, then close the tab" into its steps. Text to be typed is
/// never cut in the middle unless a command clearly follows it.
pub fn steps(request: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for step in split(request) {
        // "Open youtube" and "play X" are one search there, not two steps.
        let there = out.last().and_then(|l| {
            if let Some(Command::Open { name }) = parse(l) {
                Some(name)
            } else {
                None
            }
        });
        let search = there
            .zip(crate::sites::asked_for(&step, true))
            .filter(|(name, words)| crate::sites::search_on(name, words).is_some());
        match search {
            Some((name, words)) => {
                let verb = if crate::sites::plays(&step) {
                    "play"
                } else {
                    "search for"
                };
                out.pop();
                out.push(format!("{verb} {words} on {name}"));
            }
            None => out.push(step),
        }
    }
    out
}

fn split(request: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = request.trim();
    'next: loop {
        let lower = rest.to_ascii_lowercase();
        let mut cuts: Vec<(usize, usize, bool)> = Vec::new();
        for (sep, strong) in [
            (", and then ", true),
            (" and then ", true),
            (", then ", true),
            ("; ", true),
            (" then ", true),
            (". then ", true),
            (" and ", false),
            (", ", false),
        ] {
            cuts.extend(
                lower
                    .match_indices(sep)
                    .map(|(i, _)| (i, sep.len(), strong)),
            );
        }
        cuts.sort_by_key(|c| (c.0, std::cmp::Reverse(c.1)));
        for (at, len, strong) in cuts {
            if !rest.is_char_boundary(at) || rest[..at].matches('"').count() % 2 == 1 {
                continue;
            }
            let (left, right) = (rest[..at].trim(), rest[at + len..].trim());
            let (l, r) = (parse(left), parse(right));
            // A plain "and" joins two commands only when both are clearly that,
            // or when the first opens something well known: "open calculator
            // and work out 25 times 4".
            let opens = matches!(&l, Some(Command::Open { name }) if crate::resolve::is_known(name))
                && right.contains(' ');
            let cut = r.is_some() && l.is_some()
                || opens
                || strong && !matches!(l, Some(Command::Type { .. }));
            if cut && !left.is_empty() && !right.is_empty() {
                out.push(left.to_string());
                rest = right;
                continue 'next;
            }
        }
        if !rest.is_empty() {
            out.push(rest.to_string());
        }
        return out;
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Match {
    Clear(u32),
    /// Several controls carry exactly this name.
    Several(Vec<u32>),
    None,
}

/// The name without the shortcut some programs and pages put behind it:
/// "Play (k)", "Bold (Ctrl+B)", "Mute keyboard shortcut m".
fn without_shortcut(name: &str) -> &str {
    let name = name.trim();
    if let Some(at) = name.find(" keyboard shortcut ") {
        return &name[..at];
    }
    match name.strip_suffix(')').and_then(|n| n.rsplit_once('(')) {
        Some((rest, keys)) if !rest.trim().is_empty() && keys.parse::<KeyCombo>().is_ok() => {
            rest.trim_end()
        }
        _ => name,
    }
}

/// Finds the one control with this name among those `fits` accepts.
/// Greyed-out controls count too: the user should hear that it is greyed out.
pub fn find(window: &WindowSnapshot, name: &str, fits: impl Fn(&UiElement) -> bool) -> Match {
    let wanted = words(name).join(" ");
    if wanted.is_empty() {
        // Only signs, such as "=" or "+": then it has to be just that.
        let sign = name
            .trim()
            .trim_matches(['"', '\u{201c}', '\u{201d}'])
            .trim();
        let same: Vec<u32> = window
            .elements
            .iter()
            .filter(|e| !sign.is_empty() && e.can_be_meant() && fits(e) && e.name.trim() == sign)
            .map(|e| e.id)
            .collect();
        return match same[..] {
            [] => Match::None,
            [id] => Match::Clear(id),
            _ => Match::Several(same),
        };
    }
    let mut scored: Vec<(f64, u32)> = window
        .elements
        .iter()
        .filter(|e| e.can_be_meant() && fits(e))
        .map(|e| {
            let has = words(&e.name).join(" ");
            let score = if has == wanted {
                2.0
            } else if words(without_shortcut(&e.name)).join(" ") == wanted {
                1.9
            } else if has.replace(' ', "") == wanted.replace(' ', "") {
                1.5
            } else {
                fuzz::ratio(has.chars(), wanted.chars())
            };
            (score, e.id)
        })
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    let Some(&(best, id)) = scored.first() else {
        return Match::None;
    };
    let same: Vec<u32> = scored
        .iter()
        .take_while(|s| s.0 == best)
        .map(|s| s.1)
        .collect();
    if best >= 1.5 {
        return if same.len() == 1 {
            Match::Clear(id)
        } else {
            Match::Several(same)
        };
    }
    let next = scored.get(1).map_or(0.0, |s| s.0);
    if best >= ALIKE && best - next >= AHEAD {
        Match::Clear(id)
    } else {
        Match::None
    }
}

pub fn can_be_set(e: &UiElement) -> bool {
    matches!(e.role, Role::Switch | Role::CheckBox)
}

pub fn takes_text(e: &UiElement) -> bool {
    matches!(e.role, Role::Edit | Role::ComboBox | Role::Document)
}

/// Whether a switch or checkbox is on. `None` for everything else.
pub fn is_on(e: &UiElement) -> Option<bool> {
    can_be_set(e)
        .then_some(e.value.as_deref())
        .flatten()
        .map(|v| matches!(v, "on" | "checked"))
}

/// A lone letter or digit is more likely a control's name than a key.
pub fn is_named_key(k: &KeyCombo) -> bool {
    !matches!(k.key, Key::Char(_)) || !k.modifiers.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_core::{PatternFlags, Rect};

    fn window(items: &[(Role, &str)]) -> WindowSnapshot {
        let elements = items
            .iter()
            .enumerate()
            .map(|(i, (role, n))| UiElement {
                id: i as u32,
                role: *role,
                name: n.to_string(),
                value: None,
                bounds: Rect::new(0, 0, 9, 9),
                enabled: true,
                is_password: false,
                patterns: PatternFlags::INVOKE,
            })
            .collect();
        WindowSnapshot {
            title: "W".into(),
            elements,
        }
    }

    #[test]
    fn a_button_that_is_only_a_sign_is_found_by_it() {
        let button = |id, name: &str| UiElement {
            id,
            role: Role::Button,
            name: name.into(),
            value: None,
            bounds: dive_core::Rect::new(0, 0, 9, 9),
            enabled: true,
            is_password: false,
            patterns: dive_core::PatternFlags::INVOKE,
        };
        let w = WindowSnapshot {
            title: "Sums".into(),
            elements: vec![
                button(1, "="),
                button(2, "+"),
                button(3, "+/-"),
                button(4, ""),
            ],
        };
        assert_eq!(find(&w, "\"+\"", |_| true), Match::Clear(2));
        assert_eq!(find(&w, "=", |_| true), Match::Clear(1));
        assert_eq!(find(&w, "\"\"", |_| true), Match::None);
        assert_eq!(find(&w, "*", |_| true), Match::None);
    }

    #[test]
    fn opening_something_and_then_doing_something_are_two_steps() {
        for (request, want) in [
            (
                "open calculator and work out 25 times 4",
                &["open calculator", "work out 25 times 4"][..],
            ),
            (
                "open windows settings and show me how much storage is left",
                &["open windows settings", "show me how much storage is left"],
            ),
            (
                "open youtube and find a song I like",
                &["search for a song I like on youtube"],
            ),
            (
                "open youtube and play the doomsday trailer",
                &["play doomsday trailer on youtube"],
            ),
            (
                "open youtube and search for cats, then scroll down",
                &["search for cats on youtube", "scroll down"],
            ),
            (
                "open youtube and play the first video",
                &["open youtube", "play the first video"],
            ),
            (
                "open gmail and find the letter from Tom",
                &["open gmail", "find the letter from Tom"],
            ),
            (
                "open the letter to Tom and Anna please",
                &["open the letter to Tom and Anna please"],
            ),
            ("open search and replace", &["open search and replace"]),
        ] {
            assert_eq!(steps(request), want, "{request}");
        }
    }

    #[test]
    fn what_to_look_for_keeps_the_users_words() {
        for (request, want) in [
            (
                "click the red pin on the map",
                Some("the red pin on the map"),
            ),
            (
                "Please double-click on the blue folder",
                Some("the blue folder"),
            ),
            ("press the play button", Some("the play button")),
            ("type hello into Name", Some("the Name field")),
            ("click \"Export\"", Some("Export")),
            ("hang up", None),
            ("start over", None),
            ("scroll down", None),
        ] {
            assert_eq!(thing(request).as_deref(), want, "{request}");
        }
    }

    fn click(name: &str) -> Option<Command> {
        Some(Command::Click {
            name: name.into(),
            button: MouseButton::Left,
            count: 1,
        })
    }

    fn set(name: &str, on: bool) -> Option<Command> {
        Some(Command::Set {
            name: name.into(),
            on,
        })
    }

    fn typing(text: &str, into: Option<&str>) -> Option<Command> {
        Some(Command::Type {
            text: text.into(),
            into: into.map(Into::into),
        })
    }

    #[test]
    fn simple_commands_are_read_whatever_the_politeness() {
        assert_eq!(parse("click Save"), click("Save"));
        assert_eq!(
            parse("Could you click the \"Save as\" button, please?"),
            click("Save as")
        );
        assert_eq!(
            parse("Double-click Report"),
            Some(Command::Click {
                name: "Report".into(),
                button: MouseButton::Left,
                count: 2
            })
        );
        assert_eq!(
            parse("right click on the photo"),
            Some(Command::Click {
                name: "photo".into(),
                button: MouseButton::Right,
                count: 1
            })
        );
        assert_eq!(parse("turn on dark mode"), set("dark mode", true));
        assert_eq!(parse("turn the wi-fi off"), set("wi-fi", false));
        assert_eq!(parse("Uncheck word wrap."), set("word wrap", false));
        assert_eq!(
            parse("switch to Week"),
            Some(Command::SwitchTo {
                name: "Week".into()
            })
        );
        assert_eq!(
            parse("open Notepad"),
            Some(Command::Open {
                name: "Notepad".into()
            })
        );
    }

    #[test]
    fn keys_and_scrolling() {
        assert_eq!(
            parse("press ctrl+s"),
            Some(Command::Press {
                name: "ctrl+s".into(),
                key: Some("Ctrl+S".parse().unwrap())
            })
        );
        assert_eq!(
            parse("press the Enter key"),
            Some(Command::Press {
                name: "Enter key".into(),
                key: Some(KeyCombo::plain(Key::Enter))
            })
        );
        assert_eq!(
            parse("press Save"),
            Some(Command::Press {
                name: "Save".into(),
                key: None
            })
        );
        assert_eq!(
            parse("scroll down"),
            Some(Command::Scroll {
                direction: Direction::Down,
                amount: 5
            })
        );
        assert_eq!(
            parse("scroll up a bit"),
            Some(Command::Scroll {
                direction: Direction::Up,
                amount: 2
            })
        );
        assert_eq!(
            parse("scroll to the bottom"),
            Some(Command::Scroll {
                direction: Direction::Down,
                amount: 100
            })
        );
        assert_eq!(parse("scroll through my photos"), None);
    }

    #[test]
    fn text_keeps_its_own_capitals_and_quotes_protect_it() {
        assert_eq!(parse("type Hello World"), typing("Hello World", None));
        assert_eq!(
            parse("type Ann Lee into the Name field"),
            typing("Ann Lee", Some("Name"))
        );
        assert_eq!(
            parse("type \"meet in the park\" in Subject"),
            typing("meet in the park", Some("Subject"))
        );
        assert_eq!(parse("type \"now, then\""), typing("now, then", None));
        assert_eq!(parse("enter 42 in Age"), typing("42", Some("Age")));
        assert_eq!(parse("enter the shop"), None);
    }

    #[test]
    fn goals_and_complaints_are_left_to_the_model() {
        for r in [
            "the screen is too bright",
            "I made a mistake, take back the last change",
            "this is spam",
            "",
            "make it a bit quieter",
            "don't let apps use my camera",
        ] {
            assert_eq!(parse(r), None, "{r}");
        }
    }

    #[test]
    fn a_sequence_is_cut_into_steps_and_text_is_not() {
        assert_eq!(
            steps("click Save, then close the tab"),
            ["click Save", "close the tab"]
        );
        assert_eq!(
            steps("click Save and click Close and then open Notes"),
            ["click Save", "click Close", "open Notes"]
        );
        assert_eq!(
            steps("type Ann in Name, type a@b.c in Email, click Save"),
            ["type Ann in Name", "type a@b.c in Email", "click Save"]
        );
        for whole in [
            "search the text and swap one word for another",
            "type now and then",
            "type \"wait, then click Save\" in Note",
            "get rid of this file for good, skip the recycle bin",
            "I made a mistake, take back the last change",
        ] {
            assert_eq!(steps(whole), [whole]);
        }
    }

    #[test]
    fn a_shortcut_behind_the_name_does_not_hide_it() {
        let b = Role::Button;
        let w = window(&[
            (b, "Play (k)"),
            (b, "Mute keyboard shortcut m"),
            (b, "Bold (Ctrl+B)"),
            (b, "Folder (1)"),
            (b, "Folder (2)"),
            (b, "Total (net)"),
        ]);
        let any = |_: &UiElement| true;
        assert_eq!(find(&w, "play", any), Match::Clear(0));
        assert_eq!(find(&w, "mute", any), Match::Clear(1));
        assert_eq!(find(&w, "bold", any), Match::Clear(2));
        assert_eq!(find(&w, "folder", any), Match::Several(vec![3, 4]));
        assert_eq!(find(&w, "folder 2", any), Match::Clear(4));
        assert_eq!(find(&w, "total", any), Match::None);
    }

    #[test]
    fn only_a_clear_match_counts() {
        let b = Role::Button;
        let w = window(&[
            (b, "Save"),
            (b, "Save as"),
            (b, "Increase brightness"),
            (b, "Decrease brightness"),
            (Role::Switch, "Wi-Fi"),
            (b, "Close"),
            (b, "Close"),
            (Role::Text, "Print"),
            (b, "&Options..."),
        ]);
        let any = |_: &UiElement| true;
        assert_eq!(find(&w, "save", any), Match::Clear(0));
        assert_eq!(find(&w, "wifi", any), Match::Clear(4));
        assert_eq!(find(&w, "wi fi", any), Match::Clear(4));
        assert_eq!(find(&w, "Options", any), Match::Clear(8));
        assert_eq!(find(&w, "close", any), Match::Several(vec![5, 6]));
        assert_eq!(
            find(&w, "increase brightnes", any),
            Match::Clear(2),
            "a small slip is forgiven"
        );
        let folders = window(&[(b, "Folder 1"), (b, "Folder 2")]);
        assert_eq!(
            find(&folders, "Folder 3", any),
            Match::None,
            "equally close to two"
        );
        assert_eq!(
            find(&w, "print", any),
            Match::None,
            "plain text is not a control"
        );
        assert_eq!(find(&w, "delete", any), Match::None);
        assert_eq!(find(&w, "...", any), Match::None);
        assert_eq!(find(&w, "save", can_be_set), Match::None);
    }
}
