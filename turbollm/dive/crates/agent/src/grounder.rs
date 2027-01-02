//! Tier 2: finds a thing in the picture of a window.
//!
//! The picture is made smaller, the model is asked first whether the thing is
//! there at all and then where, and the answer is turned back into a place on
//! the screen. Behind a trait, so that a model made only for pointing can
//! take over later.

use async_trait::async_trait;
use dive_core::{PatternFlags, Picture, Rect, Result, Role, UiElement, WindowSnapshot};
use dive_perception::ocr::TextSeen;
use dive_runtime::{ImageData, LocateRequest, ModelRuntime};

/// The most pixels the model is shown. Its work grows with them, and it
/// points no better with more; see `docs/pointing.md`.
pub const MOST_PIXELS: f64 = 1100.0 * 1000.0;

#[async_trait]
pub trait Grounder: Send + Sync {
    /// Where `what` is on the screen, or `None` when it is not in the picture.
    async fn find(&self, picture: &Picture, what: &str) -> Result<Option<(i32, i32)>>;
}

/// The model that also makes the choices.
pub struct ByModel<'a>(pub &'a dyn ModelRuntime);

#[async_trait]
impl Grounder for ByModel<'_> {
    async fn find(&self, picture: &Picture, what: &str) -> Result<Option<(i32, i32)>> {
        let small = shrink(picture, MOST_PIXELS);
        let image = ImageData::png(
            dive_runtime::image::encode_rgb(&small.rgb, small.width, small.height)?,
            small.width,
            small.height,
        );
        let found = self
            .0
            .locate(LocateRequest {
                image,
                target: what.into(),
            })
            .await?;
        Ok(found.point.map(|p| small.to_screen(p.x, p.y)))
    }
}

/// The same part of the screen in at most this many pixels.
pub fn shrink(picture: &Picture, most: f64) -> Picture {
    let scale = (most / (f64::from(picture.width) * f64::from(picture.height))).sqrt();
    if scale >= 1.0 {
        return picture.clone();
    }
    let to = |v: u32| ((f64::from(v) * scale).round() as u32).max(1);
    let (w, h) = (to(picture.width), to(picture.height));
    // Halved first where that is possible: taking only every third pixel
    // would break thin lines up.
    let (mut rgb, mut from) = (
        std::borrow::Cow::Borrowed(&picture.rgb),
        (picture.width, picture.height),
    );
    while from.0 >= 2 * w && from.1 >= 2 * h {
        let half = (from.0 / 2, from.1 / 2);
        rgb = std::borrow::Cow::Owned(dive_core::picture::resize(
            &rgb, from.0, from.1, half.0, half.1,
        ));
        from = half;
    }
    Picture {
        rgb: dive_core::picture::resize(&rgb, from.0, from.1, w, h),
        width: w,
        height: h,
        at: picture.at,
    }
}

/// Side of the box drawn around a place that has no known edges.
const AROUND: i32 = 48;

/// What is at the place that was found: the control there, or the text
/// there, or else a small box around it that carries the user's own words.
/// The text matters for safety: a red button that reads "Delete" must be
/// judged as that, whatever it was called in the request. Adds it to the
/// window and returns its number.
pub fn put_in(
    window: &mut WindowSnapshot,
    texts: &[TextSeen],
    (x, y): (i32, i32),
    whole: Rect,
    words: &str,
) -> u32 {
    let area = |r: &Rect| i64::from(r.w) * i64::from(r.h);
    // A control that fills most of the window says nothing about the place.
    let control = window
        .elements
        .iter()
        .filter(|e| {
            e.role.is_actionable()
                && e.enabled
                && !e.name.trim().is_empty()
                && e.bounds.contains(x, y)
                && area(&e.bounds) * 8 < area(&whole)
        })
        .min_by_key(|e| area(&e.bounds));
    if let Some(e) = control {
        return e.id;
    }
    let id = window.elements.iter().map(|e| e.id + 1).max().unwrap_or(0);
    let near =
        |r: &Rect| Rect::new(r.x - r.h / 2, r.y - r.h / 2, r.w + r.h, r.h * 2).contains(x, y);
    let text = texts
        .iter()
        .filter(|t| near(&t.bounds))
        .min_by_key(|t| area(&t.bounds));
    let around = Rect::new(x - AROUND / 2, y - AROUND / 2, AROUND, AROUND);
    let (role, name, bounds) = match text {
        None => (Role::Image, words.to_string(), around),
        Some(t) => {
            // Its middle may be far from the place: a row of round colours
            // is easily read as letters. So only the part around the place.
            let half = (x - t.bounds.x)
                .min(t.bounds.x + t.bounds.w - x)
                .max(t.bounds.h / 2);
            let on_it = Rect::new(x - half, t.bounds.y, 2 * half, t.bounds.h);
            if !t.bounds.contains(x, y) {
                // The edge of a button with this text, or a colour with its
                // label beside it.
                (
                    Role::Image,
                    format!("{words} (next to \u{201c}{}\u{201d})", t.text),
                    around,
                )
            } else if share_a_word(&t.text, words) {
                (Role::Text, t.text.clone(), on_it)
            } else {
                // Not what the user said, so the user is asked.
                (
                    Role::Image,
                    format!("{words} (\u{201c}{}\u{201d})", t.text),
                    on_it,
                )
            }
        }
    };
    window.elements.push(UiElement {
        id,
        role,
        name,
        value: None,
        bounds,
        enabled: true,
        is_password: false,
        patterns: PatternFlags::SEEN,
    });
    id
}

fn share_a_word(a: &str, b: &str) -> bool {
    let words = |s: &str| -> Vec<String> {
        s.to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.chars().count() > 2 && !matches!(*w, "the" | "and" | "for"))
            .map(str::to_string)
            .collect()
    };
    let b = words(b);
    words(a).iter().any(|w| b.contains(w))
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_runtime::FakeRuntime;

    fn picture(w: u32, h: u32, at: Rect) -> Picture {
        Picture::new(vec![200; (w * h * 3) as usize], w, h, at).unwrap()
    }

    #[tokio::test]
    async fn a_place_in_the_small_picture_is_found_on_the_screen() {
        for (w, h, at) in [
            (1280, 800, Rect::new(0, 0, 1280, 800)),
            // 150% on a second monitor to the left.
            (2880, 1800, Rect::new(-2880, 120, 2880, 1800)),
            // A picture that has fewer pixels than its part of the screen.
            (1280, 800, Rect::new(300, 50, 1920, 1200)),
        ] {
            let p = picture(w, h, at);
            let small = shrink(&p, MOST_PIXELS);
            assert!(f64::from(small.width * small.height) <= MOST_PIXELS * 1.01);
            // The model says: a quarter from the left, three quarters down.
            let rt = FakeRuntime::new().with_point(small.width / 4, small.height * 3 / 4);
            let (x, y) = ByModel(&rt).find(&p, "it").await.unwrap().unwrap();
            assert!(
                (x - (at.x + at.w / 4)).abs() <= 3 && (y - (at.y + at.h * 3 / 4)).abs() <= 3,
                "{x},{y} in {at:?}"
            );
        }
    }

    #[test]
    fn what_is_at_the_place_decides_what_it_is_called() {
        let whole = Rect::new(0, 0, 1000, 800);
        let page = UiElement {
            id: 0,
            role: Role::ListItem,
            name: "page".into(),
            value: None,
            bounds: whole,
            enabled: true,
            is_password: false,
            patterns: PatternFlags::INVOKE,
        };
        let play = UiElement {
            id: 1,
            name: "Play".into(),
            role: Role::Button,
            bounds: Rect::new(100, 100, 40, 40),
            ..page.clone()
        };
        let texts = [TextSeen {
            text: "Delete all".into(),
            bounds: Rect::new(300, 100, 80, 14),
        }];
        let mut w = WindowSnapshot {
            title: "W".into(),
            elements: vec![page, play],
        };
        assert_eq!(
            put_in(&mut w, &texts, (110, 120), whole, "the start sign"),
            1,
            "a control is used as a control"
        );
        let id = put_in(&mut w, &texts, (310, 105), whole, "the delete button");
        assert_eq!(
            w.element(id).map(|e| (e.name.as_str(), e.role)),
            Some(("Delete all", Role::Text))
        );
        assert!(
            w.element(id)
                .is_some_and(|e| (e.bounds.x + e.bounds.w / 2 - 310).abs() <= 1),
            "the click stays where the model pointed"
        );
        let id = put_in(&mut w, &texts, (310, 105), whole, "start over");
        assert_eq!(
            w.element(id).map(|e| (e.name.as_str(), e.role)),
            Some(("start over (\u{201c}Delete all\u{201d})", Role::Image)),
            "text that the user did not say leads to the card"
        );
        let id = put_in(&mut w, &texts, (310, 95), whole, "red button");
        assert_eq!(
            w.element(id)
                .map(|e| (e.name.as_str(), e.role, e.bounds.contains(310, 95))),
            Some((
                "red button (next to \u{201c}Delete all\u{201d})",
                Role::Image,
                true
            ))
        );
        let id = put_in(&mut w, &texts, (700, 500), whole, "red button");
        assert_eq!(
            w.element(id).map(|e| (e.name.as_str(), e.role, e.bounds)),
            Some(("red button", Role::Image, Rect::new(676, 476, 48, 48)))
        );
    }
}
