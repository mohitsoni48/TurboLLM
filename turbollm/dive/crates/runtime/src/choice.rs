//! Turns the engine's "most likely next tokens" into one score per option.
//!
//! Both real adapters ask for a single token and the probabilities of the
//! top candidates for that token. The same arithmetic then applies to both.

use crate::{ChoiceOption, OptionId};
use dive_core::{DiveError, Result};

/// One candidate for the answer token, with its probability between 0 and 1.
#[derive(Debug, Clone, PartialEq)]
pub struct TokenProb {
    pub token: String,
    pub prob: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OptionScores {
    pub chosen: OptionId,
    /// In the order the options were given. Sums to 1.
    pub probs: Vec<(OptionId, f32)>,
    pub margin: f32,
    pub option_mass: f32,
}

/// Checks the options a caller passed before anything is sent to a model.
pub fn validate_options(options: &[ChoiceOption]) -> Result<()> {
    if options.is_empty() {
        return Err(DiveError::InvalidRequest(
            "a choice needs at least one option".into(),
        ));
    }
    for (i, o) in options.iter().enumerate() {
        if o.label.is_empty() || o.label.chars().any(char::is_whitespace) {
            return Err(DiveError::InvalidRequest(format!(
                "option label {:?} must be one token without spaces",
                o.label
            )));
        }
        if options[..i]
            .iter()
            .any(|p| p.label.eq_ignore_ascii_case(&o.label))
        {
            return Err(DiveError::InvalidRequest(format!(
                "option label {:?} is used twice",
                o.label
            )));
        }
        if options[..i].iter().any(|p| p.id == o.id) {
            return Err(DiveError::InvalidRequest(format!(
                "option id {} is used twice",
                o.id
            )));
        }
    }
    Ok(())
}

/// Scores each option from the candidates for the answer token.
///
/// A candidate counts for an option when it equals the option's label once
/// surrounding whitespace is removed, ignoring letter case. Tokenizers often
/// have both `B` and ` B`; their probabilities are added.
///
/// An option that is not among the candidates gets a score of zero: its real
/// probability is below the smallest one the engine listed.
pub fn score_options(options: &[ChoiceOption], top: &[TokenProb]) -> Result<OptionScores> {
    validate_options(options)?;

    let mut raw: Vec<f32> = vec![0.0; options.len()];
    for cand in top {
        let text = cand.token.trim();
        if !cand.prob.is_finite() || cand.prob <= 0.0 {
            continue;
        }
        if let Some(i) = options
            .iter()
            .position(|o| o.label.eq_ignore_ascii_case(text))
        {
            raw[i] += cand.prob;
        }
    }

    let mass: f32 = raw.iter().sum();
    if mass <= 1e-9 {
        let best = top
            .iter()
            .max_by(|a, b| a.prob.total_cmp(&b.prob))
            .map(|t| format!("{:?}", t.token))
            .unwrap_or_else(|| "nothing".to_string());
        return Err(DiveError::BadReply(format!(
            "the model did not answer with one of the option labels (its most likely answer was {best})"
        )));
    }

    let probs: Vec<(OptionId, f32)> = options
        .iter()
        .zip(&raw)
        .map(|(o, p)| (o.id, p / mass))
        .collect();

    // Highest score wins; on an exact tie the earlier option does.
    let mut order: Vec<usize> = (0..probs.len()).collect();
    order.sort_by(|&a, &b| probs[b].1.total_cmp(&probs[a].1).then(a.cmp(&b)));
    let best = probs[order[0]];
    let second = order.get(1).map(|&i| probs[i].1).unwrap_or(0.0);

    Ok(OptionScores {
        chosen: best.0,
        probs,
        margin: best.1 - second,
        option_mass: mass.min(1.0),
    })
}

/// Converts a natural-log probability to a probability.
pub fn prob_from_logprob(logprob: f64) -> f32 {
    logprob.exp().clamp(0.0, 1.0) as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(labels: &[&str]) -> Vec<ChoiceOption> {
        labels
            .iter()
            .enumerate()
            .map(|(i, l)| ChoiceOption {
                id: i as u32 + 10,
                label: l.to_string(),
            })
            .collect()
    }

    fn tp(token: &str, prob: f32) -> TokenProb {
        TokenProb {
            token: token.to_string(),
            prob,
        }
    }

    #[test]
    fn picks_the_most_likely_option_and_normalises() {
        // The figures the real engine returned for "turn on dark mode".
        let top = [
            tp("B", 0.866969),
            tp("C", 0.083930),
            tp("D", 0.032523),
            tp("E", 0.008549),
            tp("A", 0.007194),
            tp("<think>", 0.000565),
        ];
        let s = score_options(&opts(&["A", "B", "C", "D", "E"]), &top).unwrap();
        assert_eq!(s.chosen, 11);
        let total: f32 = s.probs.iter().map(|p| p.1).sum();
        assert!((total - 1.0).abs() < 1e-5);
        assert!((s.option_mass - 0.999165).abs() < 1e-4);
        assert!((s.margin - (0.866969 - 0.083930) / 0.999165).abs() < 1e-4);
    }

    #[test]
    fn adds_up_token_variants_of_the_same_letter() {
        let top = [tp("A", 0.30), tp(" B", 0.25), tp("B", 0.20), tp("b", 0.05)];
        let s = score_options(&opts(&["A", "B"]), &top).unwrap();
        assert_eq!(s.chosen, 11, "B variants together outweigh A");
        assert!((s.probs[1].1 - 0.5 / 0.8).abs() < 1e-5);
    }

    #[test]
    fn missing_options_score_zero() {
        let s = score_options(&opts(&["A", "B", "C"]), &[tp("C", 0.9)]).unwrap();
        assert_eq!(s.chosen, 12);
        assert_eq!(s.probs[0].1, 0.0);
        assert_eq!(s.probs[1].1, 0.0);
        assert!((s.margin - 1.0).abs() < 1e-6);
    }

    #[test]
    fn low_option_mass_is_reported_not_hidden() {
        let top = [tp("The", 0.90), tp("A", 0.06), tp("B", 0.04)];
        let s = score_options(&opts(&["A", "B"]), &top).unwrap();
        assert_eq!(s.chosen, 10);
        assert!((s.option_mass - 0.10).abs() < 1e-5);
        assert!((s.margin - 0.2).abs() < 1e-4);
    }

    #[test]
    fn an_answer_outside_the_options_is_an_error() {
        let err = score_options(&opts(&["A", "B"]), &[tp("Thinking", 0.99), tp("The", 0.01)])
            .unwrap_err();
        assert!(matches!(err, DiveError::BadReply(_)), "{err}");
        assert!(err.to_string().contains("Thinking"));
    }

    #[test]
    fn exact_ties_go_to_the_earlier_option_with_zero_margin() {
        let s = score_options(&opts(&["A", "B"]), &[tp("B", 0.4), tp("A", 0.4)]).unwrap();
        assert_eq!(s.chosen, 10);
        assert_eq!(s.margin, 0.0);
    }

    #[test]
    fn a_single_option_has_full_margin() {
        let s = score_options(&opts(&["A"]), &[tp("A", 0.7)]).unwrap();
        assert_eq!(s.chosen, 10);
        assert!((s.margin - 1.0).abs() < 1e-6);
    }

    #[test]
    fn bad_option_lists_are_rejected_before_any_model_call() {
        assert!(score_options(&[], &[tp("A", 1.0)]).is_err());
        assert!(score_options(&opts(&["A", "a"]), &[tp("A", 1.0)]).is_err());
        assert!(score_options(&opts(&["A B"]), &[tp("A", 1.0)]).is_err());
        let dup_id = vec![
            ChoiceOption {
                id: 1,
                label: "A".into(),
            },
            ChoiceOption {
                id: 1,
                label: "B".into(),
            },
        ];
        assert!(score_options(&dup_id, &[tp("A", 1.0)]).is_err());
    }

    #[test]
    fn nonsense_probabilities_are_ignored() {
        let top = [tp("A", f32::NAN), tp("B", -0.5), tp("B", 0.2)];
        let s = score_options(&opts(&["A", "B"]), &top).unwrap();
        assert_eq!(s.chosen, 11);
    }

    #[test]
    fn logprob_conversion() {
        assert!((prob_from_logprob(0.0) - 1.0).abs() < 1e-6);
        assert!((prob_from_logprob(-0.00971340574324131) - 0.990334).abs() < 1e-5);
        assert_eq!(prob_from_logprob(f64::NEG_INFINITY), 0.0);
    }
}
