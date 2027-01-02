//! Videos on YouTube's pages: "play the first video", "play the official
//! trailer". The names and places on the page say which one that is, so no
//! model has to guess.

use dive_core::{Role, UiElement, WindowSnapshot};
use dive_perception::shortlist::words;

const ORDINALS: &[(&str, usize)] = &[
    ("first", 0),
    ("1st", 0),
    ("top", 0),
    ("second", 1),
    ("2nd", 1),
    ("third", 2),
    ("3rd", 2),
    ("fourth", 3),
    ("4th", 3),
    ("fifth", 4),
    ("5th", 4),
];
/// Say nothing about which one is meant.
const FILLERS: &[&str] = &[
    "the", "a", "an", "video", "videos", "result", "results", "one", "link", "clip", "song", "on",
    "here", "please", "now", "for", "me", "youtube", "page", "this", "some",
];
/// These are about the player or what is running, not about finding a video.
const PLAYER: &[&str] = &[
    "it",
    "that",
    "next",
    "previous",
    "again",
    "speed",
    "screen",
    "fullscreen",
    "beginning",
    "loop",
    "autoplay",
    "faster",
    "slower",
    "volume",
    "subtitles",
    "captions",
    "button",
    "pause",
    "all",
    "miniplayer",
];

#[derive(Debug, Clone, PartialEq)]
pub struct Wanted {
    nth: Option<usize>,
    /// What its title must hold.
    pub about: Vec<String>,
    /// The words as the user said them, for a search.
    pub said: String,
}

/// What "play …" or "open the first video" asks for.
pub fn wanted(request: &str) -> Option<Wanted> {
    let s = crate::direct::plain(request);
    let after = |verbs: &[&str]| verbs.iter().find_map(|v| crate::direct::cut_start(s, v));
    let (rest, plays) = after(&["play ", "watch "]).map(|r| (r, true)).or_else(|| {
        Some((
            after(&["open ", "click on ", "click ", "start ", "select "])?,
            false,
        ))
    })?;
    let said = words(rest);
    let nth = said
        .iter()
        .find_map(|w| ORDINALS.iter().find(|o| o.0 == w))
        .map(|o| o.1);
    // "Click" and "open" are said of everything, so there it takes both words.
    let video = said
        .iter()
        .any(|w| matches!(w.as_str(), "video" | "result" | "clip" | "song"));
    if said.iter().any(|w| PLAYER.contains(&w.as_str())) || !plays && !(nth.is_some() && video) {
        return None;
    }
    let about: Vec<String> = said
        .into_iter()
        .filter(|w| !FILLERS.contains(&w.as_str()) && !ORDINALS.iter().any(|o| o.0 == w))
        .collect();
    let said = ["the ", "a ", "an ", "some "]
        .iter()
        .find_map(|a| crate::direct::cut_start(rest, a))
        .unwrap_or(rest);
    (nth.is_some() || !about.is_empty()).then(|| Wanted {
        nth,
        about,
        said: said.to_string(),
    })
}

impl Wanted {
    /// Whether to search for it when it is not on the page.
    pub fn can_be_searched(&self) -> bool {
        self.nth.is_none()
    }

    /// The one that is meant, among the videos on this page.
    pub fn find(&self, window: &WindowSnapshot) -> Option<u32> {
        let has_all = |e: &&&UiElement| {
            let name = words(&e.name);
            self.about.iter().all(|w| name.contains(w))
        };
        videos(window)
            .iter()
            .filter(has_all)
            .nth(self.nth.unwrap_or(0))
            .map(|e| e.id)
    }
}

/// "3 minutes, 16 seconds", as YouTube puts it behind a video's title.
fn has_length(name: &str) -> bool {
    let w = words(name);
    w.windows(2).any(|p| {
        p[0].bytes().all(|b| b.is_ascii_digit())
            && matches!(
                p[1].as_str(),
                "second" | "seconds" | "minute" | "minutes" | "hour" | "hours"
            )
    })
}

/// A video's link. Its title is written by anyone, but a click on it only
/// opens the video.
pub fn is_video(e: &UiElement) -> bool {
    e.role == Role::Link && has_length(&e.name)
}

/// The videos on the page as one reads them, without advertisements and
/// each only once.
pub fn videos(window: &WindowSnapshot) -> Vec<&UiElement> {
    let mix = |e: &UiElement| e.name.trim().starts_with("Mix ");
    let mut all: Vec<&UiElement> = window
        .elements
        .iter()
        .filter(|e| e.enabled && is_video(e) && !mix(e) && !e.name.ends_with(" play Short"))
        .collect();
    if all.is_empty() {
        // Some pages leave out the length: then what is long enough for a title.
        all = window
            .elements
            .iter()
            .filter(|e| e.enabled && e.role == Role::Link && words(&e.name).len() >= 4 && !mix(e))
            .collect();
    }
    for label in window
        .elements
        .iter()
        .filter(|e| e.name.trim().starts_with("Sponsored"))
    {
        let l = label.bounds;
        // The title it stands under. Its own height is the measure, because
        // a screen may show everything at twice the size.
        let under = |e: &&&UiElement| {
            let b = e.bounds;
            let (down, apart) = (l.y - b.y, b.x >= l.x + l.w || l.x >= b.x + b.w);
            !apart && down >= 0 && l.y - (b.y + b.h) < 5 * l.h.max(12)
        };
        if let Some(ad) = all
            .iter()
            .filter(under)
            .min_by_key(|e| l.y - e.bounds.y)
            .map(|e| e.id)
        {
            all.retain(|e| e.id != ad);
        }
    }
    let row = all
        .iter()
        .map(|e| e.bounds.h)
        .min()
        .unwrap_or(0)
        .clamp(16, 60);
    all.sort_by_key(|e| (e.bounds.y / row, e.bounds.x));
    // In a list of results, what stands beside the list is something else.
    let list = window
        .elements
        .iter()
        .find(|e| e.is_address_bar())
        .and_then(|e| e.value.as_deref())
        .is_some_and(|a| a.contains("/results") || a.contains("/watch"));
    if let Some(left) = all.iter().map(|e| e.bounds.x).min().filter(|_| list) {
        all.retain(|e| e.bounds.x - left < 60);
    }
    // The picture and the title may both be links to the same video.
    let mut once: Vec<&UiElement> = Vec::new();
    for e in all {
        if !once.iter().any(|o| o.name.trim() == e.name.trim()) {
            once.push(e);
        }
    }
    once
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_core::{PatternFlags, Rect};

    fn el(id: u32, role: Role, name: &str, at: (i32, i32, i32, i32)) -> UiElement {
        UiElement {
            id,
            role,
            name: name.into(),
            value: None,
            bounds: Rect::new(at.0, at.1, at.2, at.3),
            enabled: true,
            is_password: false,
            patterns: PatternFlags::INVOKE,
        }
    }

    /// As in the second recording: an advertisement, results, and a panel.
    fn results() -> WindowSnapshot {
        let mut address = el(0, Role::Edit, "Address and search bar", (60, 30, 900, 24));
        address.value = Some("https://www.youtube.com/results?search_query=moon+landing".into());
        WindowSnapshot {
            title: "moon landing - YouTube - Personal - Microsoft Edge".into(),
            elements: vec![
                address,
                el(
                    1,
                    Role::Link,
                    "Agentic tools for everybody at work",
                    (440, 135, 230, 20),
                ),
                el(2, Role::Text, "Sponsored", (440, 174, 50, 14)),
                el(
                    3,
                    Role::Link,
                    "Moon Landing | Final Trailer | In Theaters 3 minutes, 16 seconds",
                    (440, 330, 230, 40),
                ),
                el(4, Role::Link, "Play trailer", (720, 180, 260, 150)),
                el(
                    5,
                    Role::Link,
                    "Moon Landing | Teaser 1 minute, 27 seconds",
                    (810, 334, 150, 30),
                ),
                el(
                    6,
                    Role::Link,
                    "Moon Landing Explained 12 minutes",
                    (440, 505, 230, 40),
                ),
                el(
                    7,
                    Role::Link,
                    "The Official Trailer 2 minutes, 1 second",
                    (440, 700, 230, 40),
                ),
            ],
        }
    }

    fn which(request: &str, w: &WindowSnapshot) -> Option<u32> {
        wanted(request)?.find(w)
    }

    #[test]
    fn videos_are_counted_as_one_reads_them() {
        let w = results();
        assert_eq!(which("play the first video", &w), Some(3));
        assert_eq!(which("click on the second result", &w), Some(6));
        assert_eq!(which("Open the third video please", &w), Some(7));
        assert_eq!(which("play the fourth one", &w), None);
        assert_eq!(which("play the official trailer", &w), Some(7));
        assert_eq!(which("play the first trailer", &w), Some(3));
        assert_eq!(which("play the whale documentary", &w), None);
        assert_eq!(
            wanted("play the whale documentary").unwrap().said,
            "whale documentary"
        );
    }

    #[test]
    fn on_the_home_page_rows_come_before_columns() {
        let w = WindowSnapshot {
            title: "YouTube".into(),
            elements: vec![
                el(1, Role::Link, "Coding agents 1 minute", (10, 300, 200, 20)),
                el(2, Role::Text, "Sponsored", (10, 350, 60, 14)),
                el(
                    3,
                    Role::Link,
                    "A long comedy episode 48 minutes, 1 second",
                    (300, 302, 200, 40),
                ),
                el(
                    4,
                    Role::Link,
                    "Mix - Songs of the sea and more 20 minutes",
                    (600, 300, 200, 20),
                ),
                el(5, Role::Link, "Cooking rice 4 minutes", (10, 700, 200, 20)),
            ],
        };
        assert_eq!(which("play the first video", &w), Some(3));
        assert_eq!(which("play the second video", &w), Some(5));
    }

    #[test]
    fn the_player_and_other_things_are_not_videos() {
        for no in [
            "play",
            "play the video",
            "play it again",
            "play the next song",
            "play in full screen",
            "click the first button",
            "open the first link",
            "click play",
            "pause",
        ] {
            assert_eq!(wanted(no), None, "{no}");
        }
    }
}
