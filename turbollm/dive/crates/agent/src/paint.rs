//! Drawing and writing words in Paint, with the pencil and the text tool, as a
//! hand with a mouse would. What a thing looks like is up to the model.

use crate::direct::{cut_start, plain};
use crate::svg::{Line, is_colour, nearest};
use dive_core::{Rect, Result, Role, WindowSnapshot};
use dive_perception::shortlist::words;
use dive_runtime::{ModelRuntime, TextRequest};

/// The longest description of a drawing, in characters.
const LONGEST: usize = 300;
/// What a model may write for one drawing, in tokens.
const ROOM: u32 = 1800;
/// More colours than this would mean more clicking than drawing.
const MOST_COLOURS: usize = 6;

/// Whether the words ask for a drawing at all: "draw a house", "make a
/// drawing of the sun".
fn drawing_of(request: &str) -> Option<&str> {
    let s = plain(request);
    let s = [
        "i want to ",
        "i want you to ",
        "let us ",
        "let's ",
        "try to ",
    ]
    .iter()
    .find_map(|p| cut_start(s, p))
    .unwrap_or(s);
    if let Some(r) = ["draw ", "sketch ", "doodle "]
        .iter()
        .find_map(|v| cut_start(s, v))
    {
        return Some(r);
    }
    let made = ["make ", "create ", "do ", "paint "]
        .iter()
        .find_map(|v| cut_start(s, v))?;
    let made = ["me ", "a ", "an "]
        .iter()
        .fold(made, |r, a| cut_start(r, a).unwrap_or(r));
    [
        "drawing of ",
        "sketch of ",
        "picture of ",
        "painting of ",
        "doodle of ",
    ]
    .iter()
    .find_map(|k| cut_start(made, k))
}

/// What is to be drawn, in the user's own words: "a red heart".
pub fn to_draw<'a>(window: &WindowSnapshot, request: &'a str) -> Option<&'a str> {
    // In Paint itself "paint a house" can only mean that.
    let what = drawing_of(request)
        .or_else(|| cut_start(plain(request), "paint ").filter(|_| is_paint(window)))?;
    let what = off_the_picture(what).trim_matches(['"', '\u{201c}', '\u{201d}', ' ']);
    let what = ["me ", "us "]
        .iter()
        .find_map(|m| cut_start(what, m))
        .unwrap_or(what);
    let what = &what[..what
        .char_indices()
        .nth(LONGEST)
        .map_or(what.len(), |(at, _)| at)];
    (!words(what)
        .iter()
        .all(|w| matches!(w.as_str(), "it" | "on" | "this" | "that" | "here" | "there")))
    .then_some(what)
}

/// Added when a small model made the drawing.
pub const TOO_SMALL: &str = "The small model on this PC cannot draw well. For better drawings, choose a larger or an online model in Settings.";

/// How to draw. Planning the parts in words first makes a 9B model's cats, cars
/// and bicycles recognisable; a 2B model draws badly either way. The lamp shows
/// how an answer is written, which keeps it short.
const HOW: &str = r#"You draw pictures with a pencil by writing SVG. The pencil makes thin lines and cannot fill anything. Think of how the thing looks from the side that shows it best: its outline first, then the parts that make it easy to recognise, each in its right place and size and joined to the rest.
First plan it in words: one short line for each part, with where it begins and ends in x and y. x grows to the right and y grows downwards, so the top of the thing has small y. Then write the SVG from that plan, and nothing after it.
Use viewBox="0 0 400 400" and fill most of it. Use only path, circle, ellipse, rect, line, polyline and polygon. Put the parts of one colour into <g stroke="COLOUR" fill="none">. No text, background, comments, styles or other attributes. Use 5 to 40 shapes.

This is how an answer looks, here for a table lamp:
shade: wide below, narrow above, x 80 to 320, y 60 to 200
stand: straight down from the middle of the shade, x 200, y 200 to 330
foot: flat ellipse under the stand, middle 200,345
switch cord: hangs from the shade, x 230, y 200 to 250
<svg viewBox="0 0 400 400"><g stroke="orange" fill="none"><polygon points="140,60 260,60 320,200 80,200"/></g><g stroke="black" fill="none"><line x1="200" y1="200" x2="200" y2="330"/><ellipse cx="200" cy="345" rx="70" ry="18"/><path d="M230 200 Q240 230 230 250"/></g></svg>"#;
/// A model that writes more parts than this has lost its way.
const MOST_PARTS: usize = 60;
/// And so has one that writes this much, in bytes, without beginning another.
const LONGEST_PART: usize = 5000;

/// Whether the end of the text has come again and again.
fn goes_in_circles(text: &str) -> bool {
    const END: usize = 50;
    let from = text.char_indices().rev().nth(END - 1).map(|(at, _)| at);
    from.is_some_and(|from| text.matches(&text[from..]).count() >= 5)
}

/// Asks a model for the drawing. Nothing from the screen goes along.
pub fn ask_for(what: &str, again: bool) -> TextRequest {
    TextRequest {
        system: Some(HOW.into()),
        prompt: format!("Draw {what}."),
        max_tokens: ROOM,
        temperature: if again { 0.7 } else { 0.2 },
        ..TextRequest::new("")
    }
}

/// Has a model make the drawing, for [`crate::svg::lines`] to read. `told`
/// hears how many parts there are so far. `None`: it could not.
pub async fn work_out(
    rt: &dyn ModelRuntime,
    what: &str,
    mut told: impl FnMut(usize),
) -> Result<Option<String>> {
    for again in [false, true] {
        let (to, mut from) = tokio::sync::mpsc::unbounded_channel::<String>();
        let (mut text, mut parts, mut looked) = (String::new(), 0, 0);
        let mut begun = 0;
        let (done, ()) = tokio::join!(rt.generate(ask_for(what, again), to), async {
            while let Some(more) = from.recv().await {
                text.push_str(&more);
                let now = crate::svg::shapes(&text);
                if now != parts {
                    (parts, begun) = (now, text.len());
                    told(parts);
                }
                // Whatever comes after the picture is only talk.
                if text.contains("</svg>")
                    || parts > MOST_PARTS
                    || parts > 0 && text.len() > begun + LONGEST_PART
                {
                    from.close();
                }
                if text.len() > looked + 200 {
                    looked = text.len();
                    if goes_in_circles(&text) {
                        from.close();
                    }
                }
            }
        });
        done?;
        if !crate::svg::lines(&text, Rect::new(0, 0, 400, 400)).is_empty() {
            return Ok(Some(text));
        }
    }
    Ok(None)
}

/// The lines of one colour, which is None when the present one will do.
pub type InColour = (Option<String>, Vec<Vec<(i32, i32)>>);

/// Sorts the lines by the colours this window has, so that each is taken once.
pub fn by_colour(window: &WindowSnapshot, lines: Vec<Line>) -> Vec<InColour> {
    let there: Vec<&str> = window
        .elements
        .iter()
        .filter(|e| e.enabled && e.role != Role::Text)
        .map(|e| e.name.trim())
        .filter(|n| is_colour(n))
        .collect();
    let black = there
        .iter()
        .copied()
        .find(|c| c.eq_ignore_ascii_case("black"));
    let mut out: Vec<InColour> = Vec::new();
    for l in lines {
        // White cannot be seen on the paper.
        let colour = l
            .colour
            .as_deref()
            .and_then(|c| nearest(c, &there))
            .filter(|c| !c.eq_ignore_ascii_case("white"))
            .or(black);
        match out.iter().position(|(c, _)| c.as_deref() == colour) {
            Some(at) => out[at].1.push(l.points),
            None if out.len() < MOST_COLOURS => out.push((colour.map(Into::into), vec![l.points])),
            None => out[0].1.push(l.points),
        }
    }
    // All in black: then the colour the user has chosen may stay. And black
    // comes last, so that it is what the pencil has afterwards.
    if let [(colour, _)] = &mut out[..]
        && colour.as_deref() == black
    {
        *colour = None;
    }
    out.sort_by_key(|(c, _)| c.as_deref() == black);
    out
}

pub const ONLY_IN_PAINT: &str = "I can only draw in Paint. Say \u{201c}open paint\u{201d} first, or \u{201c}open paint and draw a house\u{201d}.";

pub fn is_paint(window: &WindowSnapshot) -> bool {
    let title = window.title.trim();
    (title == "Paint" || title.ends_with("- Paint"))
        && window.elements.iter().any(|e| e.name.trim() == "Pencil")
}

/// The middle of the picture. Paint keeps a picture that fits in the middle
/// of the room between its tools and the bar at the bottom.
pub fn canvas(window: &WindowSnapshot) -> Option<Rect> {
    const TOOLS: &[&str] = &[
        "Pencil",
        "Fill",
        "Text",
        "Eraser",
        "Color picker",
        "Colour picker",
        "Magnifier",
        "Brushes",
        "Tools",
        "Shapes",
        "Colors",
        "Colours",
        "Image",
        "Selection",
    ];
    let all = || window.elements.iter().filter(|e| !e.bounds.is_empty());
    let left = all().map(|e| e.bounds.x).min()?;
    let right = all().map(|e| e.bounds.x + e.bounds.w).max()?;
    let tools = all()
        .filter(|e| TOOLS.contains(&e.name.trim()))
        .map(|e| e.bounds.y + e.bounds.h)
        .max()?;
    let bottom = all()
        .filter(|e| e.name.to_lowercase().contains("zoom") && e.bounds.y > tools)
        .map(|e| e.bounds.y)
        .min()
        .or_else(|| all().map(|e| e.bounds.y + e.bounds.h).max())?;
    let (w, h) = (right - left, bottom - tools);
    let side = (w / 3).min(h * 6 / 10);
    // Room for the edge above the picture.
    (side >= 60).then(|| {
        Rect::new(
            left + (w - side) / 2,
            tools + (h - side) / 2 + h / 20,
            side,
            side,
        )
    })
}

/// Without "on the picture" and the like at the end.
fn off_the_picture(text: &str) -> &str {
    let lower = text.to_ascii_lowercase();
    let place = [
        " on the picture",
        " in the picture",
        " on the canvas",
        " in the canvas",
        " on the drawing",
        " on the page",
        " on the image",
        " on it",
        " in it",
        " in paint",
        " there",
        " here",
    ]
    .iter()
    .find_map(|p| lower.strip_suffix(p));
    text[..place.map_or(text.len(), str::len)].trim()
}

/// The words to put on the picture: "write hello on the picture".
pub fn to_write<'a>(window: &WindowSnapshot, request: &'a str) -> Option<&'a str> {
    if !is_paint(window) {
        return None;
    }
    let text = ["write ", "type "]
        .iter()
        .find_map(|v| cut_start(plain(request), v))?;
    let text = off_the_picture(text).trim_matches(['"', '\u{201c}', '\u{201d}']);
    // "write some words" says what to do, not what to write.
    let vague = words(text).iter().all(|w| {
        matches!(
            w.as_str(),
            "some" | "something" | "words" | "text" | "a" | "few" | "it" | "on"
        )
    });
    (!vague).then_some(text)
}

/// "I want to write some words on it": the text tool.
pub fn wants_text_tool(window: &WindowSnapshot, request: &str) -> bool {
    let said = words(request);
    is_paint(window)
        && said.iter().any(|w| {
            matches!(
                w.as_str(),
                "write" | "type" | "text" | "words" | "letters" | "caption"
            )
        })
        && window
            .elements
            .iter()
            .any(|e| e.role != Role::Text && e.name.trim() == "Text")
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_core::{PatternFlags, UiElement};

    fn window(title: &str) -> WindowSnapshot {
        let el = |id, role, name: &str, b| UiElement {
            id,
            role,
            name: name.into(),
            value: None,
            bounds: b,
            enabled: true,
            is_password: false,
            patterns: PatternFlags::INVOKE,
        };
        WindowSnapshot {
            title: title.into(),
            elements: vec![
                el(0, Role::Button, "File", Rect::new(0, 20, 40, 20)),
                el(1, Role::Button, "Close", Rect::new(760, 0, 40, 16)),
                el(2, Role::Button, "Pencil", Rect::new(130, 40, 16, 16)),
                el(3, Role::Button, "Text", Rect::new(170, 40, 16, 16)),
                el(4, Role::Text, "Tools", Rect::new(150, 78, 20, 10)),
                el(5, Role::Slider, "Zoom", Rect::new(700, 400, 60, 12)),
            ],
        }
    }

    #[test]
    fn anything_can_be_asked_for() {
        let w = window("Untitled - Paint");
        for (said, what) in [
            ("draw a circle on it", "a circle"),
            ("Draw a house", "a house"),
            ("make a drawing of a sun", "a sun"),
            ("draw a red heart please", "a red heart"),
            ("sketch a house and two trees", "a house and two trees"),
            ("paint a boat in Paint", "a boat"),
            (
                "draw the battle of Hastings on the canvas.",
                "the battle of Hastings",
            ),
            ("draw me a horse", "a horse"),
        ] {
            assert_eq!(to_draw(&w, said), Some(what), "{said}");
        }
        for no in [
            "use the drawing tool",
            "draw",
            "draw on it",
            "make a copy of the picture",
            "open paint",
            "pick the oval shape",
        ] {
            assert_eq!(to_draw(&w, no), None, "{no}");
        }
        assert!(
            to_draw(&window("Notes"), "paint a house").is_none(),
            "outside Paint this may be anything"
        );
        assert_eq!(
            to_draw(&w, &format!("draw {}", "\u{e9}".repeat(5000)))
                .unwrap()
                .chars()
                .count(),
            LONGEST
        );
    }

    #[tokio::test]
    async fn a_model_that_repeats_itself_is_stopped() {
        assert!(goes_in_circles(&format!(
            "<svg><path d=\"M0 0 {}",
            "L10,20 L30,40 ".repeat(40)
        )));
        assert!(!goes_in_circles(
            &(0..60)
                .map(|i| format!(
                    "<line x1=\"{i}\" y1=\"{}\" x2=\"3\" y2=\"4\" stroke=\"black\"/>",
                    i * 7
                ))
                .collect::<String>()
        ));
        assert!(!goes_in_circles("\u{e9}\u{20ac}"));
        // What came before is still drawn.
        let rt = dive_runtime::FakeRuntime::new();
        let mut said = vec![
            "<svg viewBox=\"0 0 100 100\"><circle cx=\"50\" cy=\"50\" r=\"40\"/><path d=\"M10 10",
        ];
        said.extend(std::iter::repeat_n(" L20 20 L30 30 L40 40", 5000));
        rt.push_text(&said);
        let mut told = Vec::new();
        let lines = crate::svg::lines(
            &work_out(&rt, "a ball", |n| told.push(n))
                .await
                .unwrap()
                .unwrap(),
            Rect::new(0, 0, 100, 100),
        );
        assert_eq!(
            (lines.len(), told),
            (1, vec![2]),
            "an unfinished part is left out"
        );
    }

    #[test]
    fn the_picture_lies_between_the_tools_and_the_foot() {
        let on = canvas(&window("Untitled - Paint")).unwrap();
        assert!(
            on.y > 88 && on.y + on.h < 400 && on.x > 200 && on.x + on.w < 600,
            "{on:?}"
        );
        assert_eq!(canvas(&WindowSnapshot::default()), None);
    }

    #[test]
    fn each_colour_is_taken_once_and_black_comes_last() {
        let mut w = window("Untitled - Paint");
        let line = |c: Option<&str>| Line {
            points: vec![(1, 1), (2, 2)],
            colour: c.map(Into::into),
        };
        let groups = |w: &WindowSnapshot, c: &[Option<&str>]| {
            by_colour(w, c.iter().map(|c| line(*c)).collect())
                .into_iter()
                .map(|(c, s)| (c, s.len()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            groups(&w, &[Some("red"), None]),
            [(None, 2)],
            "no colours are to be seen here"
        );
        for (i, name) in ["Black", "White", "Red", "Green", "Brown"]
            .iter()
            .enumerate()
        {
            w.elements.push(UiElement {
                id: 20 + i as u32,
                name: (*name).into(),
                ..w.elements[2].clone()
            });
        }
        assert_eq!(
            groups(
                &w,
                &[
                    None,
                    Some("#e02020"),
                    Some("white"),
                    Some("#228b22"),
                    Some("red")
                ]
            ),
            [
                (Some("Red".into()), 2),
                (Some("Green".into()), 1),
                (Some("Black".into()), 2)
            ]
        );
        assert_eq!(
            groups(&w, &[Some("black"), Some("#111")]),
            [(None, 2)],
            "the user's own choice of colour stays"
        );
        assert_eq!(groups(&w, &[Some("red")]), [(Some("Red".into()), 1)]);
    }

    #[test]
    fn words_for_the_picture_are_told_from_wishes() {
        let w = window("Untitled - Paint");
        assert_eq!(
            to_write(&w, "write jadugarni on the picture"),
            Some("jadugarni")
        );
        assert_eq!(to_write(&w, "type \"Hello there\""), Some("Hello there"));
        assert_eq!(to_write(&w, "write some words on it"), None);
        assert_eq!(to_write(&window("Notes"), "write hello"), None);
        assert!(wants_text_tool(&w, "I want to write some words on it"));
        assert!(!wants_text_tool(&w, "pick the oval shape"));
    }
}
