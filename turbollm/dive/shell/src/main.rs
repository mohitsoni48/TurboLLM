//! Turbo Dive: a command bar that shows where to click in any program, or
//! does it.
//!
//! TurboLLM starts this program when Turbo Dive is turned on, and it ends with
//! TurboLLM. It is given `TURBO_DIVE_URL`, where TurboLLM listens, and
//! `TURBO_DIVE_DATA`, the folder for its settings and history. `link` says
//! what the two tell each other.

#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod bar;
mod card;
mod commands;
mod ear;
mod link;
mod shell;
mod work;

fn main() {
    let given = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    let (Some(url), Some(data)) = (given("TURBO_DIVE_URL"), given("TURBO_DIVE_DATA")) else {
        eprintln!("Turbo Dive is started by TurboLLM. Turn it on there, on the Turbo Dive page.");
        std::process::exit(2);
    };
    #[cfg(windows)]
    dive_input::leave_start_folder();
    shell::run(&url, data.into());
}
