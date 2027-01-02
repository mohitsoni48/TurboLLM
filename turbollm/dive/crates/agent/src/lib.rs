//! The agent: from "what the user asked" and "what is on screen" to one action.
//!
//! - [`direct`]: simple commands and names, without a model (tier 0).
//! - [`decider`]: a one-token choice among a short list of controls (tier 1).
//! - [`grounder`]: finds a thing in the picture of the window (tier 2).
//! - [`known`]: what is known beforehand, such as the pages of Windows Settings.
//! - [`sums`], [`videos`], [`paint`]: sums, videos on YouTube, drawing in Paint.
//! - [`question`]: questions about the screen, answered in words.
//! - [`resolve`]: uses the cheapest tier that can settle a step, or asks.
//! - [`agent`]: looks, decides, points or acts, and checks, step by step.

pub mod agent;
pub mod decider;
pub mod direct;
pub mod grounder;
pub mod known;
pub mod paint;
pub mod question;
pub mod resolve;
pub mod sites;
pub mod sums;
pub mod svg;
pub mod videos;

pub use agent::{
    Agent, AgentEvent, Confirm, Mark, Outcome, Pace, Pending, Question, STEP_LIMIT, Screen, Shown,
    StepRecord, User, what_to_look_for,
};
pub use decider::{
    Decision, MAX_OPTIONS, PromptStyle, answer, build_request, build_request_with, control_line,
    control_line_with, decide, decide_with, letter,
};
pub use resolve::{Resolved, resolve};
