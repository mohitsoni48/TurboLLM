//! Websites the user asks for by name, opened in their own browser.
//!
//! Turbo Dive itself never goes online for this: it hands the address to
//! the browser, as a click on a link would.

use crate::direct::cut_start;
use dive_core::{Action, Redacted, WindowSnapshot};

/// Name, address, and the address for a search, which the words follow.
const SITES: &[(&str, &str, Option<&str>)] = &[
    (
        "YouTube",
        "https://www.youtube.com/",
        Some("https://www.youtube.com/results?search_query="),
    ),
    (
        "Google",
        "https://www.google.com/",
        Some("https://www.google.com/search?q="),
    ),
    (
        "Wikipedia",
        "https://www.wikipedia.org/",
        Some("https://en.wikipedia.org/w/index.php?search="),
    ),
    (
        "Google Maps",
        "https://www.google.com/maps",
        Some("https://www.google.com/maps/search/?api=1&query="),
    ),
    (
        "Amazon",
        "https://www.amazon.com/",
        Some("https://www.amazon.com/s?k="),
    ),
    (
        "GitHub",
        "https://github.com/",
        Some("https://github.com/search?q="),
    ),
    ("Gmail", "https://mail.google.com/", None),
    ("Google Drive", "https://drive.google.com/", None),
    ("WhatsApp Web", "https://web.whatsapp.com/", None),
    ("Facebook", "https://www.facebook.com/", None),
    ("Instagram", "https://www.instagram.com/", None),
    ("Netflix", "https://www.netflix.com/", None),
    ("Reddit", "https://www.reddit.com/", None),
];

fn known(name: &str) -> Option<&'static (&'static str, &'static str, Option<&'static str>)> {
    let plain = |s: &str| s.to_lowercase().replace(' ', "");
    let wanted = plain(name);
    SITES.iter().find(|(n, ..)| plain(n) == wanted)
}

/// "youtube", "example.com" or "https://example.com/page".
pub fn site(name: &str) -> Option<Action> {
    let name = name
        .trim()
        .trim_end_matches(" website")
        .trim_end_matches(" site");
    if let Some((n, url, _)) = known(name) {
        return Some(open(n, url));
    }
    let bare = cut_start(name, "https://")
        .or_else(|| cut_start(name, "http://"))
        .unwrap_or(name);
    let (host, _) = bare.split_once('/').unwrap_or((bare, ""));
    let (_, ending) = host.rsplit_once('.')?;
    // A file name such as "report.txt" is no website.
    const ENDINGS: &[&str] = &[
        "com", "org", "net", "edu", "gov", "io", "dev", "app", "ai", "co", "in", "uk", "de", "fr",
        "eu", "us", "ca", "au", "tv", "info", "me",
    ];
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '.';
    if !host.chars().all(plain)
        || host.starts_with(['.', '-'])
        || host.contains("..")
        || !ENDINGS.contains(&ending.to_ascii_lowercase().as_str())
        || bare.contains(|c: char| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    Some(open(&host.to_ascii_lowercase(), &format!("https://{bare}")))
}

fn open(name: &str, url: &str) -> Action {
    Action::OpenSite {
        name: name.into(),
        url: Redacted::new(url.into()),
    }
}

/// The words to look for in "search for cats" or "play the whale song", which
/// do not say where. `anything`: "find" counts too, which on a page may mean a
/// button.
pub fn asked_for(request: &str, anything: bool) -> Option<&str> {
    let s = crate::direct::plain(request);
    if plays(s) {
        let w = crate::videos::wanted(s).filter(crate::videos::Wanted::can_be_searched)?;
        return s.get(s.len() - w.said.len()..);
    }
    let verbs = ["search for ", "look up ", "look for ", "search "];
    let words = verbs
        .iter()
        .find_map(|v| cut_start(s, v))
        .or_else(|| cut_start(s, "find ").filter(|_| anything))?;
    // "search the page" is about this page.
    let here = ["the page", "this ", "my "]
        .iter()
        .any(|p| cut_start(words, p).is_some());
    let words = words.trim().trim_matches(['"', '\u{201c}', '\u{201d}']);
    (!here && !words.is_empty()).then_some(words)
}

/// Whether something is to run and not only to be found.
pub fn plays(request: &str) -> bool {
    let s = crate::direct::plain(request);
    ["play ", "watch "]
        .iter()
        .any(|v| cut_start(s, v).is_some())
}

/// A search on the site of this name.
pub fn search_on(name: &str, words: &str) -> Option<Action> {
    let (n, _, find) = known(name)?;
    find.map(|f| {
        open(
            &format!("{n} search"),
            &format!("{f}{}", encoded(words.trim())),
        )
    })
}

/// The site this browser window shows, when it is one of the known ones.
pub fn here(window: &WindowSnapshot) -> Option<&'static str> {
    let bar = window.elements.iter().find(|e| e.is_address_bar())?;
    let bare = |a: &str| {
        let a = a.trim().to_ascii_lowercase();
        let a = a.strip_prefix("https://").map(str::to_string).unwrap_or(a);
        a.strip_prefix("www.").map(str::to_string).unwrap_or(a)
    };
    if let Some(address) = bar.value.as_deref().filter(|a| a.contains('.')) {
        let address = bare(address);
        // The longest that fits: maps are at google.com too.
        let fits = |url: &str| {
            let site = bare(url);
            let site = site.trim_end_matches('/');
            address
                .strip_prefix(site)
                .is_some_and(|r| r.is_empty() || r.starts_with(['/', '?']))
        };
        return SITES
            .iter()
            .filter(|s| fits(s.1))
            .max_by_key(|s| s.1.len())
            .map(|s| s.0);
    }
    SITES
        .iter()
        .find(|s| {
            window.title.split(" - ").any(|t| {
                t.trim_start_matches(|c: char| "()0123456789 ".contains(c))
                    .trim()
                    == s.0
            })
        })
        .map(|s| s.0)
}

/// Whether the window shows this search already, by the address or the title.
pub fn shows(window: &WindowSnapshot, url: &Redacted<String>) -> bool {
    let words = |t: &str| dive_perception::shortlist::words(&decoded(t));
    let wanted = url
        .expose()
        .split_once('=')
        .map_or(Vec::new(), |(_, w)| words(w));
    let has = |t: &str| {
        let t = words(t);
        wanted.iter().all(|w| t.contains(w))
    };
    let address = window
        .elements
        .iter()
        .find(|e| e.is_address_bar())
        .and_then(|e| e.value.as_deref());
    address.is_some_and(|a| a.contains("/results") && has(a)) || has(&window.title)
}

fn decoded(text: &str) -> String {
    let b = text.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0);
    while i < b.len() {
        let hex = (b[i] == b'%')
            .then(|| text.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(hex.unwrap_or(if b[i] == b'+' { b' ' } else { b[i] }));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// "search YouTube for cats", "search for cats on YouTube", "play lofi on YouTube".
pub fn search(request: &str) -> Option<Action> {
    let (name, words) = if let Some(rest) =
        cut_start(request, "search ").filter(|r| cut_start(r, "for ").is_none())
    {
        let at = rest.to_ascii_lowercase().find(" for ")?;
        (&rest[..at], &rest[at + 5..])
    } else {
        let rest = ["search for ", "play ", "find ", "look up ", "watch "]
            .iter()
            .find_map(|v| cut_start(request, v))?;
        let at = rest.to_ascii_lowercase().rfind(" on ")?;
        (&rest[at + 4..], &rest[..at])
    };
    let (n, _, find) = known(name)?;
    let words = words.trim();
    (!words.is_empty())
        .then(|| find.map(|f| open(&format!("{n} search"), &format!("{f}{}", encoded(words)))))
        .flatten()
}

fn encoded(text: &str) -> String {
    text.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(a: Option<Action>) -> Option<(String, String)> {
        a.map(|a| {
            if let Action::OpenSite { name, url } = a {
                (name, url.into_inner())
            } else {
                panic!("{a:?}")
            }
        })
    }

    fn is(name: &str, url: &str) -> Option<(String, String)> {
        Some((name.into(), url.into()))
    }

    #[test]
    fn sites_by_name_and_by_address() {
        assert_eq!(
            at(site("youtube")),
            is("YouTube", "https://www.youtube.com/")
        );
        assert_eq!(
            at(site("You Tube")),
            is("YouTube", "https://www.youtube.com/")
        );
        assert_eq!(
            at(site("Example.com")),
            is("example.com", "https://Example.com")
        );
        assert_eq!(
            at(site("http://example.org/a?b=1")),
            is("example.org", "https://example.org/a?b=1")
        );
        for no in [
            "report.txt",
            "notepad",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "calc.exe",
            "a b.com",
            "C:\\x.com",
            "..com",
            "user@evil.com",
            "evil.com:80@x.com",
            "",
        ] {
            assert_eq!(site(no), None, "{no}");
        }
    }

    #[test]
    fn a_page_is_known_by_its_address_or_its_title() {
        use dive_core::{PatternFlags, Rect, Role, UiElement};
        let page = |title: &str, address: Option<&str>| WindowSnapshot {
            title: title.into(),
            elements: vec![UiElement {
                id: 0,
                role: Role::Edit,
                name: "Address and search bar".into(),
                value: address.map(Into::into),
                bounds: Rect::new(0, 0, 9, 9),
                enabled: true,
                is_password: false,
                patterns: PatternFlags::VALUE,
            }],
        };
        assert_eq!(
            here(&page("x", Some("https://www.youtube.com/watch?v=1"))),
            Some("YouTube")
        );
        assert_eq!(here(&page("x", Some("youtube.com"))), Some("YouTube"));
        assert_eq!(
            here(&page("x", Some("https://www.google.com/maps/place/Rome"))),
            Some("Google Maps")
        );
        assert_eq!(
            here(&page("YouTube", Some("https://www.youtube.com.evil.net/"))),
            None
        );
        assert_eq!(
            here(&page(
                "(1) cats - YouTube - Personal - Microsoft Edge",
                None
            )),
            Some("YouTube")
        );
        assert_eq!(here(&page("About YouTube videos - Notes", None)), None);
        assert_eq!(
            here(&WindowSnapshot {
                title: "YouTube".into(),
                elements: vec![]
            }),
            None,
            "no browser"
        );
        assert_eq!(
            asked_for("search for avengers doomsday trailer", false),
            Some("avengers doomsday trailer")
        );
        assert_eq!(
            asked_for("please play the whale song", false),
            Some("whale song")
        );
        for no in [
            "play the first video",
            "play",
            "search the page for cats",
            "find the settings",
            "scroll down",
        ] {
            assert_eq!(asked_for(no, false), None, "{no}");
        }
    }

    #[test]
    fn searches_put_the_words_in_the_address_and_nowhere_else() {
        let results = "https://www.youtube.com/results?search_query=";
        for request in [
            "search youtube for lofi & rain",
            "Search for lofi & rain on YouTube",
            "play lofi & rain on youtube",
        ] {
            assert_eq!(
                at(search(request)),
                is("YouTube search", &format!("{results}lofi%20%26%20rain")),
                "{request}"
            );
        }
        assert_eq!(
            at(search("play on and on on youtube")),
            is("YouTube search", &format!("{results}on%20and%20on"))
        );
        assert_eq!(
            at(search("search google for Grüße")),
            is(
                "Google search",
                "https://www.google.com/search?q=Gr%C3%BC%C3%9Fe"
            )
        );
        for no in [
            "play the next song",
            "search the text and swap one word for another",
            "search for my file",
            "play something on my phone",
            "search youtube for ",
            "watch tv on netflix",
        ] {
            assert_eq!(search(no), None, "{no}");
        }
        assert!(!format!("{:?}", search("search youtube for hunter2")).contains("hunter2"));
    }
}
