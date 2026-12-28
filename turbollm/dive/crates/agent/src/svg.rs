//! Reads the picture a model has written as SVG and turns it into lines for a
//! pen.
//!
//! Forgiving on purpose: a small model forgets quotes and end tags, and an
//! answer that was cut off still holds most of the picture. Fills, text and
//! effects are left out, because a pencil has none.

use dive_core::Rect;
use kurbo::{Affine, BezPath, Circle, Ellipse, PathEl, Point, Rect as Box, Shape};

/// One line on the screen, and its colour as the model wrote it.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub points: Vec<(i32, i32)>,
    pub colour: Option<String>,
}

/// More shapes than this is a model going round in circles.
const MOST_SHAPES: usize = 400;
/// No picture needs larger numbers. The work for a curve grows with its size.
const FAR: f64 = 1e5;
/// How far a line may be from the true curve, in pixels.
const EXACT: f64 = 0.2;

#[derive(Debug, Clone)]
struct Style {
    place: Affine,
    stroke: Option<String>,
    fill: Option<String>,
}

struct Tag<'a> {
    name: String,
    attributes: Vec<(String, &'a str)>,
    closes: bool,
    alone: bool,
}

impl Tag<'_> {
    fn get(&self, name: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.trim())
    }

    fn number(&self, name: &str) -> Option<f64> {
        let v = self.get(name)?;
        v.trim_end_matches(|c: char| c.is_alphabetic() || c == '%')
            .trim()
            .parse()
            .ok()
            .filter(|n: &f64| n.abs() < FAR)
    }

    /// From its own attribute, or from `style="stroke: red"`.
    fn look(&self, name: &str) -> Option<String> {
        let styled = self.get("style").and_then(|s| {
            s.split(';')
                .filter_map(|p| p.split_once(':'))
                .find(|(n, _)| n.trim() == name)
                .map(|(_, v)| v.trim())
        });
        styled.or_else(|| self.get(name)).map(str::to_lowercase)
    }
}

/// The next whole tag in the text, and what follows it.
fn tag(text: &str) -> Option<(Tag<'_>, &str)> {
    let mut rest = text;
    loop {
        rest = &rest[rest.find('<')? + 1..];
        if let Some(after) = rest.strip_prefix("!--") {
            rest = after.split_once("-->")?.1;
        } else if rest.starts_with(|c: char| c.is_ascii_alphabetic() || c == '/') {
            break;
        }
    }
    let closes = rest.starts_with('/');
    rest = rest.trim_start_matches('/');
    let end = rest.find(|c: char| c.is_whitespace() || matches!(c, '>' | '/'))?;
    let name = rest[..end].to_lowercase();
    rest = &rest[end..];
    let mut attributes = Vec::new();
    loop {
        rest = rest.trim_start();
        if let Some(after) = rest.strip_prefix("/>") {
            return Some((
                Tag {
                    name,
                    attributes,
                    closes,
                    alone: true,
                },
                after,
            ));
        }
        if let Some(after) = rest.strip_prefix('>') {
            return Some((
                Tag {
                    name,
                    attributes,
                    closes,
                    alone: false,
                },
                after,
            ));
        }
        let end = rest.find(|c: char| c.is_whitespace() || matches!(c, '=' | '>' | '/'))?;
        if end == 0 {
            // A stray sign.
            rest = &rest[rest.chars().next()?.len_utf8()..];
            continue;
        }
        let key = rest[..end].to_string();
        rest = rest[end..].trim_start();
        let Some(value) = rest.strip_prefix('=') else {
            attributes.push((key, ""));
            continue;
        };
        rest = value.trim_start();
        let value;
        (value, rest) = match rest.chars().next()? {
            q @ ('"' | '\'') => rest[1..].split_once(q)?,
            _ => rest.split_at(rest.find(|c: char| c.is_whitespace() || c == '>')?),
        };
        attributes.push((key, value));
    }
}

fn numbers(text: &str) -> Vec<f64> {
    text.split(|c: char| c.is_whitespace() || c == ',')
        .filter_map(|n| n.parse().ok())
        .filter(|n: &f64| n.is_finite())
        .collect()
}

/// `translate(1 2) rotate(30)`
fn transform(text: &str) -> Affine {
    let mut all = Affine::IDENTITY;
    let mut rest = text;
    while let Some((name, after)) = rest.split_once('(') {
        let Some((inside, next)) = after.split_once(')') else {
            break;
        };
        let n = numbers(inside);
        let at = |i: usize| n.get(i).copied();
        all *= match (
            name.trim_matches(|c: char| c.is_whitespace() || c == ','),
            at(0),
        ) {
            ("translate", Some(x)) => Affine::translate((x, at(1).unwrap_or(0.0))),
            ("scale", Some(x)) => Affine::scale_non_uniform(x, at(1).unwrap_or(x)),
            ("rotate", Some(a)) => Affine::rotate_about(
                a.to_radians(),
                Point::new(at(1).unwrap_or(0.0), at(2).unwrap_or(0.0)),
            ),
            ("skewX", Some(a)) => Affine::skew(a.to_radians().tan(), 0.0),
            ("skewY", Some(a)) => Affine::skew(0.0, a.to_radians().tan()),
            ("matrix", Some(_)) if n.len() == 6 => {
                Affine::new([n[0], n[1], n[2], n[3], n[4], n[5]])
            }
            _ => Affine::IDENTITY,
        };
        rest = next;
    }
    all
}

/// As much of a path as makes sense: a slip near the end must not cost the
/// whole of it.
fn path(d: &str) -> BezPath {
    let number = |c: char| c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E');
    if d.split(|c| !number(c))
        .filter_map(|n| n.parse::<f64>().ok())
        .any(|n| n.abs() >= FAR)
    {
        return BezPath::new();
    }
    let mut d = d;
    loop {
        if let Ok(p) = BezPath::from_svg(d) {
            return p;
        }
        match d
            .trim_end()
            .rfind(|c: char| c.is_ascii_alphabetic() && c != 'e')
        {
            Some(at) if at > 0 => d = &d[..at],
            _ => return BezPath::new(),
        }
    }
}

fn shape(t: &Tag<'_>) -> Option<BezPath> {
    let n = |name| t.number(name);
    let or = |name| n(name).unwrap_or(0.0);
    let more = |name| n(name).filter(|v| *v > 0.0);
    Some(match t.name.as_str() {
        "path" => path(t.get("d")?),
        "circle" => Circle::new((or("cx"), or("cy")), more("r")?).to_path(0.01),
        "ellipse" => {
            Ellipse::new((or("cx"), or("cy")), (more("rx")?, more("ry")?), 0.0).to_path(0.01)
        }
        "rect" => {
            let r = Box::new(
                or("x"),
                or("y"),
                or("x") + more("width")?,
                or("y") + more("height")?,
            );
            match more("rx").or(more("ry")) {
                Some(round) => r.to_rounded_rect(round).to_path(0.01),
                None => r.to_path(0.01),
            }
        }
        "line" => {
            let mut p = BezPath::new();
            p.move_to((or("x1"), or("y1")));
            p.line_to((or("x2"), or("y2")));
            p
        }
        kind @ ("polyline" | "polygon") => {
            let mut p = BezPath::new();
            for (i, xy) in numbers(t.get("points")?)
                .as_chunks::<2>()
                .0
                .iter()
                .enumerate()
            {
                if i == 0 {
                    p.move_to((xy[0], xy[1]))
                } else {
                    p.line_to((xy[0], xy[1]))
                }
            }
            if kind == "polygon" && p.elements().len() > 2 {
                p.close_path();
            }
            p
        }
        _ => return None,
    })
}

/// How many shapes a picture that is still being written has so far.
pub fn shapes(text: &str) -> usize {
    ["<path", "<circle", "<ellipse", "<rect", "<line", "<poly"]
        .iter()
        .map(|t| text.matches(t).count())
        .sum()
}

/// The lines of the picture, put into `on` as large as they fit. None of them
/// leaves it. Empty: there is no picture in the text.
pub fn lines(text: &str, on: Rect) -> Vec<Line> {
    let mut open: Vec<(String, Style)> = vec![(
        String::new(),
        Style {
            place: Affine::IDENTITY,
            stroke: None,
            fill: None,
        },
    )];
    let mut found: Vec<(BezPath, Style)> = Vec::new();
    let mut view: Option<Box> = None;
    // What is in one of these is not shown by itself.
    let mut hidden: Option<(String, usize)> = None;
    let mut rest = text;
    while let Some((t, after)) = tag(rest) {
        rest = after;
        if let Some((name, deep)) = &mut hidden {
            if t.name == *name {
                if t.closes {
                    *deep -= 1
                } else if !t.alone {
                    *deep += 1
                }
                if *deep == 0 {
                    hidden = None;
                }
            }
            continue;
        }
        if t.closes {
            if let Some(at) = open
                .iter()
                .rposition(|(n, _)| *n == t.name)
                .filter(|at| *at > 0)
            {
                open.truncate(at);
            }
            continue;
        }
        if matches!(
            t.name.as_str(),
            "defs"
                | "clippath"
                | "mask"
                | "pattern"
                | "symbol"
                | "marker"
                | "style"
                | "text"
                | "title"
                | "desc"
        ) {
            if !t.alone {
                hidden = Some((t.name, 1));
            }
            continue;
        }
        if t.name == "svg" {
            view = view.or_else(
                || match numbers(t.get("viewBox").or(t.get("viewbox"))?)[..] {
                    [x, y, w, h] if w > 0.0 && h > 0.0 => Some(Box::new(x, y, x + w, y + h)),
                    _ => None,
                },
            );
            view = view
                .or_else(|| Some(Box::new(0.0, 0.0, t.number("width")?, t.number("height")?)))
                .filter(|v| v.area() > 0.0);
        }
        let above = &open[open.len() - 1].1;
        let mut style = above.clone();
        if let Some(moved) = t.get("transform") {
            style.place *= transform(moved);
        }
        style.stroke = t.look("stroke").or(style.stroke);
        style.fill = t.look("fill").or(style.fill);
        match shape(&t) {
            Some(p) if found.len() < MOST_SHAPES => found.push((style.place * p, style)),
            None if !t.alone && matches!(t.name.as_str(), "svg" | "g" | "a") => {
                open.push((t.name, style))
            }
            _ => {}
        }
    }
    // Without a size it is the one that models are asked for, or the usual small one.
    let view = view.unwrap_or_else(|| {
        let small = Box::new(0.0, 0.0, 100.0, 100.0);
        if found
            .iter()
            .all(|(p, _)| small.union(p.control_box()) == small)
        {
            small
        } else {
            Box::new(0.0, 0.0, 400.0, 400.0)
        }
    });
    // Paper as large as the picture is no part of the drawing.
    found.retain(|(p, _)| {
        // Of the points it is made from: a curve is never outside of them.
        let b = p.control_box();
        p.elements().len() > 1
            && [b.x0, b.y0, b.x1, b.y1].iter().all(|v| v.abs() < FAR)
            && p.area().abs() < 0.96 * view.area()
    });
    found.retain(|(_, s)| {
        !(s.stroke.as_deref() == Some("none") && s.fill.as_deref().is_none_or(|f| f == "none"))
    });
    // A slip far outside would make all the rest tiny. When most of it is out
    // there, it is the edge that is wrong.
    let room = view.inflate(view.width(), view.height());
    let strays = |p: &BezPath| {
        let b = p.control_box();
        room.union(b) != room
    };
    if found.iter().filter(|(p, _)| strays(p)).count() * 2 < found.len() {
        found.retain(|(p, _)| !strays(p));
    }
    let Some(all) = found
        .iter()
        .map(|(p, _)| p.bounding_box())
        .reduce(|a, b| a.union(b))
    else {
        return Vec::new();
    };
    // All of it is shown, also what the model put outside its own edge.
    let view = view.union(all);
    let scale = (f64::from(on.w) / view.width()).min(f64::from(on.h) / view.height());
    let put = Affine::translate((
        f64::from(on.x) + (f64::from(on.w) - view.width() * scale) / 2.0,
        f64::from(on.y) + (f64::from(on.h) - view.height() * scale) / 2.0,
    )) * Affine::scale(scale)
        * Affine::translate((-view.x0, -view.y0));
    let mut out = Vec::new();
    for (p, style) in found {
        let colour = style
            .stroke
            .filter(|s| s != "none")
            .or(style.fill.filter(|f| f != "none"));
        let (mut line, mut begin): (Vec<(i32, i32)>, (i32, i32)) = (Vec::new(), (0, 0));
        let pixel = |p: Point| {
            (
                (p.x.round() as i32).clamp(on.x, on.x + on.w),
                (p.y.round() as i32).clamp(on.y, on.y + on.h),
            )
        };
        let mut end = |line: &mut Vec<(i32, i32)>| {
            line.dedup();
            if !line.is_empty() {
                out.push(Line {
                    points: std::mem::take(line),
                    colour: colour.clone(),
                });
            }
        };
        kurbo::flatten(put * p, EXACT, |el| match el {
            PathEl::MoveTo(p) => {
                end(&mut line);
                begin = pixel(p);
                line.push(begin);
            }
            PathEl::LineTo(p) => line.push(pixel(p)),
            PathEl::ClosePath => line.push(begin),
            // Flattening leaves only straight parts.
            PathEl::QuadTo(..) | PathEl::CurveTo(..) => {}
        });
        end(&mut line);
    }
    out
}

/// The colours that have names, in a picture and in Paint.
const COLOURS: &[(&str, u32)] = &[
    ("black", 0x000000),
    ("white", 0xffffff),
    ("gray", 0x808080),
    ("grey", 0x808080),
    ("red", 0xff0000),
    ("orange", 0xff8000),
    ("yellow", 0xffee00),
    ("green", 0x22a040),
    ("blue", 0x0050e0),
    ("purple", 0x9a3fb0),
    ("pink", 0xffb0c8),
    ("brown", 0xa06a40),
    ("turquoise", 0x00a0e8),
    ("indigo", 0x3f48cc),
    ("lime", 0xb5e61d),
    ("rose", 0xffaec9),
    ("gold", 0xffc90e),
    ("lavender", 0xc8bfe7),
    ("dark red", 0x880015),
    ("light grey", 0xc3c3c3),
    ("light gray", 0xc3c3c3),
    ("light yellow", 0xefe4b0),
    ("light turquoise", 0x99d9ea),
    ("blue-grey", 0x7092be),
    ("blue-gray", 0x7092be),
    ("darkred", 0x880015),
    ("maroon", 0x800000),
    ("navy", 0x000080),
    ("teal", 0x008080),
    ("cyan", 0x00d0f0),
    ("magenta", 0xe000c0),
    ("violet", 0xb060e0),
    ("darkgreen", 0x006400),
    ("saddlebrown", 0x8b4513),
    ("skyblue", 0x87ceeb),
    ("lightblue", 0xadd8e6),
    ("silver", 0xc0c0c0),
    ("crimson", 0xdc143c),
    ("darkorange", 0xff8c00),
    ("olive", 0x808000),
    ("tan", 0xd2b48c),
];

fn rgb(colour: &str) -> Option<[i32; 3]> {
    let parts = |n: u32| {
        [
            (n >> 16) as i32 & 255,
            (n >> 8) as i32 & 255,
            n as i32 & 255,
        ]
    };
    let c = colour.trim();
    if let Some(hex) = c.strip_prefix('#') {
        let long: String = if hex.len() == 3 {
            hex.chars().flat_map(|c| [c, c]).collect()
        } else {
            hex.chars().take(6).collect()
        };
        return u32::from_str_radix(&long, 16)
            .ok()
            .filter(|_| long.len() == 6)
            .map(parts);
    }
    if let Some(inside) = c
        .strip_prefix("rgb")
        .and_then(|r| r.split_once('('))
        .and_then(|(_, r)| r.split_once(')'))
    {
        return match numbers(inside.0)[..] {
            [r, g, b, ..] => Some([r as i32, g as i32, b as i32]),
            _ => None,
        };
    }
    COLOURS
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(c))
        .map(|(_, v)| parts(*v))
}

/// Whether this is the name of a colour.
pub fn is_colour(name: &str) -> bool {
    COLOURS
        .iter()
        .any(|(n, _)| n.eq_ignore_ascii_case(name.trim()))
}

/// Which of the colours there are is nearest to the one the model wrote.
pub fn nearest<'a>(colour: &str, there: &[&'a str]) -> Option<&'a str> {
    let wanted = rgb(colour)?;
    // The eye tells greens apart best and blues least.
    let far = |name: &str| {
        rgb(name).map_or(i32::MAX, |c| {
            (0..3)
                .map(|i| [3, 4, 2][i] * (c[i] - wanted[i]).pow(2))
                .sum()
        })
    };
    there
        .iter()
        .copied()
        .min_by_key(|n| far(n))
        .filter(|n| far(n) < i32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ON: Rect = Rect {
        x: 100,
        y: 200,
        w: 200,
        h: 200,
    };

    fn ends(l: &Line) -> ((i32, i32), (i32, i32)) {
        (l.points[0], *l.points.last().unwrap())
    }

    #[test]
    fn every_shape_becomes_lines_in_the_right_place() {
        let l = lines(
            r#"Here it is: <svg viewBox="0 0 100 100" xmlns="x"><line x1="0" y1="0" x2="100" y2="50"/><rect x='10' y='10' width='20' height='30'/>
            <circle cx=50 cy=50 r=25 /><polygon points="0,100 50,0 100,100"/><path d="M10 10 L20 10 M30 30 Q 50 0 70 30 z"/></svg> I hope you like it."#,
            ON,
        );
        assert_eq!(l.len(), 6);
        assert_eq!(l[0].points, [(100, 200), (300, 300)]);
        assert_eq!(
            l[1].points,
            [(120, 220), (160, 220), (160, 280), (120, 280), (120, 220)]
        );
        assert!(
            l[2].points.len() > 12
                && l[2]
                    .points
                    .iter()
                    .all(
                        |(x, y)| (f64::from(x - 200).hypot(f64::from(y - 300)) - 50.0).abs() < 1.5
                    ),
            "a round circle"
        );
        assert_eq!(
            l[3].points,
            [(100, 400), (200, 200), (300, 400), (100, 400)]
        );
        assert_eq!(ends(&l[4]), ((120, 220), (140, 220)));
        assert_eq!(
            ends(&l[5]),
            ((160, 260), (160, 260)),
            "a closed path ends where it began"
        );
    }

    #[test]
    fn groups_move_and_colour_what_is_in_them() {
        let l = lines(
            r##"<svg viewBox="0 0 100 100"><g transform="translate(10,20) scale(2)" stroke="#f00"><line x1="0" y1="0" x2="10" y2="0"/><g style="stroke: Blue"><line x1="0" y1="0" x2="0" y2="10"/></g><line x1="0" y1="0" x2="5" y2="0" stroke="green"/></g><line x1="0" y1="0" x2="1" y2="0"/></svg>"##,
            ON,
        );
        assert_eq!(l[0].points, [(120, 240), (160, 240)]);
        assert_eq!(
            l.iter().map(|l| l.colour.as_deref()).collect::<Vec<_>>(),
            [Some("#f00"), Some("blue"), Some("green"), None]
        );
        let turned = lines(
            r#"<svg viewBox="0 0 100 100"><line x1="50" y1="50" x2="100" y2="50" transform="rotate(90 50 50)"/></svg>"#,
            ON,
        );
        assert_eq!(turned[0].points, [(200, 300), (200, 400)]);
    }

    #[test]
    fn what_a_pencil_cannot_draw_is_left_out() {
        let l = lines(
            r#"<svg width="100" height="100"><defs><circle cx="5" cy="5" r="5"/></defs><style>.a{}</style><rect width="100" height="100" fill="white"/><text x="1" y="1">A <tspan>cat</tspan></text><path stroke="none" fill="none" d="M0 0 L9 9"/><circle cx="50" cy="50" r="0"/><line x1="1" y1="1" x2="9" y2="9"/></svg>"#,
            ON,
        );
        assert_eq!(l.len(), 1);
    }

    #[test]
    fn broken_and_endless_answers_do_no_harm() {
        assert!(lines("I cannot draw that.", ON).is_empty());
        assert!(lines("", ON).is_empty());
        // No size given: a large shape is not taken for the paper.
        let wide = |t: &str| {
            let l = lines(t, ON);
            let x = l[0].points.iter().map(|p| p.0);
            x.clone().max().unwrap() - x.min().unwrap()
        };
        assert_eq!(
            wide("<svg><circle cx='200' cy='200' r='150'/></svg>"),
            ON.w * 3 / 4
        );
        assert_eq!(
            wide("<svg><circle cx='50' cy='50' r='25'/></svg>"),
            ON.w / 2
        );
        assert!(
            lines(
                "<svg viewBox='0 0 0 0'><path d='M NaN'/><path/><rect x='a'/>",
                ON
            )
            .is_empty()
        );
        // Cut off in the middle, and with a slip in a path.
        let l = lines(
            "<svg viewBox=\"0 0 100 100\"><path d=\"M10 10 L20 20 L30 oops\"/><circle cx=\"50\" cy=\"50\" r=\"10\"/><path d=\"M10 1",
            ON,
        );
        assert_eq!(l.len(), 2);
        assert_eq!(l[0].points, [(120, 220), (140, 240)]);
        let many = format!(
            "<svg viewBox='0 0 10 10'>{}",
            "<line x1='1' x2='2' y1='1' y2='3'/>".repeat(5000)
        );
        assert_eq!(lines(&many, ON).len(), MOST_SHAPES);
        // Whatever the numbers, no line leaves the paper.
        for wild in [
            "<line x1='-500' y1='-900' x2='99999' y2='50'/>",
            "<circle cx='50' cy='50' r='1e9'/>",
            "<circle cx='50' cy='50' r='1e300'/>",
            "<path d='M0 0 C 1e200 0 0 1e200 5 5'/>",
        ] {
            for l in lines(&format!("<svg viewBox='0 0 100 100'>{wild}"), ON) {
                assert!(
                    l.points
                        .iter()
                        .all(|(x, y)| (100..=300).contains(x) && (200..=400).contains(y)),
                    "{wild}"
                );
            }
        }
    }

    #[test]
    fn colours_go_to_the_nearest_there_is() {
        let paint = [
            "Black",
            "Grey",
            "Dark red",
            "Red",
            "Orange",
            "Yellow",
            "Green",
            "Turquoise",
            "Indigo",
            "Purple",
            "White",
            "Brown",
            "Rose",
            "Gold",
        ];
        for (wrote, takes) in [
            ("#ff0000", "Red"),
            ("#0f0f0f", "Black"),
            ("blue", "Indigo"),
            ("#8B4513", "Brown"),
            ("rgb(255, 230, 0)", "Yellow"),
            ("#2a2", "Green"),
            ("pink", "Rose"),
        ] {
            assert_eq!(nearest(wrote, &paint), Some(takes), "{wrote}");
        }
        assert_eq!(nearest("currentcolor", &paint), None);
        assert_eq!(nearest("red", &[]), None);
    }
}
