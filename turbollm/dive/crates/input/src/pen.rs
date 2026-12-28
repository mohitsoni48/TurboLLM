//! How the pen goes along a line, for every system.

use std::time::Duration;

/// Between two places on the way.
const GOES: Duration = Duration::from_millis(6);
/// At the ends and at corners. A program takes the pointer's place once for
/// every picture it shows, so a corner that is passed quickly is cut off.
const RESTS: Duration = Duration::from_millis(45);

/// Where a line bends: long enough for one picture, or a small circle comes
/// out with six corners.
const BENDS: Duration = Duration::from_millis(17);

/// Every place to go to, and how long to stay there.
pub fn along(points: &[(i32, i32)]) -> Vec<((i32, i32), Duration)> {
    const STEP: i32 = 8;
    let mut points = points.to_vec();
    points.dedup();
    let mut out: Vec<_> = points.first().map(|p| (*p, RESTS)).into_iter().collect();
    for (at, w) in points.windows(2).enumerate() {
        let ((a, b), (c, d)) = (w[0], w[1]);
        let n = ((c - a).abs().max((d - b).abs()) + STEP - 1) / STEP;
        let end = match points.get(at + 2).map(|next| straight(w[0], w[1], *next)) {
            None => RESTS,
            Some(s) if s < 0.85 => RESTS,
            Some(s) if s < 0.998 => BENDS,
            Some(_) => GOES,
        };
        out.extend((1..=n).map(|i| {
            (
                (a + (c - a) * i / n, b + (d - b) * i / n),
                if i == n { end } else { GOES },
            )
        }));
    }
    out
}

/// How straight the way from `a` to `c` is at `b`: 1 is a straight line, 0 a
/// right angle.
fn straight(a: (i32, i32), b: (i32, i32), c: (i32, i32)) -> f64 {
    let (x, y, u, v) = (
        f64::from(b.0 - a.0),
        f64::from(b.1 - a.1),
        f64::from(c.0 - b.0),
        f64::from(c.1 - b.1),
    );
    (x * u + y * v) / (x.hypot(y) * u.hypot(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_have_small_steps_and_a_rest_at_each_corner() {
        let line = along(&[(0, 0), (30, 0), (30, 5), (30, 5)]);
        let places: Vec<_> = line.iter().map(|p| p.0).collect();
        assert_eq!(places, [(0, 0), (7, 0), (15, 0), (22, 0), (30, 0), (30, 5)]);
        let rests: Vec<_> = line.iter().filter(|p| p.1 == RESTS).map(|p| p.0).collect();
        assert_eq!(rests, [(0, 0), (30, 0), (30, 5)]);
        assert!(along(&[]).is_empty());
        // A circle is one long bend.
        let circle: Vec<_> = (0..=36)
            .map(|i| f64::from(i * 10).to_radians())
            .map(|r| ((r.cos() * 200.0) as i32, (r.sin() * 200.0) as i32))
            .collect();
        let way = along(&circle);
        assert_eq!(
            (
                way.iter().filter(|p| p.1 == RESTS).count(),
                way.iter().filter(|p| p.1 == BENDS).count()
            ),
            (2, 35)
        );
    }
}
