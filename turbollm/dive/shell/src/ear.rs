//! The microphone button. It listens to one request and only while the bar is
//! open; TurboLLM writes down what was said, and the bar carries it out like
//! something typed. Neither the sound nor the words are kept.

use crate::shell::Brain;
use dive_voice::{Heard, Listener};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
struct Now {
    /// Which request this is. What still comes from an earlier one is dropped.
    turn: u64,
    listener: Option<Listener>,
}

#[derive(Default)]
pub struct Ear(Mutex<Now>);

impl Ear {
    fn now(&self) -> std::sync::MutexGuard<'_, Now> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn close(&self) {
        let mut now = self.now();
        now.turn += 1;
        now.listener = None;
    }
}

/// What the bar is told.
#[derive(Clone, Serialize)]
#[serde(tag = "ear", rename_all = "snake_case")]
enum Told {
    Level {
        level: f32,
    },
    /// The person has finished; TurboLLM is writing it down.
    Writing,
    Words {
        text: String,
    },
    Nothing,
    Trouble {
        text: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Listening {
    On,
    /// The person was speaking already, and says that this was all.
    Finishing,
    /// TurboLLM has no voice model yet.
    NotSetUp,
}

#[tauri::command]
pub async fn listen(app: AppHandle) -> Result<Listening, String> {
    let ear = app.state::<Ear>();
    let turn = {
        let mut now = ear.now();
        if let Some(l) = &now.listener {
            l.finish();
            return Ok(Listening::Finishing);
        }
        now.turn += 1;
        now.turn
    };
    let turbo = app.state::<Brain>().0.clone();
    if !turbo.hears().await {
        return Ok(Listening::NotSetUp);
    }
    let mut now = ear.now();
    if now.turn != turn {
        return Ok(Listening::Finishing);
    }
    let told = app.clone();
    now.listener = Some(
        Listener::start(move |heard| on_heard(&told, turn, heard)).map_err(|e| e.to_string())?,
    );
    drop(now);
    tauri::async_runtime::spawn(async move { turbo.get_ready_to_hear().await });
    Ok(Listening::On)
}

fn on_heard(app: &AppHandle, turn: u64, heard: Heard) {
    let tell = move |app: &AppHandle, what: Told| {
        if app.state::<Ear>().now().turn == turn {
            let _ = app.emit("ear", what);
        }
    };
    if let Heard::Level(level) = heard {
        return tell(app, Told::Level { level });
    }
    // The microphone is closed.
    {
        let ear = app.state::<Ear>();
        let mut now = ear.now();
        if now.turn == turn {
            now.listener = None;
        }
    }
    match heard {
        Heard::Clip(wav) => {
            tell(app, Told::Writing);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let turbo = app.state::<Brain>().0.clone();
                let said = turbo.words(wav).await;
                tell(
                    &app,
                    match said {
                        Ok(text) if text.is_empty() => Told::Nothing,
                        Ok(text) => Told::Words { text },
                        Err(text) => Told::Trouble { text },
                    },
                );
            });
        }
        Heard::Trouble(text) => tell(app, Told::Trouble { text }),
        Heard::Nothing | Heard::Level(_) => tell(app, Told::Nothing),
    }
}

/// Stops listening and forgets what was said.
#[tauri::command]
pub fn hush(app: AppHandle) {
    app.state::<Ear>().close();
}
