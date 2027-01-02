//! A scripted engine for tests.
//!
//! Replies are queued in advance or produced by a rule. Every call is
//! recorded, so a test can check what the agent asked and that it stopped
//! asking when it should have.

use crate::choice::validate_options;
use crate::{
    CallStats, ChoiceRequest, ChoiceResult, ImagePoint, LocateRequest, LocateResult, ModelRuntime,
    OptionId, TextRequest, TokenSink,
};
use async_trait::async_trait;
use dive_core::{DiveError, Result};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;

/// One scripted answer to a `choose` call.
#[derive(Debug, Clone, PartialEq)]
pub enum FakeReply {
    /// Pick the option at this position in the request, with this score. The
    /// rest of the score is shared evenly among the other options.
    Pick { index: usize, confidence: f32 },
    /// Pick the option whose label is this, with this score.
    PickLabel { label: String, confidence: f32 },
    /// One raw score per option, in request order. They are normalised.
    Scores(Vec<f32>),
    /// The engine answers with these words, which are none of the options.
    Fail(String),
    /// The engine itself breaks down, with this message.
    Break(String),
}

impl FakeReply {
    pub fn sure(index: usize) -> Self {
        FakeReply::Pick {
            index,
            confidence: 0.97,
        }
    }

    pub fn torn(index: usize) -> Self {
        FakeReply::Pick {
            index,
            confidence: 0.40,
        }
    }
}

/// What was asked of the fake, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum FakeCall {
    Choose(ChoiceRequest),
    Locate { target: String },
    Generate { prompt: String },
}

type ChoiceRule = Box<dyn Fn(&ChoiceRequest) -> FakeReply + Send + Sync>;

#[derive(Default)]
struct Inner {
    choices: VecDeque<FakeReply>,
    points: VecDeque<Option<ImagePoint>>,
    texts: VecDeque<Vec<String>>,
    calls: Vec<FakeCall>,
}

pub struct FakeRuntime {
    inner: Mutex<Inner>,
    rule: Option<ChoiceRule>,
    latency: Duration,
    vision: bool,
    draws_badly: bool,
    point: Option<ImagePoint>,
}

impl Default for FakeRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeRuntime {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner::default()),
            rule: None,
            latency: Duration::ZERO,
            vision: true,
            draws_badly: false,
            point: None,
        }
    }

    /// Answers `choose` calls from this rule once the queue is empty.
    pub fn with_rule(
        mut self,
        rule: impl Fn(&ChoiceRequest) -> FakeReply + Send + Sync + 'static,
    ) -> Self {
        self.rule = Some(Box::new(rule));
        self
    }

    /// Every call takes this long. Uses the tokio clock, so paused-time tests stay instant.
    pub fn with_latency(mut self, latency: Duration) -> Self {
        self.latency = latency;
        self
    }

    pub fn without_vision(mut self) -> Self {
        self.vision = false;
        self
    }

    pub fn drawing_badly(mut self) -> Self {
        self.draws_badly = true;
        self
    }

    pub fn push_choice(&self, reply: FakeReply) -> &Self {
        self.lock().choices.push_back(reply);
        self
    }

    pub fn push_point(&self, point: Option<ImagePoint>) -> &Self {
        self.lock().points.push_back(point);
        self
    }

    pub fn push_text(&self, tokens: &[&str]) -> &Self {
        self.lock()
            .texts
            .push_back(tokens.iter().map(|t| t.to_string()).collect());
        self
    }

    /// Points `locate` at the same place every time.
    pub fn with_point(mut self, x: u32, y: u32) -> Self {
        self.point = Some(ImagePoint { x, y });
        self
    }

    pub fn calls(&self) -> Vec<FakeCall> {
        self.lock().calls.clone()
    }

    pub fn choose_calls(&self) -> Vec<ChoiceRequest> {
        self.lock()
            .calls
            .iter()
            .filter_map(|c| {
                if let FakeCall::Choose(r) = c {
                    Some(r.clone())
                } else {
                    None
                }
            })
            .collect()
    }

    /// Scripted replies that no call has used yet.
    pub fn unused_choices(&self) -> usize {
        self.lock().choices.len()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        // A poisoned lock only means another test thread panicked; the data is still usable.
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn pause(&self) {
        if !self.latency.is_zero() {
            tokio::time::sleep(self.latency).await;
        }
    }

    fn stats(&self) -> CallStats {
        let ms = u32::try_from(self.latency.as_millis()).unwrap_or(u32::MAX);
        CallStats {
            wall_ms: ms,
            engine_ms: Some(ms),
            prompt_tokens: None,
            cached_tokens: None,
            output_tokens: Some(1),
        }
    }
}

/// Builds a result from a scripted reply, with the same shape a real engine gives.
fn resolve(reply: FakeReply, req: &ChoiceRequest, stats: CallStats) -> Result<ChoiceResult> {
    let n = req.options.len();
    let raw: Vec<f32> = match reply {
        FakeReply::Fail(message) => return Err(DiveError::BadReply(message)),
        FakeReply::Break(message) => return Err(DiveError::other(message)),
        FakeReply::Scores(scores) => {
            if scores.len() != n {
                return Err(DiveError::InvalidRequest(format!(
                    "scripted {} scores for {n} options",
                    scores.len()
                )));
            }
            scores
        }
        FakeReply::PickLabel { label, confidence } => {
            let index = req
                .options
                .iter()
                .position(|o| o.label.eq_ignore_ascii_case(&label))
                .ok_or_else(|| {
                    DiveError::InvalidRequest(format!(
                        "scripted label {label:?} is not among the options"
                    ))
                })?;
            spread(index, confidence, n)
        }
        FakeReply::Pick { index, confidence } => {
            if index >= n {
                return Err(DiveError::InvalidRequest(format!(
                    "scripted option {index} but only {n} options were offered"
                )));
            }
            spread(index, confidence, n)
        }
    };
    let total: f32 = raw.iter().filter(|p| p.is_finite() && **p > 0.0).sum();
    if total <= 0.0 {
        return Err(DiveError::BadReply(
            "the scripted scores add up to nothing".into(),
        ));
    }
    let probs: Vec<(OptionId, f32)> = req
        .options
        .iter()
        .zip(&raw)
        .map(|(o, p)| (o.id, p.max(0.0) / total))
        .collect();
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| probs[b].1.total_cmp(&probs[a].1).then(a.cmp(&b)));
    let best = probs[order[0]];
    let second = order.get(1).map(|&i| probs[i].1).unwrap_or(0.0);
    Ok(ChoiceResult {
        chosen: best.0,
        probs,
        margin: best.1 - second,
        option_mass: 1.0,
        stats,
    })
}

fn spread(index: usize, confidence: f32, n: usize) -> Vec<f32> {
    let confidence = confidence.clamp(0.0, 1.0);
    if n == 1 {
        return vec![1.0];
    }
    let rest = (1.0 - confidence) / (n - 1) as f32;
    (0..n)
        .map(|i| if i == index { confidence } else { rest })
        .collect()
}

#[async_trait]
impl ModelRuntime for FakeRuntime {
    fn can_see(&self) -> bool {
        self.vision
    }

    fn draws_badly(&self) -> bool {
        self.draws_badly
    }

    async fn choose(&self, req: ChoiceRequest) -> Result<ChoiceResult> {
        validate_options(&req.options)?;
        let scripted = {
            let mut inner = self.lock();
            inner.calls.push(FakeCall::Choose(req.clone()));
            inner.choices.pop_front()
        };
        let reply = match (scripted, &self.rule) {
            (Some(r), _) => r,
            (None, Some(rule)) => rule(&req),
            (None, None) => {
                return Err(DiveError::other(
                    "the fake engine has no scripted reply left for this choice",
                ));
            }
        };
        self.pause().await;
        resolve(reply, &req, self.stats())
    }

    async fn locate(&self, req: LocateRequest) -> Result<LocateResult> {
        if !self.vision {
            return Err(DiveError::MissingFeature(
                "this model cannot look at images".into(),
            ));
        }
        let scripted = {
            let mut inner = self.lock();
            inner.calls.push(FakeCall::Locate {
                target: req.target.clone(),
            });
            inner.points.pop_front().or(self.point.map(Some))
        };
        let Some(point) = scripted else {
            return Err(DiveError::other(
                "the fake engine has no scripted point left",
            ));
        };
        self.pause().await;
        let raw = match point {
            Some(p) => format!("{{\"point_2d\": [{}, {}]}}", p.x, p.y),
            None => "not found".to_string(),
        };
        Ok(LocateResult {
            point,
            present: if point.is_some() { 0.97 } else { 0.02 },
            raw,
            stats: self.stats(),
        })
    }

    async fn generate(&self, req: TextRequest, sink: TokenSink) -> Result<CallStats> {
        let scripted = {
            let mut inner = self.lock();
            inner.calls.push(FakeCall::Generate {
                prompt: req.prompt.clone(),
            });
            inner.texts.pop_front()
        };
        let Some(tokens) = scripted else {
            return Err(DiveError::other(
                "the fake engine has no scripted text left",
            ));
        };
        let mut sent = 0u32;
        for token in tokens.into_iter().take(req.max_tokens as usize) {
            self.pause().await;
            if sink.send(token).is_err() {
                break;
            }
            sent += 1;
        }
        let mut stats = self.stats();
        stats.output_tokens = Some(sent);
        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ChoiceOption, ImageData};

    fn request(labels: &[&str]) -> ChoiceRequest {
        ChoiceRequest {
            context: "controls".into(),
            question: "do it".into(),
            options: labels
                .iter()
                .enumerate()
                .map(|(i, l)| ChoiceOption {
                    id: 100 + i as u32,
                    label: l.to_string(),
                })
                .collect(),
        }
    }

    #[tokio::test]
    async fn scripted_picks_come_back_with_scores_and_margin() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::Pick {
            index: 2,
            confidence: 0.7,
        });
        let r = rt.choose(request(&["A", "B", "C", "D"])).await.unwrap();
        assert_eq!(r.chosen, 102);
        assert!((r.probs[2].1 - 0.7).abs() < 1e-6);
        assert!((r.probs[0].1 - 0.1).abs() < 1e-6);
        assert!((r.margin - 0.6).abs() < 1e-6);
        let total: f32 = r.probs.iter().map(|p| p.1).sum();
        assert!((total - 1.0).abs() < 1e-5);
    }

    #[tokio::test]
    async fn replies_are_used_in_order_and_calls_are_recorded() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::sure(0))
            .push_choice(FakeReply::PickLabel {
                label: "b".into(),
                confidence: 0.9,
            });
        assert_eq!(rt.choose(request(&["A", "B"])).await.unwrap().chosen, 100);
        assert_eq!(rt.choose(request(&["A", "B"])).await.unwrap().chosen, 101);
        assert_eq!(rt.choose_calls().len(), 2);
        assert_eq!(rt.unused_choices(), 0);
        assert!(
            rt.choose(request(&["A", "B"])).await.is_err(),
            "an empty script is an error, never a guess"
        );
    }

    #[tokio::test]
    async fn a_rule_answers_when_the_queue_is_empty() {
        let rt = FakeRuntime::new().with_rule(|req| {
            if req.question.contains("save") {
                FakeReply::sure(1)
            } else {
                FakeReply::torn(0)
            }
        });
        let mut req = request(&["A", "B", "C"]);
        req.question = "save the file".into();
        let sure = rt.choose(req).await.unwrap();
        assert_eq!(sure.chosen, 101);
        assert!(sure.margin > 0.9);
        let torn = rt.choose(request(&["A", "B", "C"])).await.unwrap();
        assert_eq!(torn.chosen, 100);
        assert!(torn.margin < 0.2);
    }

    #[tokio::test]
    async fn explicit_scores_are_normalised_and_ties_go_to_the_earlier_option() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::Scores(vec![2.0, 2.0, 1.0]));
        let r = rt.choose(request(&["A", "B", "C"])).await.unwrap();
        assert_eq!(r.chosen, 100);
        assert_eq!(r.margin, 0.0);
        assert!((r.probs[2].1 - 0.2).abs() < 1e-6);
    }

    #[tokio::test]
    async fn scripted_failures_and_bad_scripts_are_errors() {
        let rt = FakeRuntime::new();
        rt.push_choice(FakeReply::Fail("engine fell over".into()));
        assert!(matches!(
            rt.choose(request(&["A", "B"])).await.unwrap_err(),
            DiveError::BadReply(_)
        ));
        rt.push_choice(FakeReply::Pick {
            index: 5,
            confidence: 0.9,
        });
        assert!(matches!(
            rt.choose(request(&["A", "B"])).await.unwrap_err(),
            DiveError::InvalidRequest(_)
        ));
        rt.push_choice(FakeReply::Scores(vec![1.0]));
        assert!(matches!(
            rt.choose(request(&["A", "B"])).await.unwrap_err(),
            DiveError::InvalidRequest(_)
        ));
    }

    #[tokio::test]
    async fn points_and_text_are_scripted_too() {
        let rt = FakeRuntime::new();
        rt.push_point(Some(ImagePoint { x: 40, y: 50 }))
            .push_point(None)
            .push_text(&["Hel", "lo", "!"]);
        let image = ImageData::png(vec![1, 2, 3], 100, 100);
        let found = rt
            .locate(LocateRequest {
                image: image.clone(),
                target: "the Save button".into(),
            })
            .await
            .unwrap();
        assert_eq!(found.point, Some(ImagePoint { x: 40, y: 50 }));
        let missing = rt
            .locate(LocateRequest {
                image,
                target: "the Undo button".into(),
            })
            .await
            .unwrap();
        assert_eq!(missing.point, None);

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let stats = rt
            .generate(TextRequest::new("say hello"), tx)
            .await
            .unwrap();
        let mut text = String::new();
        while let Ok(t) = rx.try_recv() {
            text.push_str(&t);
        }
        assert_eq!(text, "Hello!");
        assert_eq!(stats.output_tokens, Some(3));
    }

    #[tokio::test]
    async fn a_model_without_vision_refuses_to_look() {
        let rt = FakeRuntime::new().without_vision();
        assert!(!rt.can_see());
        let err = rt
            .locate(LocateRequest {
                image: ImageData::png(vec![], 1, 1),
                target: "x".into(),
            })
            .await
            .unwrap_err();
        assert!(matches!(err, DiveError::MissingFeature(_)));
    }

    #[tokio::test(start_paused = true)]
    async fn latency_uses_the_test_clock() {
        let rt = FakeRuntime::new().with_latency(Duration::from_secs(3));
        rt.push_choice(FakeReply::sure(0));
        let before = tokio::time::Instant::now();
        let r = rt.choose(request(&["A", "B"])).await.unwrap();
        assert_eq!(before.elapsed(), Duration::from_secs(3));
        assert_eq!(r.stats.wall_ms, 3000);
    }

    #[tokio::test]
    async fn generation_stops_when_the_listener_goes_away() {
        let rt = FakeRuntime::new();
        rt.push_text(&["a", "b", "c"]);
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        drop(rx);
        let stats = rt.generate(TextRequest::new("x"), tx).await.unwrap();
        assert_eq!(stats.output_tokens, Some(0));
    }
}
