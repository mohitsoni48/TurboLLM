//! Text in a picture of a window, read by Windows itself. No model is used.

#[cfg(any(windows, target_os = "linux"))]
use dive_core::{DiveError, Picture, Result};
use dive_core::{PatternFlags, Rect, Role, UiElement, WindowSnapshot};

/// One word, in the pixels of the picture.
#[derive(Debug, Clone, PartialEq)]
pub struct Word {
    pub text: String,
    pub bounds: Rect,
}

/// Words that stand together, on the screen.
#[derive(Debug, Clone, PartialEq)]
pub struct TextSeen {
    pub text: String,
    pub bounds: Rect,
}

fn around(a: Rect, b: Rect) -> Rect {
    let (x, y) = (a.x.min(b.x), a.y.min(b.y));
    Rect::new(
        x,
        y,
        (a.x + a.w).max(b.x + b.w) - x,
        (a.y + a.h).max(b.y + b.h) - y,
    )
}

/// Cuts a line into what stands together. Text recognition gives a whole
/// row of buttons as one line.
pub fn groups(line: &[Word]) -> Vec<Word> {
    let mut out: Vec<Word> = Vec::new();
    let mut high = 0;
    for w in line
        .iter()
        .filter(|w| !w.text.trim().is_empty() && !w.bounds.is_empty())
    {
        high = high.max(w.bounds.h);
        match out.last_mut() {
            Some(last) if w.bounds.x - (last.bounds.x + last.bounds.w) < high => {
                last.text = format!("{} {}", last.text, w.text.trim());
                last.bounds = around(last.bounds, w.bounds);
            }
            _ => {
                high = w.bounds.h;
                out.push(Word {
                    text: w.text.trim().into(),
                    bounds: w.bounds,
                });
            }
        }
    }
    // Stray marks that are no text at all.
    out.retain(|w| w.text.chars().any(char::is_alphanumeric));
    out
}

/// More words than this are something to read, not something to click.
const LABEL_WORDS: usize = 6;

/// Adds the text to the window's controls. Text that a control already says
/// is left out.
pub fn add_text(window: &mut WindowSnapshot, texts: &[TextSeen]) {
    let mut id = window.elements.iter().map(|e| e.id + 1).max().unwrap_or(0);
    let plain = |s: &str| crate::shortlist::words(s).concat();
    let known: Vec<(Rect, String)> = window
        .elements
        .iter()
        .map(|e| (e.bounds, plain(&e.name)))
        .collect();
    for t in texts {
        let ((x, y), says) = (t.bounds.center(), plain(&t.text));
        if known
            .iter()
            .any(|(r, n)| r.contains(x, y) && n.contains(&says))
        {
            continue;
        }
        let label = t.text.split_whitespace().count() <= LABEL_WORDS;
        window.elements.push(UiElement {
            id,
            role: Role::Text,
            name: t.text.clone(),
            value: None,
            bounds: t.bounds,
            enabled: true,
            is_password: false,
            patterns: if label {
                PatternFlags::SEEN
            } else {
                PatternFlags::NONE
            },
        });
        id += 1;
    }
}

/// Text on a screen is small for text recognition, which was made for
/// photographs and paper: it reads better when the picture is enlarged.
#[cfg(any(windows, target_os = "linux"))]
fn sized(picture: &Picture, most: u32) -> (Vec<u8>, u32, u32) {
    let side = picture.width.max(picture.height);
    let scale = (f64::from(most) / f64::from(side)).min(2.0);
    if (0.99..1.01).contains(&scale) {
        return (picture.rgb.clone(), picture.width, picture.height);
    }
    let to = |v: u32| ((f64::from(v) * scale) as u32).max(1);
    let (w, h) = (to(picture.width), to(picture.height));
    (
        dive_core::picture::resize(&picture.rgb, picture.width, picture.height, w, h),
        w,
        h,
    )
}

/// All text in the picture. Takes about a tenth of a second.
#[cfg(any(windows, target_os = "linux"))]
pub fn read(picture: &Picture) -> Result<Vec<TextSeen>> {
    let (rgb, w, h) = sized(picture, engine::MOST);
    let lines = engine::lines(&rgb, w, h)?;
    let (sx, sy) = (
        f64::from(picture.at.w) / f64::from(w),
        f64::from(picture.at.h) / f64::from(h),
    );
    let s = |v: i32, by: f64| (f64::from(v) * by).round() as i32;
    let on_screen = |r: Rect| {
        Rect::new(
            picture.at.x + s(r.x, sx),
            picture.at.y + s(r.y, sy),
            s(r.w, sx),
            s(r.h, sy),
        )
    };
    Ok(lines
        .iter()
        .flat_map(|l| groups(l))
        .map(|w| TextSeen {
            text: w.text,
            bounds: on_screen(w.bounds),
        })
        .collect())
}

#[cfg(windows)]
mod engine {
    use super::*;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    /// Windows takes no larger picture than this.
    pub const MOST: u32 = 2600;

    pub fn lines(rgb: &[u8], w: u32, h: u32) -> Result<Vec<Vec<Word>>> {
        let failed = |e: windows::core::Error| {
            DiveError::Unsupported(format!(
                "Windows could not read the text in the picture: {e}"
            ))
        };
        // Fails when no language with text recognition is installed.
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(failed)?;
        let bgra: Vec<u8> = rgb
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|p| [p[2], p[1], p[0], 255])
            .collect();
        let writer = DataWriter::new().map_err(failed)?;
        writer.WriteBytes(&bgra).map_err(failed)?;
        let bitmap = writer
            .DetachBuffer()
            .and_then(|b| {
                SoftwareBitmap::CreateCopyFromBuffer(
                    &b,
                    BitmapPixelFormat::Bgra8,
                    w as i32,
                    h as i32,
                )
            })
            .map_err(failed)?;
        let found = engine
            .RecognizeAsync(&bitmap)
            .and_then(|r| r.join())
            .map_err(failed)?;
        let mut out = Vec::new();
        for line in found.Lines().map_err(failed)? {
            let mut words = Vec::new();
            for word in line.Words().map_err(failed)? {
                let r = word.BoundingRect().map_err(failed)?;
                words.push(Word {
                    text: String::from_utf16_lossy(&word.Text().map_err(failed)?),
                    bounds: Rect::new(
                        r.X as i32,
                        r.Y as i32,
                        r.Width.ceil() as i32,
                        r.Height.ceil() as i32,
                    ),
                });
            }
            out.push(words);
        }
        Ok(out)
    }
}

/// For testing only: another program that reads text stands in for Windows.
#[cfg(target_os = "linux")]
mod engine {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    pub const MOST: u32 = 2600;

    pub fn lines(rgb: &[u8], w: u32, h: u32) -> Result<Vec<Vec<Word>>> {
        let failed =
            |e| DiveError::Unsupported(format!("the text in the picture could not be read: {e}"));
        let mut t = Command::new("tesseract")
            .args(["stdin", "stdout", "--psm", "11", "--dpi", "192", "tsv"])
            .env("OMP_THREAD_LIMIT", "2")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        if let Some(mut to) = t.stdin.take() {
            writeln!(to, "P6 {w} {h} 255")
                .and_then(|()| to.write_all(rgb))
                .map_err(failed)?;
        }
        let out = t.wait_with_output().map_err(failed)?;
        let mut lines: Vec<(String, Vec<Word>)> = Vec::new();
        for row in String::from_utf8_lossy(&out.stdout).lines().skip(1) {
            let c: Vec<&str> = row.split('\t').collect();
            let n = |i: usize| c.get(i).and_then(|v| v.parse::<f32>().ok()).unwrap_or(0.0) as i32;
            // A word of its own, and not a guess at a drawing.
            if c.len() < 12 || c[0] != "5" || n(10) < 40 {
                continue;
            }
            let (line, word) = (
                c[1..5].join("."),
                Word {
                    text: c[11].into(),
                    bounds: Rect::new(n(6), n(7), n(8), n(9)),
                },
            );
            match lines.last_mut() {
                Some((l, words)) if *l == line => words.push(word),
                _ => lines.push((line, vec![word])),
            }
        }
        Ok(lines.into_iter().map(|(_, w)| w).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, x: i32, w: i32) -> Word {
        Word {
            text: text.into(),
            bounds: Rect::new(x, 100, w, 14),
        }
    }

    #[test]
    fn a_row_of_buttons_is_not_one_text() {
        let line = [
            word("Lamps", 10, 50),
            word("Add", 100, 30),
            word("to", 135, 14),
            word("basket", 154, 50),
            word("|", 240, 2),
            word("Sale", 300, 30),
        ];
        let g = groups(&line);
        assert_eq!(
            g.iter().map(|w| w.text.as_str()).collect::<Vec<_>>(),
            ["Lamps", "Add to basket", "Sale"]
        );
        assert_eq!(g[1].bounds, Rect::new(100, 100, 104, 14));
    }

    #[test]
    fn text_a_control_already_says_is_not_added_twice() {
        let save = UiElement {
            id: 4,
            role: Role::Button,
            name: "Save file".into(),
            value: None,
            bounds: Rect::new(0, 0, 100, 30),
            enabled: true,
            is_password: false,
            patterns: PatternFlags::INVOKE,
        };
        let mut w = WindowSnapshot {
            title: "W".into(),
            elements: vec![save],
        };
        let t = |text: &str, x| TextSeen {
            text: text.into(),
            bounds: Rect::new(x, 5, 40, 14),
        };
        add_text(
            &mut w,
            &[
                t("Save file", 10),
                t("Radio", 300),
                t("This is a longer text that nobody would click", 400),
            ],
        );
        assert_eq!(
            w.elements
                .iter()
                .map(|e| (e.id, e.name.as_str(), e.is_seen()))
                .collect::<Vec<_>>(),
            [
                (4, "Save file", false),
                (5, "Radio", true),
                (6, "This is a longer text that nobody would click", false)
            ]
        );
    }
}
