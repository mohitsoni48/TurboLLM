//! What TurboLLM and this program tell each other: one JSON object a line, in
//! through standard input and out through standard output. Nobody else can
//! reach either. When the input ends, TurboLLM is gone, and so is this.

use crate::shell::{self, Brain, ShortcutProblem, core};
use dive_agent::Pace;
use dive_app::Settings;
use dive_core::Mode;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

/// What TurboLLM asks for. There is no way to ask for a task: those come from
/// the bar, and so from someone at this computer.
#[derive(Debug, PartialEq, Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
enum Ask {
    /// Show the bar.
    Open,
    Mode {
        mode: Mode,
    },
    Pace {
        pace: Pace,
    },
    Shortcut {
        keys: String,
    },
    Stop,
    ClearHistory,
    /// TurboLLM listens somewhere else now.
    Address {
        url: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "tell", rename_all = "snake_case")]
enum Tell<'a> {
    State {
        settings: &'a Settings,
        shortcut_problem: Option<String>,
        working: bool,
    },
    /// Open this page of TurboLLM.
    OpenPage {
        page: &'a str,
    },
    Problem {
        text: String,
    },
}

fn tell(what: &Tell) {
    let Ok(line) = serde_json::to_string(what) else {
        return;
    };
    let mut out = std::io::stdout().lock();
    // When nobody reads any more, the input ends as well.
    let _ = writeln!(out, "{line}").and_then(|()| out.flush());
}

/// A task is being carried out. Kept here, because the event that says so
/// comes just before the task is over.
static WORKING: AtomicBool = AtomicBool::new(false);

pub fn working(app: &AppHandle, on: bool) {
    WORKING.store(on, Ordering::SeqCst);
    state(app);
}

/// As was last said to TurboLLM.
pub fn is_working() -> bool {
    WORKING.load(Ordering::SeqCst)
}

pub fn state(app: &AppHandle) {
    // The first events come before everything is in its place.
    let Some(core) = app.try_state::<std::sync::Arc<dive_app::App>>() else {
        return;
    };
    tell(&Tell::State {
        settings: &core.settings(),
        shortcut_problem: app.state::<ShortcutProblem>().get(),
        working: WORKING.load(Ordering::SeqCst),
    });
}

pub fn open_page(page: &str) {
    tell(&Tell::OpenPage { page });
}

pub fn problem(text: String) {
    tell(&Tell::Problem { text });
}

/// Does what TurboLLM asks until it is gone.
pub fn listen(app: AppHandle) {
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if line.trim().is_empty() {
                continue;
            }
            match serde_json::from_str(&line) {
                Ok(ask) => {
                    if let Err(e) = carry_out(&app, ask) {
                        problem(e);
                    }
                }
                Err(e) => problem(format!("Turbo Dive did not understand TurboLLM: {e}")),
            }
        }
        core(&app).stop();
        app.exit(0);
    });
}

fn carry_out(app: &AppHandle, ask: Ask) -> Result<(), String> {
    fn say(e: impl std::fmt::Display) -> String {
        e.to_string()
    }
    let core = core(app);
    match ask {
        Ask::Open => shell::show_bar(app).map_err(say),
        Ask::Mode { mode } => {
            if !core.set_mode(mode).map_err(say)? {
                shell::show_agree(app).map_err(say)?;
            }
            Ok(())
        }
        Ask::Pace { pace } => core.change_settings(|s| s.pace = pace).map_err(say),
        Ask::Shortcut { keys } => {
            let done = shell::set_shortcut(app, &keys);
            state(app);
            done
        }
        Ask::Stop => {
            core.stop();
            Ok(())
        }
        Ask::ClearHistory => {
            core.clear_history().map_err(say)?;
            state(app);
            Ok(())
        }
        Ask::Address { url } => app.state::<Brain>().0.moved_to(&url).map_err(say),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turbollm_can_ask_for_these_things_and_no_task() {
        let ask = |s: &str| serde_json::from_str::<Ask>(s);
        assert_eq!(ask(r#"{"do":"open"}"#).unwrap(), Ask::Open);
        assert_eq!(
            ask(r#"{"do":"mode","mode":"do_it"}"#).unwrap(),
            Ask::Mode { mode: Mode::DoIt }
        );
        assert_eq!(
            ask(r#"{"do":"pace","pace":"fast"}"#).unwrap(),
            Ask::Pace { pace: Pace::Fast }
        );
        assert_eq!(
            ask(r#"{"do":"shortcut","keys":"Ctrl+D"}"#).unwrap(),
            Ask::Shortcut {
                keys: "Ctrl+D".into()
            }
        );
        assert_eq!(ask(r#"{"do":"clear_history"}"#).unwrap(), Ask::ClearHistory);
        for no in [
            r#"{"do":"request","text":"click Save"}"#,
            r#"{"do":"agree"}"#,
            r#"{"do":"answer_card","yes":true}"#,
            "{}",
            "x",
        ] {
            assert!(ask(no).is_err(), "{no}");
        }
    }

    #[test]
    fn what_is_told_has_the_names_turbollm_reads() {
        let line = serde_json::to_value(Tell::State {
            settings: &Settings::default(),
            shortcut_problem: None,
            working: false,
        })
        .unwrap();
        assert_eq!(
            line,
            serde_json::json!({"tell": "state", "shortcut_problem": null, "working": false,
            "settings": {"shortcut": "Ctrl+Shift+Space", "mode": "show_me", "do_it_agreed": false, "pace": "balanced"}})
        );
        assert_eq!(
            serde_json::to_value(Tell::OpenPage { page: "models" }).unwrap(),
            serde_json::json!({"tell": "open_page", "page": "models"})
        );
    }
}
