//! What the pages may call. Each one passes straight on to [`dive_app::App`]
//! or to the shell.

use crate::link;
use crate::shell::{self, Brain, core};
use dive_app::Settings;
use dive_app::bar::{Builtin, HELP, builtin};
use serde::Serialize;
use tauri::{AppHandle, Manager};

type Reply<T> = Result<T, String>;

fn say(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// The model as the bar names it.
#[derive(Serialize)]
pub struct Model {
    name: String,
    sees: bool,
}

#[derive(Serialize)]
pub struct View {
    /// `None`: none is loaded.
    model: Option<Model>,
    settings: Settings,
}

#[tauri::command]
pub async fn view(app: AppHandle) -> View {
    let turbo = app.state::<Brain>().0.clone();
    let model = turbo.model().await.map(|rt| Model {
        name: rt.model().name.clone(),
        sees: rt.model().sees,
    });
    View {
        model,
        settings: core(&app).settings(),
    }
}

/// Opens a page of TurboLLM.
#[tauri::command]
pub fn open_page(page: String) {
    link::open_page(&page);
}

#[tauri::command]
pub fn hide_bar(app: AppHandle) {
    shell::hide_bar(&app);
}

/// Makes the bar as high as what it says.
#[tauri::command]
pub async fn fit_bar(app: AppHandle, height: f64) -> Reply<()> {
    shell::fit_bar(&app, height).map_err(say)
}

/// What the bar does after something was typed.
#[derive(Serialize)]
#[serde(tag = "then", rename_all = "snake_case")]
pub enum Next {
    /// Something else has opened.
    Hide,
    Say {
        text: String,
    },
    /// A request is under way; its answer comes as an event.
    Wait,
}

/// What was typed in the bar. The text itself is not logged or stored.
#[tauri::command]
pub async fn submit(app: AppHandle, text: String) -> Reply<Next> {
    let core = core(&app);
    // "Continue" may also be a button's name, so it only counts in a pause.
    let what = builtin(&text).filter(|b| *b != Builtin::Continue || core.is_paused());
    let Some(what) = what else {
        tauri::async_runtime::spawn(async move { core.request(&text).await });
        return Ok(Next::Wait);
    };
    match what {
        Builtin::Help => return Ok(Next::Say { text: HELP.into() }),
        Builtin::Stop => {
            return Ok(if core.stop() {
                Next::Wait
            } else {
                Next::Say {
                    text: "Nothing is running.".into(),
                }
            });
        }
        Builtin::Continue => {
            core.go_on();
            return Ok(Next::Wait);
        }
        Builtin::Hide => {}
        Builtin::Settings => link::open_page("dive"),
        Builtin::Models => link::open_page("models"),
    }
    Ok(Next::Hide)
}

/// Answers the open question with one of its options.
#[tauri::command]
pub fn choose(app: AppHandle, option: usize) {
    let core = core(&app);
    tauri::async_runtime::spawn(async move { core.choose(option).await });
}

#[tauri::command]
pub fn stop(app: AppHandle) {
    core(&app).stop();
}
