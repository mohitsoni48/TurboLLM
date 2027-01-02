//! What the assistant can see of another window.
//!
//! - [`shortlist`]: orders the controls by how likely they are meant.
//! - [`control`]: turns what UI Automation reports into the shared element
//!   type. Plain code, tested on every system.
//! - `desktop`: finds the window the user is working in and reads it, on a
//!   thread of its own.
//! - `reader` (Windows): reads a whole window in one cached request.
//! - [`ocr`]: finds text in the picture of a window.
//! - [`change`]: tells whether a picture has changed, and whether a thing in
//!   it is still in its place.
//! - `capture` (Windows): takes the picture of a window. It stays in memory.
//! - `rights` (Windows): finds out which windows are out of reach.
//! - `windows_list` (Windows): finds, opens and closes top-level windows.

#[cfg(windows)]
pub mod capture;
pub mod change;
pub mod control;
#[cfg(any(windows, target_os = "linux"))]
pub mod desktop;
#[cfg(target_os = "linux")]
mod linux;
pub mod ocr;
#[cfg(windows)]
pub mod reader;
#[cfg(windows)]
pub mod rights;
pub mod shortlist;
#[cfg(windows)]
pub mod windows_list;
