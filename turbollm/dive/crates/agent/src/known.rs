//! Things that are known beforehand and need no model: the pages of Windows
//! Settings and the buttons of the Calculator.

use crate::sums::Sum;
use dive_core::{Role, WindowSnapshot};
use dive_perception::shortlist::words;

/// A page of Windows Settings.
struct Page {
    /// "Open storage settings" and "Opened storage settings."
    name: &'static str,
    /// Its address.
    uri: &'static str,
    /// What leads there in the Settings window, the closest first.
    controls: &'static [&'static str],
    /// The request is about this page when it has all words of one of these.
    asked: &'static [&'static [&'static str]],
}

const PAGES: &[Page] = &[
    Page {
        name: "background settings",
        uri: "ms-settings:personalization-background",
        controls: &["Background", "Personalization"],
        asked: &[
            &["wallpaper"],
            &["desktop", "background"],
            &["desktop", "picture"],
            &["background", "picture"],
            &["background", "image"],
        ],
    },
    Page {
        name: "color settings",
        uri: "ms-settings:colors",
        controls: &["Colors", "Personalization"],
        asked: &[
            &["dark", "mode"],
            &["light", "mode"],
            &["dark", "theme"],
            &["accent", "color"],
            &["accent", "colour"],
        ],
    },
    Page {
        name: "lock screen settings",
        uri: "ms-settings:lockscreen",
        controls: &["Lock screen", "Personalization"],
        asked: &[&["lock", "screen"]],
    },
    Page {
        name: "bluetooth settings",
        uri: "ms-settings:bluetooth",
        controls: &["Bluetooth & devices"],
        asked: &[
            &["pair"],
            &["bluetooth"],
            &["connect", "headphones"],
            &["connect", "earbuds"],
            &["connect", "headset"],
        ],
    },
    Page {
        name: "printers settings",
        uri: "ms-settings:printers",
        controls: &["Printers & scanners", "Bluetooth & devices"],
        asked: &[&["printer"], &["printers"], &["scanner"]],
    },
    Page {
        name: "installed apps settings",
        uri: "ms-settings:appsfeatures",
        controls: &["Installed apps", "Apps"],
        asked: &[
            &["uninstall"],
            &["remove", "program"],
            &["remove", "programs"],
            &["remove", "app"],
            &["remove", "apps"],
            &["installed", "programs"],
            &["installed", "apps"],
        ],
    },
    Page {
        name: "default apps settings",
        uri: "ms-settings:defaultapps",
        controls: &["Default apps", "Apps"],
        asked: &[
            &["default", "browser"],
            &["default", "app"],
            &["default", "apps"],
            &["default", "program"],
        ],
    },
    Page {
        name: "startup apps settings",
        uri: "ms-settings:startupapps",
        controls: &["Startup", "Apps"],
        asked: &[
            &["startup", "apps"],
            &["startup", "programs"],
            &["programs", "startup"],
            &["programs", "start"],
            &["apps", "start"],
            &["open", "automatically"],
            &["start", "automatically"],
            &["opening", "automatically"],
            &["starting", "automatically"],
        ],
    },
    Page {
        name: "storage settings",
        uri: "ms-settings:storagesense",
        controls: &["Storage", "System"],
        asked: &[
            &["storage"],
            &["disk", "space"],
            &["free", "space"],
            &["space", "left"],
        ],
    },
    Page {
        name: "display settings",
        uri: "ms-settings:display",
        controls: &["Display", "System"],
        asked: &[
            &["brightness"],
            &["brighter"],
            &["resolution"],
            &["night", "light"],
            &["screen", "dark"],
            &["screen", "bright"],
            &["screen", "brightness"],
            &["screen", "darker"],
            &["screen", "dim"],
        ],
    },
    Page {
        name: "sound settings",
        uri: "ms-settings:sound",
        controls: &["Sound", "System"],
        asked: &[
            &["volume"],
            &["microphone"],
            &["speakers"],
            &["sound", "output"],
        ],
    },
    Page {
        name: "notifications settings",
        uri: "ms-settings:notifications",
        controls: &["Notifications", "System"],
        asked: &[&["notifications"], &["disturb"]],
    },
    Page {
        name: "power settings",
        uri: "ms-settings:powersleep",
        controls: &["Power & battery", "Power", "System"],
        asked: &[
            &["battery"],
            &["power", "saving"],
            &["go", "sleep"],
            &["power", "mode"],
        ],
    },
    Page {
        name: "Wi-Fi settings",
        uri: "ms-settings:network-wifi",
        controls: &["Wi-Fi", "Network & internet"],
        asked: &[&["wifi"], &["wireless", "network"]],
    },
    Page {
        name: "date and time settings",
        uri: "ms-settings:dateandtime",
        controls: &["Date & time", "Time & language"],
        asked: &[&["clock"], &["time", "zone"], &["date", "time"]],
    },
    Page {
        name: "language settings",
        uri: "ms-settings:regionlanguage",
        controls: &["Language & region", "Time & language"],
        asked: &[&["language"], &["keyboard", "layout"]],
    },
    Page {
        name: "sign-in settings",
        uri: "ms-settings:signinoptions",
        controls: &["Sign-in options", "Accounts"],
        asked: &[
            &["fingerprint"],
            &["change", "pin"],
            &["change", "password"],
            &["sign", "options"],
        ],
    },
    Page {
        name: "text size settings",
        uri: "ms-settings:easeofaccess-display",
        controls: &["Text size", "Accessibility"],
        asked: &[
            &["text", "bigger"],
            &["text", "larger"],
            &["text", "size"],
            &["text", "small"],
            &["text", "tiny"],
            &["text", "read"],
            &["font", "size"],
            &["font", "bigger"],
            &["font", "small"],
            &["letters", "small"],
            &["letters", "bigger"],
            &["words", "small"],
        ],
    },
    Page {
        name: "Windows Update settings",
        uri: "ms-settings:windowsupdate",
        controls: &["Windows Update"],
        asked: &[
            &["updates"],
            &["windows", "update"],
            &["latest", "windows"],
            &["newest", "windows"],
        ],
    },
    Page {
        name: "about settings",
        uri: "ms-settings:about",
        controls: &["About", "System"],
        asked: &[&["ram"], &["pc", "name"], &["about", "pc"]],
    },
];

/// The names and addresses of the pages, for opening them.
pub fn settings_pages() -> impl Iterator<Item = (&'static str, &'static str)> {
    PAGES.iter().map(|p| (p.name, p.uri))
}

fn is_settings(window: &WindowSnapshot) -> bool {
    window.title.trim().trim_end_matches('\u{200b}') == "Settings"
}

/// The page this request is about, asked for in Windows Settings or where no
/// window with controls is open. In any other program the words may mean that program.
fn page(window: &WindowSnapshot, request: &str) -> Option<&'static Page> {
    let bare = !window
        .elements
        .iter()
        .any(|e| e.role.is_actionable() && !e.name.trim().is_empty());
    if !is_settings(window) && !bare {
        return None;
    }
    let said = words(request);
    let mut fits = PAGES.iter().filter_map(|p| {
        let most = p
            .asked
            .iter()
            .filter(|all| all.iter().all(|w| said.iter().any(|s| s == w)))
            .map(|all| all.len())
            .max()?;
        Some((most, p))
    });
    // The one that more words speak for. Two that are as likely: ask the model.
    let (mut best, mut tied) = (fits.next()?, false);
    for f in fits {
        if f.0 >= best.0 {
            tied = f.0 == best.0;
            if !tied {
                best = f;
            }
        }
    }
    // On the page itself the request is about something in it.
    (!tied && !is_there(window, best.1)).then_some(best.1)
}

/// Whether the Settings window shows this page: its entry in the list on the
/// left is the chosen one, or the title above the page says so.
fn is_there(window: &WindowSnapshot, page: &Page) -> bool {
    let first = page.controls[0];
    window.elements.iter().any(|e| {
        let chosen = page.controls.len() == 1
            && e.role == Role::ListItem
            && e.value.as_deref() == Some("selected");
        (chosen || e.role == Role::Text) && e.name.trim() == first
    }) && !window
        .elements
        .iter()
        .any(|e| e.role == Role::Button && e.name.trim().starts_with(first))
}

/// The title of the snapshot when no window is open.
pub const NO_WINDOW: &str = "No window";

pub fn settings_page(window: &WindowSnapshot, request: &str) -> Option<&'static str> {
    page(window, request).map(|p| p.name)
}

/// The same for a question, "which programs start with my PC": only when
/// nothing on this page is about it already.
pub fn settings_page_for_question(window: &WindowSnapshot, asked: &str) -> Option<&'static str> {
    let p = page(window, asked)?;
    let said = words(asked);
    let there = window.elements.iter().any(|e| {
        let name = words(&e.name);
        p.asked
            .iter()
            .filter(|all| all.iter().all(|w| said.iter().any(|s| s == w)))
            .any(|all| all.iter().all(|w| name.iter().any(|n| n == w)))
    });
    (!there).then_some(p.name)
}

/// The control in the Settings window that leads to the page, for pointing
/// at. A card's name goes on with a description, so its start counts.
pub fn way_to_page(window: &WindowSnapshot, request: &str) -> Option<u32> {
    let p = page(window, request)?;
    let usable = |e: &&dive_core::UiElement| {
        e.enabled
            && matches!(
                e.role,
                Role::Button | Role::ListItem | Role::Link | Role::TabItem
            )
    };
    p.controls.iter().find_map(|c| {
        let named = |whole: bool| {
            window.elements.iter().filter(usable).find(|e| {
                let n = e.name.trim();
                if whole {
                    n == *c
                } else {
                    n.strip_prefix(c).is_some_and(|r| r.starts_with(' ')) && e.role == Role::Button
                }
            })
        };
        named(true).or_else(|| named(false)).map(|e| e.id)
    })
}

/// "work out 25 times 4" as clicks in the Calculator, when that is the window
/// and it has all the buttons.
pub fn sum(window: &WindowSnapshot, sum: &Sum) -> Option<Vec<String>> {
    let button = |key: &str| {
        let names = KEYS.iter().find(|names| names[0] == key)?;
        names.iter().find(|n| {
            window.elements.iter().any(|e| {
                matches!(e.role, Role::Button | Role::Switch) && e.enabled && e.name.trim() == **n
            })
        })
    };
    let equals = format!("click \"{}\"", button("Equals")?);
    let clicks: Option<Vec<String>> = sum
        .buttons()?
        .into_iter()
        .map(|k| Some(format!("click \"{}\"", button(k)?)))
        .collect();
    // What was entered before does not count: after "Equals" a digit starts
    // anew. Esc would do too, but it is this app's own key for "stop", and
    // "Clear" is a word that waits for the user's consent.
    Some(
        std::iter::once(equals)
            .filter(|_| is_unfinished(window))
            .chain(clicks?)
            .collect(),
    )
}

/// Whether the Calculator waits for the rest of a sum. After a finished one
/// "Equals" would do its last step again.
fn is_unfinished(window: &WindowSnapshot) -> bool {
    let expression = window
        .elements
        .iter()
        .find_map(|e| e.name.trim().strip_prefix("Expression is"))
        .map(str::trim)
        .filter(|e| !e.is_empty());
    match expression {
        Some(e) => !e.ends_with('='),
        None => shown_result(window).as_deref() != Some("0"),
    }
}

/// Whether this is a calculator, by its buttons.
pub fn is_calculator(window: &WindowSnapshot) -> bool {
    let telling = ["Equals", "Plus", "Multiply by", "Divide by"];
    KEYS.iter()
        .filter(|names| telling.contains(&names[0]))
        .all(|names| {
            window
                .elements
                .iter()
                .any(|e| names.contains(&e.name.trim()))
        })
}

/// The buttons as Windows names them, and as others do.
const KEYS: &[&[&str]] = &[
    &["Zero", "0"],
    &["One", "1"],
    &["Two", "2"],
    &["Three", "3"],
    &["Four", "4"],
    &["Five", "5"],
    &["Six", "6"],
    &["Seven", "7"],
    &["Eight", "8"],
    &["Nine", "9"],
    &["Decimal separator", "."],
    &["Plus", "+"],
    &["Minus", "-", "\u{2212}"],
    &["Multiply by", "*", "\u{d7}"],
    &["Divide by", "/", "\u{f7}"],
    &["Equals", "="],
];

/// What the Calculator's display says.
pub fn shown_result(window: &WindowSnapshot) -> Option<String> {
    window
        .elements
        .iter()
        .find_map(|e| e.name.trim().strip_prefix("Display is "))
        .map(|n| n.trim().to_string())
}

/// Whether the words mean the browser's own field for addresses.
pub fn means_address_bar(field: &str) -> bool {
    words(field)
        .iter()
        .any(|w| matches!(w.as_str(), "address" | "url" | "addressbar"))
}

/// The buttons every window has. `None` of them does what a request about the
/// window's content asks for.
pub fn is_window_button(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    let first = n.split(' ').next().unwrap_or("");
    [
        "minimize",
        "minimise",
        "maximize",
        "maximise",
        "restore",
        "restore down",
        "close",
        "system",
    ]
    .contains(&n.as_str())
        || matches!(first, "minimize" | "minimise" | "maximize" | "maximise")
}

/// Whether the request may be about the window itself.
pub fn about_the_window(request: &str) -> bool {
    words(request).iter().any(|w| {
        matches!(
            w.as_str(),
            "window"
                | "close"
                | "quit"
                | "exit"
                | "minimize"
                | "minimise"
                | "maximize"
                | "maximise"
                | "restore"
                | "shrink"
                | "fullscreen"
                | "hide"
                | "away"
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_core::{PatternFlags, Rect, UiElement};

    fn window(title: &str, items: &[(Role, &str)]) -> WindowSnapshot {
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
            title: title.into(),
            elements,
        }
    }

    #[test]
    fn requests_about_windows_settings_find_their_page() {
        let w = window(
            "Settings",
            &[(Role::ListItem, "System"), (Role::ListItem, "Apps")],
        );
        for (request, page) in [
            ("I want to change my wallpaper", Some("background settings")),
            (
                "take me to where I pair my headphones",
                Some("bluetooth settings"),
            ),
            (
                "where do I uninstall programs",
                Some("installed apps settings"),
            ),
            ("show me how much storage is left", Some("storage settings")),
            ("make the text bigger", Some("text size settings")),
            ("the text is too small to read", Some("text size settings")),
            ("my screen is too bright at night", Some("display settings")),
            ("change the lock screen background picture", None),
            ("connect my phone", None),
            ("click Apps", None),
        ] {
            assert_eq!(settings_page(&w, request), page, "{request}");
        }
        // There already: what is meant is in the page.
        let mut there = window(
            "Settings",
            &[
                (Role::ListItem, "Bluetooth & devices"),
                (Role::Button, "Add device"),
            ],
        );
        assert_eq!(
            settings_page(&there, "add a bluetooth device"),
            Some("bluetooth settings")
        );
        there.elements[0].value = Some("selected".into());
        assert_eq!(settings_page(&there, "add a bluetooth device"), None);
        let storage = window(
            "Settings",
            &[(Role::Text, "Storage"), (Role::Button, "Temporary files")],
        );
        assert_eq!(settings_page(&storage, "free up storage"), None);
        assert_eq!(
            settings_page(
                &window("Notepad", &[(Role::Button, "Storage")]),
                "show me the storage"
            ),
            None,
            "another program"
        );
        assert_eq!(
            settings_page(&window(NO_WINDOW, &[]), "change my wallpaper"),
            Some("background settings")
        );
        assert_eq!(
            settings_page_for_question(&w, "which programs start when I turn on my PC"),
            Some("startup apps settings")
        );
        assert_eq!(
            settings_page_for_question(
                &window("Settings", &[(Role::Switch, "Bluetooth")]),
                "is bluetooth on"
            ),
            None,
            "it can be read right here"
        );
        assert!(settings_pages().all(|(_, uri)| uri.starts_with("ms-settings:")));
    }

    #[test]
    fn the_way_to_a_page_is_the_closest_control_there_is() {
        let home = window(
            "Settings",
            &[
                (Role::ListItem, "System"),
                (Role::ListItem, "Personalization"),
                (Role::Button, "Display"),
            ],
        );
        assert_eq!(way_to_page(&home, "change my wallpaper"), Some(1));
        let inside = window(
            "Settings",
            &[
                (Role::ListItem, "Personalization"),
                (
                    Role::Button,
                    "Background Background image, color, slideshow",
                ),
            ],
        );
        assert_eq!(way_to_page(&inside, "change my wallpaper"), Some(1));
        assert_eq!(way_to_page(&home, "uninstall a program"), None);
    }

    #[test]
    fn equals_comes_first_only_when_a_sum_is_unfinished() {
        let mut names: Vec<(Role, &str)> = KEYS.iter().map(|n| (Role::Button, n[0])).collect();
        names.extend([(Role::Text, "Expression is "), (Role::Text, "Display is 0")]);
        let mut w = window("Calculator", &names);
        let first = |w: &WindowSnapshot| {
            sum(w, &crate::sums::read("9 times 9").unwrap()).unwrap()[0].clone()
        };
        assert!(is_calculator(&w));
        assert_eq!(first(&w), "click \"Nine\"");
        for (expression, display, begins) in [
            ("Expression is 25 \u{d7} 4=", "Display is 100", "Nine"),
            ("Expression is 25 \u{d7}", "Display is 25", "Equals"),
            ("Expression is ", "Display is 25", "Equals"),
            ("Expression is 5 \u{2212} 5=", "Display is 0", "Nine"),
        ] {
            let n = w.elements.len();
            (w.elements[n - 2].name, w.elements[n - 1].name) = (expression.into(), display.into());
            assert_eq!(
                first(&w),
                format!("click \"{begins}\""),
                "{expression} {display}"
            );
        }
        assert_eq!(
            sum(
                &window("Shop", &[(Role::Button, "Seven")]),
                &crate::sums::read("25 times 4").unwrap()
            ),
            None
        );
    }

    #[test]
    fn window_buttons_and_address_bars_are_told_from_the_rest() {
        for yes in ["Minimize", "Minimize Settings", "Close", "Restore"] {
            assert!(is_window_button(yes), "{yes}");
        }
        for no in [
            "Close tab",
            "Close account",
            "Restore from backup",
            "System settings",
        ] {
            assert!(!is_window_button(no), "{no}");
        }
    }
}
