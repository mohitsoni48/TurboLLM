//! Reads a point out of a vision model's reply.
//!
//! Qwen vision models answer pointing questions in their own format,
//! `[{"point_2d": [x, y], "label": "..."}]`, with both numbers on a 0 to 1000
//! scale whatever the image size. Confirmed against Qwen3.5 2B on the pinned
//! engine build. The parser also accepts `{"point": [x, y]}` and a bare pair.

use crate::choice::{TokenProb, score_options};
use crate::{CallStats, ChoiceOption, ImagePoint};

/// Below this chance of being visible, no point is returned.
///
/// Measured on Qwen3.5 2B with 15 targets over two pictures: every target
/// that was there scored 0.96 or more, every one that was not scored 0.05 or
/// less. Asked for a point straight away, the same model invented a location
/// for 5 of 7 absent targets.
pub const PRESENT_MIN: f32 = 0.5;

/// Generation stops here: the answer is complete once the pair is closed.
pub const POINT_STOP: &str = "]";

/// First question about a picture: is the target there at all? One word,
/// so the engine's scores for "yes" and "no" can be read.
pub fn presence_prompt(target: &str) -> String {
    format!("Is {target} visible in this image? Answer with one word: yes or no.")
}

/// Second question, asked only when the target is there.
pub fn locate_prompt(target: &str) -> String {
    format!("Point to {target}. Reply with JSON only: {{\"point_2d\": [x, y]}}")
}

/// The chance that the target is visible, from the scores of the first word
/// of the answer. Zero when the model started with neither "yes" nor "no":
/// an answer we cannot read must not lead to a click.
pub fn presence_from(top: &[TokenProb]) -> f32 {
    let options = [
        ChoiceOption {
            id: 1,
            label: "yes".into(),
        },
        ChoiceOption {
            id: 0,
            label: "no".into(),
        },
    ];
    match score_options(&options, top) {
        Ok(scores) => scores
            .probs
            .iter()
            .find(|(id, _)| *id == 1)
            .map(|(_, p)| *p)
            .unwrap_or(0.0),
        Err(_) => 0.0,
    }
}

/// One set of figures for a locate that took two engine calls.
///
/// `cached_tokens` is taken from the first call: it says whether the picture
/// itself was reused. The second call always reuses it.
pub fn combine_stats(seen: &CallStats, pointed: Option<&CallStats>) -> CallStats {
    let Some(p) = pointed else {
        return *seen;
    };
    let add = |a: Option<u32>, b: Option<u32>| match (a, b) {
        (None, None) => None,
        (a, b) => Some(a.unwrap_or(0).saturating_add(b.unwrap_or(0))),
    };
    CallStats {
        wall_ms: seen.wall_ms.saturating_add(p.wall_ms),
        engine_ms: add(seen.engine_ms, p.engine_ms),
        prompt_tokens: seen.prompt_tokens.max(p.prompt_tokens),
        cached_tokens: seen.cached_tokens,
        output_tokens: add(seen.output_tokens, p.output_tokens),
    }
}

/// Returns the point in image pixels, or `None` when the reply says the target
/// is absent or holds no usable pair of numbers.
///
/// `scale` is the coordinate range the model uses: 1000 for Qwen models.
pub fn parse_point(reply: &str, width: u32, height: u32, scale: u32) -> Option<ImagePoint> {
    if width == 0 || height == 0 || scale == 0 {
        return None;
    }
    let (x, y) = first_pair(reply)?;
    if !(0.0..=scale as f64).contains(&x) || !(0.0..=scale as f64).contains(&y) {
        return None;
    }
    let to_px = |v: f64, size: u32| -> u32 {
        let px = (v / scale as f64 * size as f64).round();
        (px.max(0.0) as u32).min(size - 1)
    };
    Some(ImagePoint {
        x: to_px(x, width),
        y: to_px(y, height),
    })
}

/// The first `[number, number]` in the text. A pair that follows a `point`
/// key wins over an earlier bare pair.
fn first_pair(text: &str) -> Option<(f64, f64)> {
    let lower = text.to_ascii_lowercase();
    if let Some(key_at) = lower.find("point")
        && let Some(pair) = pair_after(&text[key_at..])
    {
        return Some(pair);
    }
    pair_after(text)
}

fn pair_after(text: &str) -> Option<(f64, f64)> {
    let mut rest = text;
    while let Some(open) = rest.find(['[', '(']) {
        let after = &rest[open + 1..];
        let close = after.find([']', ')']).unwrap_or(after.len());
        let inside = &after[..close];
        let nums: Vec<f64> = inside
            .split(',')
            .filter_map(|p| p.trim().parse::<f64>().ok())
            .collect();
        if nums.len() == 2 && inside.split(',').count() == 2 {
            return Some((nums[0], nums[1]));
        }
        rest = after;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_native_qwen_format() {
        // Verbatim reply from Qwen3.5 2B for the "Stop" button of a 1280x800 test image.
        let reply =
            "```json\n[\n\t{\"point_2d\": [353, 298], \"label\": \"\\\"Stop\\\" button.\"}\n]\n```";
        let p = parse_point(reply, 1280, 800, 1000).unwrap();
        assert_eq!(p, ImagePoint { x: 452, y: 238 });
        // The true button box in that image was x 360-540, y 200-270.
        assert!((360..540).contains(&p.x) && (200..270).contains(&p.y));
    }

    #[test]
    fn reads_plain_json_and_bare_pairs() {
        assert_eq!(
            parse_point(r#"{"point": [500, 500]}"#, 200, 100, 1000),
            Some(ImagePoint { x: 100, y: 50 })
        );
        assert_eq!(
            parse_point("(250, 750)", 400, 400, 1000),
            Some(ImagePoint { x: 100, y: 300 })
        );
        assert_eq!(
            parse_point("[ 12.5 , 40 ]", 1000, 1000, 1000),
            Some(ImagePoint { x: 13, y: 40 })
        );
    }

    #[test]
    fn a_pair_after_the_point_key_wins_over_an_earlier_box() {
        let reply = r#"{"bbox_2d": [1, 2, 3, 4], "note": [9, 9], "point_2d": [100, 200]}"#;
        assert_eq!(
            parse_point(reply, 1000, 1000, 1000),
            Some(ImagePoint { x: 100, y: 200 })
        );
    }

    #[test]
    fn absent_targets_give_none() {
        // Verbatim reply from Qwen3.5 2B for a button that was not in the image.
        assert_eq!(
            parse_point("There is no \"Undo\" button in the image.", 1280, 800, 1000),
            None
        );
        assert_eq!(parse_point("not found", 1280, 800, 1000), None);
        assert_eq!(parse_point("", 1280, 800, 1000), None);
    }

    #[test]
    fn out_of_range_numbers_are_rejected_not_clamped() {
        assert_eq!(parse_point("[1500, 20]", 1280, 800, 1000), None);
        assert_eq!(parse_point("[-5, 20]", 1280, 800, 1000), None);
    }

    #[test]
    fn the_far_edge_stays_inside_the_image() {
        assert_eq!(
            parse_point("[1000, 1000]", 1280, 800, 1000),
            Some(ImagePoint { x: 1279, y: 799 })
        );
        assert_eq!(
            parse_point("[0, 0]", 1280, 800, 1000),
            Some(ImagePoint { x: 0, y: 0 })
        );
    }

    #[test]
    fn boxes_and_triples_are_not_mistaken_for_points() {
        assert_eq!(parse_point("[10, 20, 30, 40]", 100, 100, 1000), None);
        assert_eq!(parse_point("[10]", 100, 100, 1000), None);
    }

    #[test]
    fn empty_images_cannot_hold_a_point() {
        assert_eq!(parse_point("[10, 20]", 0, 100, 1000), None);
    }

    #[test]
    fn a_reply_cut_at_the_closing_bracket_still_parses() {
        // What the engine returns when generation stops at "]".
        let cut = "```json\n[\n\t{\"point_2d\": [204, 242";
        assert_eq!(
            parse_point(cut, 640, 400, 1000),
            Some(ImagePoint { x: 131, y: 97 })
        );
        assert_eq!(
            parse_point("{\"point_2d\": [513, 703", 640, 400, 1000),
            Some(ImagePoint { x: 328, y: 281 })
        );
    }

    #[test]
    fn presence_is_read_from_yes_and_no_scores() {
        let t = |token: &str, prob: f32| TokenProb {
            token: token.into(),
            prob,
        };
        // Figures from the real engine: a visible button, then an absent one.
        assert!((presence_from(&[t("yes", 0.990), t("no", 0.009)]) - 0.991).abs() < 1e-3);
        assert!(presence_from(&[t("no", 0.983), t("yes", 0.016)]) < 0.02);
        // Spelling variants of the same word count together.
        assert!((presence_from(&[t("Yes", 0.5), t(" yes", 0.3), t("No", 0.2)]) - 0.8).abs() < 1e-5);
        // An answer that is neither word is treated as "not there".
        assert_eq!(presence_from(&[t("The", 0.9), t("I", 0.1)]), 0.0);
        assert_eq!(presence_from(&[]), 0.0);
    }

    #[test]
    fn two_calls_are_reported_as_one_set_of_figures() {
        let seen = CallStats {
            wall_ms: 21000,
            engine_ms: Some(20900),
            prompt_tokens: Some(1117),
            cached_tokens: Some(0),
            output_tokens: Some(1),
        };
        let pointed = CallStats {
            wall_ms: 2100,
            engine_ms: Some(2050),
            prompt_tokens: Some(1122),
            cached_tokens: Some(1073),
            output_tokens: Some(18),
        };
        let both = combine_stats(&seen, Some(&pointed));
        assert_eq!(both.wall_ms, 23100);
        assert_eq!(both.engine_ms, Some(22950));
        assert_eq!(both.prompt_tokens, Some(1122));
        assert_eq!(
            both.cached_tokens,
            Some(0),
            "the picture was not reused on this locate"
        );
        assert_eq!(both.output_tokens, Some(19));
        assert_eq!(combine_stats(&seen, None), seen);
    }
}
