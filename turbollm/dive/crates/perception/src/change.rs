//! Whether two pictures of a window show the same.

use dive_core::{Picture, Rect};

/// A colour may drift by this much, as in a fading highlight's last steps.
const SAME: u8 = 24;
/// Fewer changed pixels than this are a blinking text cursor, not a change.
const CURSOR: usize = 100;

fn differ(a: &Picture, b: &Picture, [left, top, right, bottom]: [u32; 4]) -> usize {
    let row = |p: &Picture, y: u32| {
        let start = (y as usize * p.width as usize + left as usize) * 3;
        start..start + (right - left) as usize * 3
    };
    (top..bottom)
        .map(|y| {
            let (one, other) = (&a.rgb[row(a, y)], &b.rgb[row(b, y)]);
            if one == other {
                return 0;
            }
            one.as_chunks::<3>()
                .0
                .iter()
                .zip(other.as_chunks::<3>().0)
                .filter(|(p, q)| p.iter().zip(*q).any(|(x, y)| x.abs_diff(*y) > SAME))
                .count()
        })
        .sum()
}

fn same_frame(a: &Picture, b: &Picture) -> bool {
    (a.width, a.height, a.at) == (b.width, b.height, b.at)
}

/// The share of the picture that is different, 0 to 1. A window that was
/// moved or resized is different all over.
pub fn share_changed(a: &Picture, b: &Picture) -> f32 {
    if !same_frame(a, b) {
        return 1.0;
    }
    let n = differ(a, b, [0, 0, a.width, a.height]);
    if n < CURSOR {
        0.0
    } else {
        n as f32 / (a.width as f32 * a.height as f32)
    }
}

/// Whether this part of the screen still shows what it did.
pub fn still_there(before: &Picture, now: &Picture, place: Rect) -> bool {
    let Some(part) = before.pixels_of(place).filter(|_| same_frame(before, now)) else {
        return false;
    };
    let size = (part[2] - part[0]) as usize * (part[3] - part[1]) as usize;
    // A pointer over it lights a button up a little; another button in its
    // place changes far more.
    differ(before, now, part) * 5 < size
}

/// Whether anything clearly changed at this place, such as a small star that
/// was filled in. Finer than [`still_there`].
pub fn changed_at(before: &Picture, now: &Picture, place: Rect) -> bool {
    let Some(part) = before.pixels_of(place).filter(|_| same_frame(before, now)) else {
        return true;
    };
    differ(before, now, part) >= CURSOR
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(paint: impl Fn(u32, u32) -> u8) -> Picture {
        let rgb = (0..200)
            .flat_map(|y| (0..300).map(move |x| (x, y)))
            .flat_map(|(x, y)| [paint(x, y); 3])
            .collect();
        Picture::new(rgb, 300, 200, Rect::new(50, 60, 300, 200)).unwrap()
    }

    #[test]
    fn a_blinking_cursor_is_no_change_and_a_new_panel_is() {
        let blank = picture(|_, _| 240);
        assert_eq!(share_changed(&blank, &blank), 0.0);
        assert_eq!(
            share_changed(
                &blank,
                &picture(|x, y| if x < 2 && y < 30 { 0 } else { 240 })
            ),
            0.0
        );
        assert_eq!(
            share_changed(&blank, &picture(|_, _| 230)),
            0.0,
            "a slight fade"
        );
        assert_eq!(
            share_changed(&blank, &picture(|x, _| if x < 150 { 0 } else { 240 })),
            0.5
        );
        let moved = Picture {
            at: Rect::new(51, 60, 300, 200),
            ..blank.clone()
        };
        assert_eq!(share_changed(&blank, &moved), 1.0);
    }

    #[test]
    fn a_place_counts_as_gone_when_something_else_is_there() {
        let place = Rect::new(150, 110, 40, 40);
        let button = |x: u32, y: u32| {
            if (110..130).contains(&x) && (60..80).contains(&y) {
                0
            } else {
                240
            }
        };
        let before = picture(button);
        assert!(still_there(&before, &before, place));
        assert!(
            still_there(
                &before,
                &picture(|x, y| if x > 200 { 9 } else { button(x, y) }),
                place
            ),
            "a change elsewhere"
        );
        assert!(!still_there(&before, &picture(|_, _| 240), place));
        assert!(!still_there(&before, &before, Rect::new(1000, 0, 9, 9)));
        // A small sign that was filled in: the same place, but changed.
        let filled = picture(|x, y| {
            if (112..124).contains(&x) && (62..74).contains(&y) {
                120
            } else {
                button(x, y)
            }
        });
        assert!(
            still_there(&before, &filled, place)
                && changed_at(&before, &filled, place)
                && !changed_at(&before, &before, place)
        );
    }
}
