//! Tier 1: pick one control from a short lettered list with a single token.
//!
//! The model is shown the window title and up to twelve controls, each on a
//! line with a letter, and answers with one letter. The engine's score for
//! every letter comes back with it, so the caller knows how sure the model
//! was and how close the runner-up came.
//!
//! The instructions and the control list go in the system message and the
//! request alone in the user message. The engine keeps the system message
//! between calls, so a second request against the same window only pays for
//! the request itself.
//!
//! When the first answer is not clear-cut, the model gets a second look: for
//! each of the leading controls it is asked, yes or no, whether clicking it
//! would do what the user wants, and both answers are weighed together.

use dive_core::{DiveError, Result, Role, UiElement, WindowSnapshot};
use dive_runtime::{CallStats, ChoiceOption, ChoiceRequest, ChoiceResult, ModelRuntime};
use serde::{Deserialize, Serialize};

/// The most controls offered in one choice.
pub const MAX_OPTIONS: usize = 12;
/// The most controls offered when skimming a long window: one per letter.
pub const MAX_SKIM: usize = 26;

/// The words around the control list.
///
/// The default is the wording that ships. It was tuned on the practice half
/// of the decision set only; `docs/decision-prompt.md` lists what was tried
/// and what each version scored. Another style can be passed in for tuning.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptStyle {
    /// A short name for reports.
    pub name: String,
    /// Fixed text at the top of the system message, before the window.
    pub instructions: String,
    /// The user message. `{request}` is replaced by what the user asked.
    pub question: String,
    /// How a control's state follows its name. `{state}` is replaced by
    /// "on", "off", "selected" and so on.
    #[serde(default = "default_state_format")]
    pub state: String,
    /// The yes-or-no question for a second look. `{request}` and `{control}`
    /// are replaced. `None` means there is no second look.
    #[serde(default)]
    pub second_look: Option<String>,
}

/// A lead smaller than this gets a second look.
pub const LOOK_AGAIN_BELOW: f32 = 0.6;
/// How many of the leading controls the second look covers.
pub const LOOK_AT: usize = 3;
/// What a full "yes" adds to a control's first score.
const LOOK_WEIGHT: f32 = 0.5;

fn default_state_format() -> String {
    " ({state})".into()
}

impl Default for PromptStyle {
    fn default() -> Self {
        PromptStyle {
            name: "v5+second-look".into(),
            instructions: "You operate a computer for the user. Below is one window and the controls in it. The user tells you what they want; \
                           you pick the one control that makes it happen when clicked.\n\n\
                           Go by what each control does, not by which words it shares with the request. \
                           A complaint means the user wants the opposite of what they have: \"it is too cold\" calls for the control that makes it warmer. \
                           When two controls have similar names, pick the one whose whole name fits the request.\n\n\
                           Reply with the letter of that control and nothing else."
                .into(),
            question: "The user says: \"{request}\"\nWhich control should be clicked? Answer with its letter.".into(),
            state: ", currently {state}".into(),
            second_look: Some("The user says: \"{request}\"\nWould clicking the {control} do what the user wants? Answer yes or no.".into()),
        }
    }
}

/// The letter for the option at this position: A, B, C, ...
pub fn letter(index: usize) -> char {
    (b'A' + index as u8) as char
}

/// A name from the screen is data. On one line and cut short, it cannot pass
/// for a part of the instructions or crowd them out.
pub(crate) fn one_line(name: &str) -> String {
    const LONGEST: usize = 80;
    let name = name
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .replace('"', "'");
    if name.chars().count() <= LONGEST {
        name
    } else {
        name.chars()
            .take(LONGEST)
            .chain("\u{2026}".chars())
            .collect()
    }
}

/// How one control is described to the model, without its letter, in the
/// shipped wording.
pub fn control_line(e: &UiElement) -> String {
    control_line_with(&PromptStyle::default(), e)
}

/// As [`control_line`], with the wording given.
pub fn control_line_with(style: &PromptStyle, e: &UiElement) -> String {
    let mut line = format!("{} \"{}\"", e.role.prompt_word(), one_line(&e.name));
    // A password is never shown, whatever the source reported.
    if !e.is_password
        && let Some(value) = e.value.as_deref().map(str::trim).filter(|v| !v.is_empty())
    {
        let shown: String = value.chars().take(40).collect();
        match e.role {
            Role::Edit | Role::ComboBox | Role::Slider => {
                line.push_str(&format!(" (now: {shown})"))
            }
            _ => line.push_str(&style.state.replace("{state}", &shown)),
        }
    }
    line
}

/// Builds the choice for this window and request, in the shipped wording.
///
/// Controls that are disabled are left out: the agent cannot use them.
/// Returns an error when nothing is left, or when more than
/// [`MAX_OPTIONS`] controls remain; narrowing a long list down is the
/// shortlist step's job, before this one.
pub fn build_request(window: &WindowSnapshot, request: &str) -> Result<ChoiceRequest> {
    build_request_with(&PromptStyle::default(), window, request)
}

/// As [`build_request`], with the wording given.
pub fn build_request_with(
    style: &PromptStyle,
    window: &WindowSnapshot,
    request: &str,
) -> Result<ChoiceRequest> {
    build_with_limit(style, window, request, MAX_OPTIONS)
}

fn build_with_limit(
    style: &PromptStyle,
    window: &WindowSnapshot,
    request: &str,
    limit: usize,
) -> Result<ChoiceRequest> {
    let request = request.trim();
    if request.is_empty() {
        return Err(DiveError::InvalidRequest("the request is empty".into()));
    }
    if !style.question.contains("{request}") {
        return Err(DiveError::InvalidRequest(
            "the question wording has no {request} placeholder".into(),
        ));
    }
    let usable: Vec<&UiElement> = window
        .elements
        .iter()
        .filter(|e| e.enabled && !e.name.trim().is_empty())
        .collect();
    if usable.is_empty() {
        return Err(DiveError::InvalidRequest(
            "the window has no control that can be used".into(),
        ));
    }
    if usable.len() > limit {
        return Err(DiveError::InvalidRequest(format!(
            "{} controls is more than one choice can hold ({limit})",
            usable.len()
        )));
    }
    let mut context = String::with_capacity(style.instructions.len() + 64 + usable.len() * 40);
    context.push_str(style.instructions.trim_end());
    context.push_str("\n\nWindow: ");
    context.push_str(&one_line(&window.title));
    context.push_str("\nControls:\n");
    let mut options = Vec::with_capacity(usable.len());
    for (i, e) in usable.iter().enumerate() {
        let l = letter(i);
        context.push_str(&format!("{l}. {}\n", control_line_with(style, e)));
        options.push(ChoiceOption {
            id: e.id,
            label: l.to_string(),
        });
    }
    Ok(ChoiceRequest {
        context,
        question: style.question.replace("{request}", request),
        options,
    })
}

/// The decider's answer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Decision {
    /// Id of the chosen control in the snapshot that was shown.
    pub element_id: u32,
    pub letter: char,
    /// The chosen control's share of the score, 0 to 1.
    pub confidence: f32,
    /// Lead over the runner-up, 0 to 1. Small means the model was torn.
    pub margin: f32,
    /// How much of the engine's raw score went to option letters at all.
    /// Low means the model wanted to say something else.
    pub option_mass: f32,
    /// Every offered control with its score, best first.
    pub ranked: Vec<(u32, f32)>,
    /// The first answer was not clear-cut and the model was asked again.
    #[serde(default)]
    pub looked_again: bool,
    /// From the second look: how strongly the model says the chosen control
    /// does what was asked, 0 to 1.
    #[serde(default)]
    pub yes: Option<f32>,
    /// Engine figures for the whole decision. The token counts are those of
    /// the first call.
    pub stats: CallStats,
}

impl Decision {
    /// Reads the engine's answer to a request built by [`build_request`].
    pub fn from_choice(req: &ChoiceRequest, result: ChoiceResult) -> Result<Decision> {
        let position = req
            .options
            .iter()
            .position(|o| o.id == result.chosen)
            .ok_or_else(|| {
                DiveError::BadReply("the engine chose a control that was not offered".into())
            })?;
        let confidence = result
            .probs
            .iter()
            .find(|(id, _)| *id == result.chosen)
            .map(|(_, p)| *p)
            .unwrap_or(0.0);
        let mut ranked = result.probs.clone();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        Ok(Decision {
            element_id: result.chosen,
            letter: letter(position),
            confidence,
            margin: result.margin,
            option_mass: result.option_mass,
            ranked,
            looked_again: false,
            yes: None,
            stats: result.stats,
        })
    }
}

/// Asks the model which control does what the user asked.
pub async fn decide(
    runtime: &dyn ModelRuntime,
    window: &WindowSnapshot,
    request: &str,
) -> Result<Decision> {
    decide_with(&PromptStyle::default(), runtime, window, request).await
}

/// As [`decide`], with the wording given.
pub async fn decide_with(
    style: &PromptStyle,
    runtime: &dyn ModelRuntime,
    window: &WindowSnapshot,
    request: &str,
) -> Result<Decision> {
    let req = build_request_with(style, window, request)?;
    answer(style, runtime, window, request, &req).await
}

/// The likeliest `keep` controls of a group of up to [`MAX_SKIM`], with one
/// quick look and no second one.
pub async fn skim(
    style: &PromptStyle,
    runtime: &dyn ModelRuntime,
    group: &WindowSnapshot,
    request: &str,
    keep: usize,
) -> Result<Vec<u32>> {
    let req = build_with_limit(style, group, request, MAX_SKIM)?;
    if req.options.len() <= keep {
        return Ok(req.options.iter().map(|o| o.id).collect());
    }
    let d = match runtime.choose(req.clone()).await {
        Ok(r) => Decision::from_choice(&req, r)?,
        // "None", or any other word: nothing in this group fits.
        Err(DiveError::BadReply(_)) => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    Ok(d.ranked.iter().take(keep).map(|r| r.0).collect())
}

/// Puts a request from [`build_request_with`] to the model, with a second
/// look when the first answer is not clear-cut.
pub async fn answer(
    style: &PromptStyle,
    runtime: &dyn ModelRuntime,
    window: &WindowSnapshot,
    request: &str,
    req: &ChoiceRequest,
) -> Result<Decision> {
    let first = Decision::from_choice(req, runtime.choose(req.clone()).await?)?;
    match &style.second_look {
        Some(question) if first.margin < LOOK_AGAIN_BELOW && first.ranked.len() > 1 => {
            look_again(question, runtime, window, request, req, first).await
        }
        _ => Ok(first),
    }
}

/// The yes-or-no question about one control.
pub(crate) fn yes_or_no(question: &str, e: &UiElement, request: &str) -> String {
    let control = format!("{} \"{}\"", e.role.prompt_word(), one_line(&e.name));
    question
        .replace("{control}", &control)
        .replace("{request}", request.trim())
}

async fn look_again(
    question: &str,
    runtime: &dyn ModelRuntime,
    window: &WindowSnapshot,
    request: &str,
    req: &ChoiceRequest,
    mut d: Decision,
) -> Result<Decision> {
    const YES: u32 = 1;
    let mut said: Vec<(u32, f32)> = Vec::new();
    let leading: Vec<u32> = d.ranked.iter().take(LOOK_AT).map(|(id, _)| *id).collect();
    for id in leading {
        let element = window.element(id).ok_or_else(|| {
            DiveError::InvalidRequest(format!("control {id} is not in this window"))
        })?;
        let ask = ChoiceRequest {
            // The same context as before, so only the question is new to the engine.
            context: req.context.clone(),
            question: yes_or_no(question, element, request),
            options: vec![
                ChoiceOption {
                    id: YES,
                    label: "yes".into(),
                },
                ChoiceOption {
                    id: 0,
                    label: "no".into(),
                },
            ],
        };
        let yes = match runtime.choose(ask).await {
            Ok(r) => {
                d.stats.wall_ms = d.stats.wall_ms.saturating_add(r.stats.wall_ms);
                d.stats.engine_ms = d
                    .stats
                    .engine_ms
                    .zip(r.stats.engine_ms)
                    .map(|(a, b)| a.saturating_add(b));
                d.stats.output_tokens = d
                    .stats
                    .output_tokens
                    .zip(r.stats.output_tokens)
                    .map(|(a, b)| a + b);
                r.probs
                    .iter()
                    .find(|(id, _)| *id == YES)
                    .map_or(0.0, |(_, p)| *p)
            }
            // Neither word: no support for this control.
            Err(DiveError::BadReply(_)) => 0.0,
            Err(e) => return Err(e),
        };
        said.push((id, yes));
        if let Some((_, score)) = d.ranked.iter_mut().find(|(r, _)| *r == id) {
            *score += LOOK_WEIGHT * yes;
        }
    }
    let total: f32 = d.ranked.iter().map(|(_, p)| p).sum();
    for (_, p) in &mut d.ranked {
        *p /= total;
    }
    // Stable, so a tie keeps the order of the first answer.
    d.ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    let (id, confidence) = d.ranked[0];
    d.element_id = id;
    d.letter = letter(req.options.iter().position(|o| o.id == id).unwrap_or(0));
    d.confidence = confidence;
    d.margin = confidence - d.ranked[1].1;
    d.looked_again = true;
    d.yes = said
        .iter()
        .find(|(s, _)| *s == id)
        .map(|(_, y)| *y)
        .or(Some(0.0));
    Ok(d)
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_core::{PatternFlags, Rect};
    use dive_runtime::{FakeReply, FakeRuntime};

    fn el(id: u32, role: Role, name: &str, value: Option<&str>) -> UiElement {
        UiElement {
            id,
            role,
            name: name.into(),
            value: value.map(Into::into),
            bounds: Rect::new(0, 0, 10, 10),
            enabled: true,
            is_password: false,
            patterns: PatternFlags::INVOKE,
        }
    }

    fn window() -> WindowSnapshot {
        WindowSnapshot {
            title: "Settings - Display".into(),
            elements: vec![
                el(7, Role::Switch, "Night light", Some("off")),
                el(9, Role::Button, "Night light schedule", None),
                el(12, Role::Switch, "Dark mode", Some("on")),
                el(15, Role::RadioButton, "Large text", Some("not selected")),
            ],
        }
    }

    fn bare() -> PromptStyle {
        PromptStyle {
            name: "bare".into(),
            instructions: "Pick one.".into(),
            question: "{request}".into(),
            state: " ({state})".into(),
            second_look: None,
        }
    }

    #[test]
    fn the_list_goes_in_the_context_and_only_the_request_in_the_question() {
        let req = build_request_with(&bare(), &window(), "  turn on dark mode ").unwrap();
        assert_eq!(req.question, "turn on dark mode");
        assert!(req.context.starts_with("Pick one.\n\nWindow: "));
        assert!(
            req.context
                .contains("Window: Settings - Display\nControls:\n")
        );
        assert!(req.context.contains("A. switch \"Night light\" (off)\n"));
        assert!(req.context.contains("B. button \"Night light schedule\"\n"));
        assert!(req.context.contains("C. switch \"Dark mode\" (on)\n"));
        assert!(
            req.context
                .contains("D. radio button \"Large text\" (not selected)\n")
        );
        assert!(
            !req.context.contains("turn on dark mode"),
            "the request must stay out of the cached part"
        );
        let ids: Vec<u32> = req.options.iter().map(|o| o.id).collect();
        assert_eq!(ids, vec![7, 9, 12, 15]);
        let labels: Vec<&str> = req.options.iter().map(|o| o.label.as_str()).collect();
        assert_eq!(labels, vec!["A", "B", "C", "D"]);
    }

    #[test]
    fn the_same_window_gives_the_same_context_whatever_the_request() {
        let a = build_request(&window(), "turn on dark mode").unwrap();
        let b = build_request(&window(), "make the text bigger").unwrap();
        assert_eq!(
            a.context, b.context,
            "the engine can only reuse an identical prefix"
        );
    }

    #[test]
    fn disabled_and_nameless_controls_are_not_offered() {
        let mut w = window();
        w.elements[1].enabled = false;
        w.elements.push(el(20, Role::Button, "   ", None));
        let req = build_request_with(&bare(), &w, "x").unwrap();
        let ids: Vec<u32> = req.options.iter().map(|o| o.id).collect();
        assert_eq!(ids, vec![7, 12, 15]);
        assert!(!req.context.contains("Night light schedule"));
        // Letters stay consecutive after the gap.
        assert!(req.context.contains("B. switch \"Dark mode\" (on)\n"));
    }

    #[test]
    fn passwords_are_never_shown_and_long_values_are_cut() {
        let mut secret = el(1, Role::Edit, "Password", Some("hunter2"));
        secret.is_password = true;
        assert_eq!(control_line(&secret), "text box \"Password\"");
        let long = el(2, Role::Edit, "Search", Some(&"x".repeat(100)));
        assert_eq!(
            control_line(&long),
            format!("text box \"Search\" (now: {})", "x".repeat(40))
        );
        assert_eq!(
            control_line(&el(3, Role::Slider, "Volume", Some("50"))),
            "slider \"Volume\" (now: 50)"
        );
        assert_eq!(
            control_line(&el(4, Role::Edit, "Search", Some("  "))),
            "text box \"Search\""
        );
    }

    #[test]
    fn bad_inputs_are_refused_before_any_model_call() {
        assert!(build_request(&window(), "   ").is_err());
        let no_slot = PromptStyle {
            question: "what now?".into(),
            ..bare()
        };
        assert!(
            build_request_with(&no_slot, &window(), "do it")
                .unwrap_err()
                .to_string()
                .contains("{request}")
        );
        let empty = WindowSnapshot {
            title: "Empty".into(),
            elements: vec![],
        };
        assert!(build_request(&empty, "do it").is_err());
        let many = WindowSnapshot {
            title: "Many".into(),
            elements: (0..13)
                .map(|i| el(i, Role::Button, &format!("Button {i}"), None))
                .collect(),
        };
        let err = build_request(&many, "do it").unwrap_err().to_string();
        assert!(err.contains("13 controls"), "{err}");
        let twelve = WindowSnapshot {
            title: "Twelve".into(),
            elements: (0..12)
                .map(|i| el(i, Role::Button, &format!("Button {i}"), None))
                .collect(),
        };
        let req = build_request(&twelve, "do it").unwrap();
        assert_eq!(req.options.last().unwrap().label, "L");
    }

    #[tokio::test]
    async fn a_decision_names_the_control_and_how_sure_the_model_was() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::PickLabel {
            label: "C".into(),
            confidence: 0.91,
        });
        let d = decide(&rt, &window(), "turn off dark mode").await.unwrap();
        assert_eq!(d.element_id, 12);
        assert_eq!(d.letter, 'C');
        assert!((d.confidence - 0.91).abs() < 1e-5);
        assert!((d.margin - 0.88).abs() < 1e-5);
        assert_eq!(d.ranked[0].0, 12);
        assert_eq!(d.ranked.len(), 4);
        // The model saw the window, and the request only as the question.
        let asked = rt.choose_calls();
        assert_eq!(asked.len(), 1);
        assert!(asked[0].question.contains("turn off dark mode"));
        assert!(!asked[0].context.contains("turn off dark mode"));
    }

    #[tokio::test]
    async fn a_torn_model_shows_up_as_a_small_margin() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::Scores(vec![0.40, 0.38, 0.12, 0.10]));
        let d = decide_with(&bare(), &rt, &window(), "night light")
            .await
            .unwrap();
        assert_eq!(d.element_id, 7);
        assert!(d.margin < 0.05, "{}", d.margin);
    }

    #[tokio::test]
    async fn an_unclear_answer_gets_a_second_look_that_can_change_it() {
        let rt = FakeRuntime::new();
        // First answer: Night light just ahead of Night light schedule.
        rt.push_choice(FakeReply::Scores(vec![0.45, 0.40, 0.10, 0.05]));
        // Second look, in that order: no, yes, no.
        rt.push_choice(FakeReply::Scores(vec![0.1, 0.9]))
            .push_choice(FakeReply::Scores(vec![0.9, 0.1]))
            .push_choice(FakeReply::Scores(vec![0.0, 1.0]));
        let d = decide(&rt, &window(), "set times for night light")
            .await
            .unwrap();
        assert_eq!((d.element_id, d.letter), (9, 'B'));
        assert!(d.looked_again);
        // (0.40 + 0.45) against (0.45 + 0.05), over a total of 1.5.
        assert!((d.margin - 0.35 / 1.5).abs() < 1e-5, "{}", d.margin);
        assert!((d.ranked.iter().map(|r| r.1).sum::<f32>() - 1.0).abs() < 1e-5);
        let asked = rt.choose_calls();
        assert_eq!(asked.len(), 1 + LOOK_AT);
        assert!(
            asked[2]
                .question
                .contains("clicking the button \"Night light schedule\""),
            "{}",
            asked[2].question
        );
        assert!(
            asked.iter().all(|a| a.context == asked[0].context),
            "the cached part must not change"
        );
    }

    #[tokio::test]
    async fn a_clear_answer_is_not_asked_again() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::Scores(vec![0.05, 0.05, 0.85, 0.05]));
        let d = decide(&rt, &window(), "dark mode").await.unwrap();
        assert_eq!(d.element_id, 12);
        assert!(!d.looked_again);
        assert_eq!(rt.choose_calls().len(), 1);
    }

    #[tokio::test]
    async fn an_unreadable_second_look_keeps_the_first_answer() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::Scores(vec![0.45, 0.40, 0.10, 0.05]));
        for _ in 0..LOOK_AT {
            rt.push_choice(FakeReply::Fail("neither yes nor no".into()));
        }
        assert_eq!(
            decide(&rt, &window(), "night light")
                .await
                .unwrap()
                .element_id,
            7
        );
    }

    #[tokio::test]
    async fn engine_failures_are_passed_on() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::Fail("no letter in the reply".into()));
        assert!(decide(&rt, &window(), "x").await.is_err());
    }

    #[test]
    fn the_wording_can_be_swapped_without_touching_the_control_list() {
        let framed = PromptStyle {
            question: "The user says: \"{request}\"\nLetter:".into(),
            ..bare()
        };
        let a = build_request_with(&bare(), &window(), "turn on dark mode").unwrap();
        let b = build_request_with(&framed, &window(), "turn on dark mode").unwrap();
        assert_eq!(b.question, "The user says: \"turn on dark mode\"\nLetter:");
        assert_eq!(a.options, b.options);
        assert_eq!(
            a.context.split_once("\n\n").unwrap().1,
            b.context.split_once("\n\n").unwrap().1,
            "same window part"
        );
    }

    #[test]
    fn the_way_a_state_is_shown_can_be_changed() {
        let style = PromptStyle {
            state: ", currently {state}".into(),
            ..bare()
        };
        assert_eq!(
            control_line_with(&style, &el(1, Role::Switch, "Wi-Fi", Some("on"))),
            "switch \"Wi-Fi\", currently on"
        );
        assert_eq!(
            control_line_with(&style, &el(2, Role::Button, "Apply", None)),
            "button \"Apply\""
        );
        // A wording file written before this setting existed still loads.
        let old: PromptStyle =
            serde_json::from_str(r#"{"name":"old","instructions":"x","question":"{request}"}"#)
                .unwrap();
        assert_eq!(old.state, " ({state})");
        assert_eq!(old.second_look, None);
    }

    #[test]
    fn the_shipped_wording_is_usable() {
        let style = PromptStyle::default();
        assert!(style.question.contains("{request}"));
        assert!(!style.instructions.trim().is_empty());
        assert!(build_request(&window(), "turn on dark mode").is_ok());
    }
}
