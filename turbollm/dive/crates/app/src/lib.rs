//! What the command bar does, without a window.
//!
//! [`App`] carries out requests and keeps the few settings and the history.
//! The shell only passes calls in and events out, so all of this is tested
//! with a scripted model and a made-up window.

pub mod bar;
mod live;
pub mod requests;
pub mod settings;

pub use requests::{HistoryEntry, Windows};
pub use settings::Settings;

use async_trait::async_trait;
use dive_agent::{AgentEvent, Confirm};
use dive_core::{DiveError, Mode, Result};
use dive_runtime::ModelRuntime;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

/// Everything the pages are told.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum Event {
    /// The settings are not what they were.
    Changed,
    Agent {
        agent: AgentEvent,
    },
    Answer {
        said: String,
        options: Vec<String>,
        end: requests::End,
    },
    /// A request is being carried out, or no longer.
    Working {
        on: bool,
    },
    /// The user has taken over with the mouse or else the keyboard.
    Paused {
        on: bool,
        mouse: bool,
    },
    Confirm {
        ask: Confirm,
    },
    ConfirmGone,
}

type Listener = Arc<dyn Fn(Event) + Send + Sync>;

/// Where the model comes from. TurboLLM loads and unloads it, so it is asked
/// for anew with every request.
#[async_trait]
pub trait Models: Send + Sync {
    /// `None`: none is loaded. Simple commands work all the same.
    async fn loaded(&self) -> Option<Arc<dyn ModelRuntime>>;
}

pub struct Parts {
    pub data_dir: PathBuf,
    pub models: Box<dyn Models>,
    pub windows: Box<dyn Windows>,
}

pub struct App {
    data_dir: PathBuf,
    models: Box<dyn Models>,
    listener: Listener,
    settings: Mutex<Settings>,
    requests: requests::Requests,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl App {
    pub fn new(parts: Parts, listener: impl Fn(Event) + Send + Sync + 'static) -> Result<App> {
        std::fs::create_dir_all(&parts.data_dir)
            .map_err(|e| DiveError::io(format!("making {}", parts.data_dir.display()), e))?;
        let settings = Settings::load(&parts.data_dir)?;
        let history = requests::load_history(&parts.data_dir);
        let listener: Listener = Arc::new(listener);
        Ok(App {
            data_dir: parts.data_dir,
            models: parts.models,
            listener: listener.clone(),
            settings: Mutex::new(settings),
            requests: requests::Requests::load(parts.windows, history, listener),
        })
    }

    pub fn settings(&self) -> Settings {
        lock(&self.settings).clone()
    }

    /// "Do it" needs the user's one-time agreement first. Returns whether the
    /// mode was set.
    pub fn set_mode(&self, mode: Mode) -> Result<bool> {
        if mode == Mode::DoIt && !self.settings().do_it_agreed {
            return Ok(false);
        }
        self.change_settings(|s| s.mode = mode)?;
        Ok(true)
    }

    /// The user has read the notice about "Do it" and turned it on.
    pub fn agree_to_do_it(&self) -> Result<()> {
        self.change_settings(|s| {
            s.do_it_agreed = true;
            s.mode = Mode::DoIt;
        })
    }

    pub fn change_settings(&self, change: impl FnOnce(&mut Settings)) -> Result<()> {
        let mut now = lock(&self.settings);
        let mut new = now.clone();
        change(&mut new);
        new.save(&self.data_dir)?;
        *now = new;
        drop(now);
        (self.listener)(Event::Changed);
        Ok(())
    }
}
