//! Orders a window's controls by how likely they are what was asked for, so
//! that the model only ever sees the best few.

use dive_core::{Role, UiElement, WindowSnapshot};
use rapidfuzz::fuzz;

/// Words that say nothing about which control is meant.
const EMPTY_WORDS: &[&str] = &[
    "a", "an", "the", "this", "that", "these", "my", "me", "i", "im", "it", "its", "is", "are",
    "be", "to", "of", "in", "on", "for", "and", "or", "with", "from", "at", "by", "please", "can",
    "could", "you", "want", "would", "like", "do", "does", "dont", "not", "so", "just", "now",
    "some", "up", "out", "click", "press", "button",
];

/// Lower case, no punctuation, and "Wi-Fi" written as "wifi".
pub fn words(text: &str) -> Vec<String> {
    let joined: String = text
        .to_lowercase()
        .chars()
        .filter(|c| !matches!(c, '-' | '\'' | '\u{2019}' | '&'))
        .collect();
    joined
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// How alike two words are, 0 to 1, counting only real likeness.
fn alike(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let shared = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count();
    let shorter = a.chars().count().min(b.chars().count());
    // print / printing, bookmark / bookmarks, setting / settings
    if shared >= 4 && shared + 2 >= shorter {
        return 0.85;
    }
    let r = fuzz::ratio(a.chars(), b.chars());
    if shorter >= 4 && r >= 0.8 { 0.7 } else { 0.0 }
}

fn usable(e: &UiElement) -> bool {
    e.enabled && e.can_be_meant() && !e.name.trim().is_empty()
}

/// Every control that could be used, the most likely first. Controls that
/// share no word with the request keep the window's order at the end, with
/// long lists of similar items last.
pub fn ranked(window: &WindowSnapshot, request: &str) -> Vec<UiElement> {
    let asked: Vec<String> = words(request)
        .into_iter()
        .filter(|w| !EMPTY_WORDS.contains(&w.as_str()))
        .collect();
    let usable: Vec<(&UiElement, Vec<String>)> = window
        .elements
        .iter()
        .filter(|e| usable(e))
        .map(|e| (e, words(&e.name)))
        .collect();
    // A word that half the window has in common tells little.
    let weight: Vec<f64> = asked
        .iter()
        .map(|w| {
            let has = usable
                .iter()
                .filter(|(_, n)| n.iter().any(|x| alike(w, x) > 0.0))
                .count();
            1.0 / (1.0 + has as f64).ln_1p()
        })
        .collect();
    let mut scored: Vec<(f64, &UiElement)> = usable
        .iter()
        .map(|(e, name)| {
            let hit: f64 = asked
                .iter()
                .zip(&weight)
                .map(|(w, k)| k * name.iter().map(|x| alike(w, x)).fold(0.0, f64::max))
                .sum();
            // Of two controls with the same words, the one that says less besides them.
            let covered = name
                .iter()
                .filter(|x| asked.iter().any(|w| alike(w, x) > 0.0))
                .count() as f64
                / name.len().max(1) as f64;
            let base = if matches!(e.role, Role::ListItem | Role::TreeItem) {
                0.0
            } else {
                0.01
            };
            (hit + 0.2 * covered + base, *e)
        })
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    scored.into_iter().map(|(_, e)| e.clone()).collect()
}

/// The controls worth asking about, in the window's own order and at most
/// `limit` of them. Keeping the order means that the same window gives the
/// engine the same text again, whatever the request.
pub fn worth_asking(window: &WindowSnapshot, request: &str, limit: usize) -> WindowSnapshot {
    let mut elements: Vec<UiElement> = window
        .elements
        .iter()
        .filter(|e| usable(e))
        .cloned()
        .collect();
    if elements.len() > limit {
        let best: std::collections::BTreeSet<u32> = ranked(window, request)
            .iter()
            .take(limit)
            .map(|e| e.id)
            .collect();
        elements.retain(|e| best.contains(&e.id));
    }
    WindowSnapshot {
        title: window.title.clone(),
        elements,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_core::{PatternFlags, Rect};

    fn window(names: &[&str]) -> WindowSnapshot {
        let elements = names
            .iter()
            .enumerate()
            .map(|(i, n)| UiElement {
                id: i as u32,
                role: Role::Button,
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

    fn first(w: &WindowSnapshot, request: &str) -> String {
        ranked(w, request)[0].name.clone()
    }

    #[test]
    fn shared_words_come_first_and_the_closest_name_before_a_longer_one() {
        let w = window(&[
            "Open",
            "Print preview",
            "Wi-Fi settings",
            "Wi-Fi",
            "Print",
            "Bookmark this page",
        ]);
        assert_eq!(first(&w, "switch the wifi off"), "Wi-Fi");
        assert_eq!(first(&w, "start printing"), "Print");
        assert_eq!(first(&w, "add it to my bookmarks"), "Bookmark this page");
        assert_eq!(first(&w, "show a preview"), "Print preview");
    }

    #[test]
    fn a_rare_word_counts_more_than_a_common_one() {
        let w = window(&[
            "Notification settings",
            "Sound settings",
            "Display settings",
            "Battery",
        ]);
        assert_eq!(first(&w, "settings for the battery"), "Battery");
    }

    #[test]
    fn controls_that_cannot_be_used_are_left_out() {
        let mut w = window(&["Save", "Save", "  ", "Save the date"]);
        w.elements[0].enabled = false;
        w.elements[3].role = Role::Text;
        assert_eq!(
            ranked(&w, "save").iter().map(|e| e.id).collect::<Vec<_>>(),
            [1]
        );
    }

    #[test]
    fn only_a_very_long_window_is_cut_and_its_order_is_kept() {
        let names: Vec<String> = (0..30)
            .map(|i| format!("Item number {i}"))
            .chain(["Empty the bin".to_string()])
            .collect();
        let w = window(&names.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(worth_asking(&w, "empty the bin", 40), w);
        let cut = worth_asking(&w, "empty the bin", 10);
        assert_eq!(cut.elements.len(), 10);
        assert_eq!(cut.elements.last().unwrap().name, "Empty the bin");
        assert!(cut.elements.is_sorted_by_key(|e| e.id));
    }
}
