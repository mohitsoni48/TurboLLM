//! The model behind one interface.
//!
//! - [`GatewayRuntime`] asks the model that TurboLLM has loaded, through
//!   TurboLLM's own `/v1` address on this computer.
//! - [`FakeRuntime`] returns scripted replies, so everything above this crate
//!   can be tested without a model.
//!
//! Neither starts an engine, loads a model or talks to anything that is not
//! this computer.

mod choice;
mod fake;
mod gateway;
mod hearing;
mod http;
pub mod image;
pub mod locate;

pub use choice::{OptionScores, TokenProb, score_options};
pub use fake::{FakeCall, FakeReply, FakeRuntime};
pub use gateway::{GatewayRuntime, Loaded, TurboLlm};
pub use locate::parse_point;

use async_trait::async_trait;
use dive_core::Result;
use serde::{Deserialize, Serialize};

/// Index of an option in the caller's own candidate list.
pub type OptionId = u32;

/// Tokens of a streamed answer are sent here as they arrive.
pub type TokenSink = tokio::sync::mpsc::UnboundedSender<String>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChoiceOption {
    pub id: OptionId,
    /// The single token that stands for this option in the prompt, such as "A".
    pub label: String,
}

/// "Pick one of these." The model answers with one token.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChoiceRequest {
    /// The part that stays the same between calls: instructions and the lettered
    /// control list. It is sent first, so the engine can reuse its work on it.
    pub context: String,
    /// The part that changes: what the user asked for.
    pub question: String,
    pub options: Vec<ChoiceOption>,
}

/// Timing and token counts of one engine call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CallStats {
    /// Wall-clock time of the call as the app saw it.
    pub wall_ms: u32,
    /// Time the engine says it spent, when it reports one.
    pub engine_ms: Option<u32>,
    pub prompt_tokens: Option<u32>,
    /// Prompt tokens the engine did not have to process again.
    pub cached_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChoiceResult {
    pub chosen: OptionId,
    /// One score per option, summing to 1 over the options.
    pub probs: Vec<(OptionId, f32)>,
    /// Best score minus second-best score. Small means the model was torn.
    pub margin: f32,
    /// Share of the model's probability that fell on any option at all. Low
    /// means it wanted to say something else.
    pub option_mass: f32,
    pub stats: CallStats,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageData {
    pub bytes: Vec<u8>,
    /// "image/png" or "image/jpeg".
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

impl ImageData {
    pub fn png(bytes: Vec<u8>, width: u32, height: u32) -> Self {
        Self {
            bytes,
            mime: "image/png".to_string(),
            width,
            height,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocateRequest {
    pub image: ImageData,
    /// What to find, in plain words: "the red Stop button".
    pub target: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImagePoint {
    /// Pixels in the image that was sent.
    pub x: u32,
    pub y: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LocateResult {
    /// `None` when the target is not in the image, or the reply held no usable point.
    pub point: Option<ImagePoint>,
    /// How sure the model is that the target is visible, from 0 to 1. A point
    /// is only returned when this is at least `locate::PRESENT_MIN`.
    pub present: f32,
    /// The model's reply to the pointing question, for diagnosis. Empty when
    /// the target was judged absent and the question was never asked.
    pub raw: String,
    pub stats: CallStats,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextRequest {
    pub system: Option<String>,
    pub prompt: String,
    pub image: Option<ImageData>,
    pub max_tokens: u32,
    pub temperature: f32,
}

impl TextRequest {
    pub fn new(prompt: impl Into<String>) -> Self {
        Self {
            system: None,
            prompt: prompt.into(),
            image: None,
            max_tokens: 256,
            temperature: 0.2,
        }
    }
}

#[async_trait]
pub trait ModelRuntime: Send + Sync {
    /// One token and a score per option.
    async fn choose(&self, req: ChoiceRequest) -> Result<ChoiceResult>;

    /// Image to a point, or "not found".
    async fn locate(&self, req: LocateRequest) -> Result<LocateResult>;

    /// A streamed text answer. Dropping the returned future stops the generation.
    async fn generate(&self, req: TextRequest, sink: TokenSink) -> Result<CallStats>;

    /// Whether the model accepts pictures.
    fn can_see(&self) -> bool {
        true
    }

    /// Whether the model is known to be too small to draw. The user is told so.
    fn draws_badly(&self) -> bool {
        false
    }
}
