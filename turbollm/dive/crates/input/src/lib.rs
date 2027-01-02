//! Carries out one action in another program's window.
//!
//! A control that can be told what to do is told directly, through UI
//! Automation: that is exact, and the user's mouse pointer stays where it is.
//! Everything else goes in as mouse and keyboard input.
//!
//! - [`way`]: which way suits which action. Plain code, tested everywhere.
//! - [`strokes`]: the key presses behind text and key combinations. The same.
//! - `send`, `dispatch` (Windows): do it.
//! - `takeover` (Windows): notices the user's own mouse and keyboard.

#[cfg(windows)]
pub mod dispatch;
mod pen;
#[cfg(windows)]
pub mod send;
pub mod strokes;
#[cfg(windows)]
pub mod takeover;
pub mod way;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
pub use dispatch::{
    can_do, dispatch, keyboard_in, leave_start_folder, open_program, open_site, switch_to,
};
#[cfg(target_os = "linux")]
pub use linux::{Watch, can_do, dispatch, keyboard_in, open_program, open_site, switch_to};
#[cfg(windows)]
pub use takeover::Watch;
