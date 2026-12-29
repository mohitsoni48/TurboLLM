//! The windows, the global shortcut and the life of the program.

use crate::{card, commands, ear, link, work};
use async_trait::async_trait;
use dive_app::{App, Event, Models, Parts};
use dive_runtime::{ModelRuntime, TurboLlm};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Only the input box. It grows when there is something the user must read.
const BAR: (f64, f64) = (560.0, 58.0);

/// Why the global shortcut does not work, when it does not.
#[derive(Default)]
pub struct ShortcutProblem(Mutex<Option<String>>);

impl ShortcutProblem {
    pub fn get(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set(&self, why: Option<String>) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = why;
    }
}

/// TurboLLM, where the model is.
pub struct Brain(pub Arc<TurboLlm>);

struct FromTurbo(Arc<TurboLlm>);

#[async_trait]
impl Models for FromTurbo {
    async fn loaded(&self) -> Option<Arc<dyn ModelRuntime>> {
        self.0.model().await.map(|rt| rt as Arc<dyn ModelRuntime>)
    }
}

fn build(handle: &AppHandle, turbo: Arc<TurboLlm>, data_dir: PathBuf) -> dive_core::Result<App> {
    let screens = handle.clone();
    let parts = Parts {
        data_dir,
        models: Box::new(FromTurbo(turbo)),
        windows: Box::new(work::FrontWindow::default()),
    };
    App::new(parts, move |e: Event| {
        match &e {
            Event::Changed => link::state(&screens),
            Event::Working { on } => link::working(&screens, *on),
            Event::Agent { agent } => work::on_event(&screens, agent),
            Event::Confirm { ask } => card::show(&screens, ask),
            Event::ConfirmGone => card::hide(&screens),
            Event::Paused { on: true, .. } => show_paused(&screens),
            _ => {}
        }
        let _ = screens.emit("app-event", e);
    })
}

/// Runs what may open a window away from the main thread. On Windows a window
/// that is opened while the main thread handles an event stays white.
fn aside(app: &AppHandle, work: impl FnOnce(&AppHandle) + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || work(&app));
}

pub fn core(app: &AppHandle) -> Arc<App> {
    app.state::<Arc<App>>().inner().clone()
}

/// The notice before "Do it" is turned on for the first time.
pub fn show_agree(app: &AppHandle) -> tauri::Result<()> {
    match app.get_webview_window("agree") {
        Some(w) => {
            w.unminimize()?;
            w.show()?;
            w.set_focus()?;
        }
        None => {
            let w = WebviewWindowBuilder::new(app, "agree", WebviewUrl::App("agree.html".into()))
                .title("Turn on Do it?")
                .inner_size(700.0, 600.0)
                .min_inner_size(680.0, 520.0)
                .center()
                .build()?;
            w.set_focus()?;
        }
    }
    // The bar is always on top and would lie over the notice.
    hide_bar(app);
    Ok(())
}

pub fn hide_bar(app: &AppHandle) {
    // It never listens unseen.
    app.state::<ear::Ear>().close();
    if let Some(w) = app.get_webview_window("bar") {
        let _ = w.hide();
    }
}

/// A pause must be seen even when the bar was hidden.
fn show_paused(app: &AppHandle) {
    if let Some(w) = app
        .get_webview_window("bar")
        .filter(|w| !w.is_visible().unwrap_or(true))
    {
        let _ = w.show();
    }
}

/// Makes the bar as high as what it says, within limits. `wanted` is in the
/// page's own pixels.
pub fn fit_bar(app: &AppHandle, wanted: f64) -> tauri::Result<()> {
    const HIGHEST: f64 = 420.0;
    let Some(bar) = app.get_webview_window("bar") else {
        return Ok(());
    };
    let height = if wanted.is_finite() {
        wanted.clamp(BAR.1, HIGHEST)
    } else {
        BAR.1
    };
    bar.set_size(tauri::LogicalSize::new(BAR.0, height))?;
    // It may have grown over what is marked.
    work::keep_clear(app, height * bar.scale_factor()?)
}

/// How long the bar's page may take before the bar is shown without it.
const PAGE_WITHIN: Duration = Duration::from_secs(3);
/// Between making one window and the next. Making one can keep the whole
/// program waiting for seconds on a slow PC.
const REST: Duration = Duration::from_secs(2);

/// Makes the windows before they are needed, hidden and one after the other,
/// so that the first press of the shortcut finds the bar there.
fn prepare(app: &AppHandle) {
    let bar = |app: &AppHandle| bar(app).map(drop);
    for make in [
        &bar as &dyn Fn(&AppHandle) -> tauri::Result<()>,
        &work::prepare,
        &card::prepare,
    ] {
        while core(app).is_working() {
            std::thread::sleep(Duration::from_millis(500));
        }
        if let Err(e) = make(app) {
            eprintln!("turbo-dive: a window could not be opened: {e}");
        }
        std::thread::sleep(REST);
    }
}

/// The bar's window. It is made once and then only shown and hidden.
fn bar(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _making = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(w) = app.get_webview_window("bar") {
        return Ok(w);
    }
    let (loaded, page) = std::sync::mpsc::channel();
    let w = WebviewWindowBuilder::new(app, "bar", WebviewUrl::App("bar.html".into()))
        .title("Turbo Dive")
        .inner_size(BAR.0, BAR.1)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .on_page_load(move |_, p| {
            if p.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = loaded.send(());
            }
        })
        .build()?;
    // Without its page the bar is only a black box.
    let _ = page.recv_timeout(PAGE_WITHIN);
    // Alt+F4 hides the bar like Esc does; the program stays.
    let hidden = w.clone();
    w.on_window_event(move |e| match e {
        tauri::WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            hide_bar(hidden.app_handle());
        }
        tauri::WindowEvent::Focused(false) => {
            *hidden
                .state::<BarLeft>()
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
        }
        _ => {}
    });
    Ok(w)
}

pub fn show_bar(app: &AppHandle) -> tauri::Result<()> {
    let bar = bar(app)?;
    if let Some(m) = app.primary_monitor()? {
        let (scale, at, size) = (m.scale_factor(), m.position(), m.size());
        let x = f64::from(at.x) + (f64::from(size.width) - BAR.0 * scale) / 2.0;
        let y = f64::from(at.y) + f64::from(size.height) * 0.16;
        bar.set_position(tauri::PhysicalPosition::new(x, y))?;
    }
    bar.show()?;
    bar.set_focus()?;
    // The page inside it too: a window can have the keyboard without its page.
    AsRef::<tauri::Webview>::as_ref(&bar).set_focus()?;
    bar.emit("bar-shown", ())?;
    Ok(())
}

/// When the bar last lost the keyboard. Pressing the shortcut can itself take
/// it away for a moment, so "just now" still counts as having it.
#[derive(Default)]
pub struct BarLeft(Mutex<Option<Instant>>);

const JUST_NOW: Duration = Duration::from_millis(400);

fn toggle_bar(app: &AppHandle) {
    // Before the bar takes the keyboard.
    dive_perception::desktop::follow_use();
    let just_left = app
        .state::<BarLeft>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some_and(|t| t.elapsed() < JUST_NOW);
    match app.get_webview_window("bar") {
        Some(w)
            if w.is_visible().unwrap_or(false)
                && (just_left || w.is_focused().unwrap_or(false)) =>
        {
            let _ = w.emit("bar-leave", ());
        }
        _ => {
            if let Err(e) = show_bar(app) {
                eprintln!("turbo-dive: the bar could not be shown: {e}");
            }
        }
    }
}

/// Makes `text` the global shortcut and saves it. On failure the old one stays.
pub fn set_shortcut(app: &AppHandle, text: &str) -> std::result::Result<(), String> {
    let new: Shortcut = text
        .parse()
        .map_err(|_| format!("{text} cannot be used as a shortcut."))?;
    use tauri_plugin_global_shortcut::Modifiers as M;
    if !new.mods.intersects(M::CONTROL | M::ALT | M::SUPER) {
        return Err("Use Ctrl, Alt or the Windows key together with another key.".into());
    }
    let keys = app.global_shortcut();
    let core = core(app);
    let old = core.settings().shortcut;
    let worked = app.state::<ShortcutProblem>().get().is_none();
    let _ = keys.unregister_all();
    if keys.register(new).is_err() {
        if worked {
            let _ = keys.register(old.as_str());
        }
        return Err(format!(
            "Another program already uses {text}. Choose a different shortcut."
        ));
    }
    app.state::<ShortcutProblem>().set(None);
    core.change_settings(|s| s.shortcut = text.into())
        .map_err(|e| e.to_string())
}

pub fn run(url: &str, data_dir: PathBuf) {
    let turbo = match TurboLlm::new(url) {
        Ok(t) => Arc::new(t),
        Err(e) => {
            eprintln!("turbo-dive: {e}");
            std::process::exit(2);
        }
    };
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app, _, e| {
            if e.state == ShortcutState::Pressed {
                aside(app, toggle_bar);
            }
        }).build())
        .manage(Brain(turbo.clone()))
        .manage(ShortcutProblem::default())
        .manage(BarLeft::default())
        .manage(work::Current::default())
        .manage(card::Asked::default())
        .manage(ear::Ear::default())
        .invoke_handler(tauri::generate_handler![
            commands::view,
            commands::open_page,
            commands::hide_bar,
            commands::fit_bar,
            commands::submit,
            commands::choose,
            commands::stop,
            card::set_mode,
            card::card,
            card::answer_card,
            card::go_on,
            card::agree_to_do_it,
            ear::listen,
            ear::hush,
            work::drawing,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            dive_perception::desktop::follow_use();
            app.manage(Arc::new(build(&handle, turbo, data_dir)?));
            let wanted = core(&handle).settings().shortcut;
            if handle.global_shortcut().register(wanted.as_str()).is_err() {
                let why = format!("{wanted} does not work, because another program uses it. Choose another shortcut.");
                handle.state::<ShortcutProblem>().set(Some(why));
            }
            link::state(&handle);
            link::listen(handle.clone());
            aside(&handle, prepare);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the program could not start");
    app.run(|_, event| {
        // It runs until TurboLLM ends it, with or without a window.
        if let RunEvent::ExitRequested {
            code: None, api, ..
        } = event
        {
            api.prevent_exit();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use dive_app::settings::DEFAULT_SHORTCUT;

    #[test]
    fn the_default_shortcut_can_be_registered() {
        assert!(DEFAULT_SHORTCUT.parse::<Shortcut>().is_ok());
    }
}
