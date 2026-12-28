//! Sums, worked out exactly and without a model.

/// The Calculator's button for each digit, by its Windows name.
const DIGITS: [&str; 10] = [
    "Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
];
const LONGEST_SUM: usize = 40;

#[derive(Debug, Clone, PartialEq)]
enum Part {
    Number(String),
    Sign(char),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Sum {
    /// "2 + 3 × 4"
    text: String,
    parts: Vec<Part>,
    /// The words ask for the result, so it may be told in any window.
    pub asked: bool,
}

const ASKING: &[&str] = &[
    "work out ",
    "calculate ",
    "compute ",
    "what is ",
    "what's ",
    "whats ",
    "how much is ",
    "add up ",
];
const ENTERING: &[&str] = &["type ", "enter "];

/// Reads "work out 25 times 4", "15% of 240" or "divide 144 by 12".
pub fn read(request: &str) -> Option<Sum> {
    let lower = request
        .trim()
        .trim_end_matches(['.', '?', '!', '='])
        .to_lowercase()
        .replace('\u{2019}', "'");
    let mut asked = false;
    let mut rest = lower.trim();
    if let Some(r) = ASKING.iter().find_map(|s| rest.strip_prefix(s)) {
        (asked, rest) = (true, r.trim());
    } else if let Some(r) = ENTERING.iter().find_map(|s| rest.strip_prefix(s)) {
        rest = r.trim();
    }
    if let Some((sum, off)) = percent(rest) {
        let [share, of] = sum;
        let share_text = format!("{share}% {} {of}", if off { "off" } else { "of" });
        let of = Part::Number(of);
        let parts = if off {
            vec![
                of.clone(),
                Part::Sign('-'),
                of,
                Part::Sign('*'),
                Part::Number(share),
                Part::Sign('/'),
                Part::Number("100".into()),
            ]
        } else {
            vec![
                of,
                Part::Sign('*'),
                Part::Number(share),
                Part::Sign('/'),
                Part::Number("100".into()),
            ]
        };
        return Some(Sum {
            text: share_text,
            parts,
            asked,
        });
    }
    let mut rest = rest.to_string();
    for (said, sign) in [
        ("multiplied by", "*"),
        ("divided by", "/"),
        ("times", "*"),
        ("plus", "+"),
        ("minus", "-"),
        ("over", "/"),
        ("\u{d7}", "*"),
        ("\u{f7}", "/"),
    ] {
        rest = rest.replace(said, sign);
    }
    // "divide 144 by 12", "add 5 and 6", "subtract 3 from 10".
    for (verb, between, sign, turned) in [
        ("divide ", " by ", "/", false),
        ("multiply ", " by ", "*", false),
        ("multiply ", " and ", "*", false),
        ("add ", " and ", "+", false),
        ("add ", " to ", "+", false),
        ("subtract ", " from ", "-", true),
    ] {
        if let Some((a, b)) = rest.strip_prefix(verb).and_then(|r| r.split_once(between)) {
            rest = if turned {
                format!("{b} {sign} {a}")
            } else {
                format!("{a} {sign} {b}")
            };
            break;
        }
    }
    let parts = split(&rest)?;
    let ends = |p: Option<&Part>| matches!(p, Some(Part::Number(_)));
    if parts.len() < 3 || parts.len() > LONGEST_SUM || !ends(parts.first()) || !ends(parts.last()) {
        return None;
    }
    let text = parts
        .iter()
        .map(|p| match p {
            Part::Number(n) => n.clone(),
            Part::Sign('*') => "\u{d7}".into(),
            Part::Sign('/') => "\u{f7}".into(),
            Part::Sign('-') => "\u{2212}".into(),
            Part::Sign(c) => c.to_string(),
        })
        .collect::<Vec<_>>()
        .join(" ");
    Some(Sum { text, parts, asked })
}

/// "15 percent of 240", and "20% off 80", which is told apart by the flag.
fn percent(text: &str) -> Option<([String; 2], bool)> {
    let (share, of) = ["percent", "per cent", "%"]
        .iter()
        .find_map(|p| text.split_once(p))?;
    let (of, off) = of
        .trim()
        .strip_prefix("of ")
        .map(|o| (o, false))
        .or_else(|| of.trim().strip_prefix("off ").map(|o| (o, true)))?;
    match (&split(share)?[..], &split(of)?[..]) {
        ([Part::Number(a)], [Part::Number(b)]) => Some(([a.clone(), b.clone()], off)),
        _ => None,
    }
}

/// Numbers with signs between them, or `None` when there is anything else.
fn split(text: &str) -> Option<Vec<Part>> {
    let chars: Vec<char> = text.chars().collect();
    let mut parts: Vec<Part> = Vec::new();
    for (i, c) in chars.iter().enumerate() {
        let after = |n: usize| chars.get(i + n);
        match (c, parts.last_mut()) {
            (' ', _) => {}
            ('0'..='9', Some(Part::Number(n))) => {
                // "2 5" is no number.
                if chars[i - 1] == ' ' {
                    return None;
                }
                n.push(*c);
            }
            ('0'..='9', _) => parts.push(Part::Number(c.to_string())),
            // "1,000" has one, "1,5" is something else in many countries.
            (',', Some(Part::Number(_)))
                if (1..4).all(|k| after(k).is_some_and(char::is_ascii_digit))
                    && !after(4).is_some_and(char::is_ascii_digit) => {}
            ('.', Some(Part::Number(n)))
                if !n.contains('.') && after(1).is_some_and(char::is_ascii_digit) =>
            {
                n.push('.')
            }
            ('*' | 'x' | '/' | '+' | '-', Some(Part::Number(_))) => {
                parts.push(Part::Sign(if *c == 'x' { '*' } else { *c }))
            }
            _ => return None,
        }
    }
    Some(parts)
}

/// A whole number over another, always in lowest terms.
type Fraction = (i128, i128);

fn lowest((a, b): Fraction) -> Option<Fraction> {
    let (mut x, mut y) = (a.unsigned_abs(), b.unsigned_abs());
    while y != 0 {
        (x, y) = (y, x % y);
    }
    let d = i128::try_from(x.max(1)).ok()? * b.signum();
    (b != 0).then(|| (a / d, b / d))
}

fn number(text: &str) -> Option<Fraction> {
    let (whole, part) = text.split_once('.').unwrap_or((text, ""));
    lowest((
        format!("{whole}{part}").parse().ok()?,
        10_i128.checked_pow(u32::try_from(part.len()).ok()?)?,
    ))
}

fn apply(a: Fraction, sign: char, b: Fraction) -> Option<Fraction> {
    let plus = |b: Fraction| {
        Some((
            a.0.checked_mul(b.1)?.checked_add(b.0.checked_mul(a.1)?)?,
            a.1.checked_mul(b.1)?,
        ))
    };
    lowest(match sign {
        '+' => plus(b)?,
        '-' => plus((-b.0, b.1))?,
        '*' => (a.0.checked_mul(b.0)?, a.1.checked_mul(b.1)?),
        _ => (a.0.checked_mul(b.1)?, a.1.checked_mul(b.0)?),
    })
}

/// Up to this many decimals are shown.
const DECIMALS: u32 = 8;

/// The number in decimals, and whether that is all of it.
fn shown((a, b): Fraction) -> Option<(String, bool)> {
    let scale = 10_i128.pow(DECIMALS);
    let scaled = a.checked_mul(scale)?;
    let exact = scaled % b == 0;
    let half = if a < 0 { -(b / 2) } else { b / 2 };
    let n = if exact {
        scaled / b
    } else {
        scaled.checked_add(half)? / b
    };
    let digits = format!(
        "{}.{:08}",
        n.unsigned_abs() / scale.unsigned_abs(),
        n.unsigned_abs() % scale.unsigned_abs()
    );
    let digits = digits.trim_end_matches('0').trim_end_matches('.');
    Some((
        format!("{}{digits}", if n < 0 { "\u{2212}" } else { "" }),
        exact,
    ))
}

impl Sum {
    fn of_a_kind(&self) -> bool {
        let has = |of: [char; 2]| {
            self.parts
                .iter()
                .any(|p| matches!(p, Part::Sign(c) if of.contains(c)))
        };
        !(has(['+', '-']) && has(['*', '/']))
    }

    /// The Calculator's buttons, by their Windows names. The Calculator goes
    /// from left to right: "2 plus 3 times 4" would come out wrong, so there
    /// is only ever one sign, or several of one kind.
    pub fn buttons(&self) -> Option<Vec<&'static str>> {
        let mut out = Vec::new();
        for p in &self.parts {
            match p {
                Part::Number(n) => out.extend(n.bytes().map(|b| {
                    if b == b'.' {
                        "Decimal separator"
                    } else {
                        DIGITS[usize::from(b - b'0')]
                    }
                })),
                Part::Sign('*') => out.push("Multiply by"),
                Part::Sign('/') => out.push("Divide by"),
                Part::Sign('+') => out.push("Plus"),
                Part::Sign(_) => out.push("Minus"),
            }
        }
        out.push("Equals");
        (self.of_a_kind() && out.len() <= LONGEST_SUM).then_some(out)
    }

    /// "2 + 3 × 4 = 14." `None` when the numbers are too big.
    pub fn answer(&self) -> Option<String> {
        // Terms are added up; what is multiplied or divided stays in a term.
        let (mut total, mut term, mut sign) = ((0, 1), (1, 1), '*');
        let mut add = '+';
        for p in &self.parts {
            match p {
                Part::Number(n) => {
                    let n = number(n)?;
                    if sign == '/' && n.0 == 0 {
                        return Some("Nothing can be divided by zero.".into());
                    }
                    term = apply(term, sign, n)?;
                }
                Part::Sign(c @ ('*' | '/')) => sign = *c,
                Part::Sign(c) => {
                    total = apply(total, add, term)?;
                    (add, term, sign) = (*c, (1, 1), '*');
                }
            }
        }
        let (n, exact) = shown(apply(total, add, term)?)?;
        Some(format!(
            "{} {} {n}.",
            self.text,
            if exact { "=" } else { "is about" }
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sums_become_the_calculators_buttons() {
        let k = |r: &str| read(r).and_then(|s| s.buttons()).map(|k| k.join(" "));
        assert_eq!(
            k("work out 25 times 4").as_deref(),
            Some("Two Five Multiply by Four Equals")
        );
        assert_eq!(
            k("What is 7.5 plus 12?").as_deref(),
            Some("Seven Decimal separator Five Plus One Two Equals")
        );
        assert_eq!(
            k("1,000 / 8").as_deref(),
            Some("One Zero Zero Zero Divide by Eight Equals")
        );
        assert_eq!(
            k("calculate 10 - 3 - 2").as_deref(),
            Some("One Zero Minus Three Minus Two Equals")
        );
        assert_eq!(
            k("divide 144 by 12").as_deref(),
            Some("One Four Four Divide by One Two Equals")
        );
        assert_eq!(
            k("subtract 3 from 10").as_deref(),
            Some("One Zero Minus Three Equals")
        );
        assert_eq!(
            k("what is 15 percent of 240").as_deref(),
            Some("Two Four Zero Multiply by One Five Divide by One Zero Zero Equals")
        );
        assert_eq!(
            k("work out 2 plus 3 times 4"),
            None,
            "the Calculator would say 20"
        );
        for no in [
            "work out",
            "25",
            "add 5 to the list",
            "add milk and eggs",
            "2 5 plus 1",
            "times 4",
            "4 times",
            "open 24 7",
            "1,5 plus 2",
            "minus 5 plus 2",
            "take the square root of 9",
            "1.2.3 plus 4",
            "50 percent of people",
            "what is new",
            "",
        ] {
            assert_eq!(read(no), None, "{no}");
        }
    }

    #[test]
    fn sums_are_worked_out_exactly_and_in_the_right_order() {
        for (request, says) in [
            ("work out 2 plus 3 times 4", "2 + 3 \u{d7} 4 = 14."),
            (
                "20 - 6 / 3 * 2 + 1",
                "20 \u{2212} 6 \u{f7} 3 \u{d7} 2 + 1 = 17.",
            ),
            ("what is 15% of 240?", "15% of 240 = 36."),
            ("what is 20 percent off 80", "20% off 80 = 64."),
            ("0.1 plus 0.2", "0.1 + 0.2 = 0.3."),
            ("1 / 3", "1 \u{f7} 3 is about 0.33333333."),
            ("3 minus 5.25", "3 \u{2212} 5.25 = \u{2212}2.25."),
            ("2 / 3", "2 \u{f7} 3 is about 0.66666667."),
            ("5 divided by 0", "Nothing can be divided by zero."),
        ] {
            assert_eq!(
                read(request).and_then(|s| s.answer()).as_deref(),
                Some(says),
                "{request}"
            );
        }
        assert_eq!(
            read(&format!("{0} times {0}", "9".repeat(30))).and_then(|s| s.answer()),
            None,
            "too big, and no crash"
        );
        assert!(
            read("what is 2 plus 2").unwrap().asked
                && !read("type 2 + 2").unwrap().asked
                && !read("2 + 2").unwrap().asked
        );
    }
}
