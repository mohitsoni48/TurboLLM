//! Shared types for Turbo Dive.
//!
//! Nothing in this crate talks to the operating system, the network or a
//! model. Every other crate depends on it, so it stays small and portable.

pub mod action;
pub mod clocks;
pub mod element;
pub mod error;
pub mod permit;
pub mod picture;
pub mod redact;

pub use action::{Action, Direction, Key, KeyCombo, Mode, Modifiers, MouseButton, TargetRef, Tier};
pub use clocks::{Phase, StepClocks, StepTimer};
pub use element::{PatternFlags, Rect, Role, UiElement, WindowSnapshot};
pub use error::{DiveError, Result};
pub use permit::Permit;
pub use picture::Picture;
pub use redact::Redacted;
