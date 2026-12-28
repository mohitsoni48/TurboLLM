//! The Confirm card: a small window of its own that only a person's click can
//! answer, and the notice before "Do it" is turned on.

use crate::shell::{self, core};
use dive_agent::Confirm;
use dive_core::{Mode, Rect};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

const CARD: &str = "confirm";
const SIZE: (f64, f64) = (460.0, 216.0);

/// What the card asks now, for a page that has only just loaded.
#[derive(Default)]
pub struct Asked(Mutex<Option<Confirm>>);

fn set(app: &AppHandle, ask: Option<Confirm>) {
    *app.state::<Asked>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = ask.clone();
    let _ = app.emit_to(CARD, "card", ask);
}

#[tauri::command]
pub fn card(asked: tauri::State<'_, Asked>) -> Option<Confirm> {
    asked.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Makes the card's window, hidden, so that it comes at once when needed.
pub fn prepare(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(CARD).is_some() {
        return Ok(());
    }
    WebviewWindowBuilder::new(app, CARD, WebviewUrl::App("confirm.html".into()))
        .title("Turbo Dive asks")
        .inner_size(SIZE.0, SIZE.1)
        // GTK gives a fixed-size window the height its page would like.
        .resizable(cfg!(target_os = "linux"))
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        // It never takes the keyboard: what the user is typing elsewhere must
        // not land on it, and only a click may answer it.
        .focused(false)
        .focusable(false)
        .visible(false)
        .build()?;
    Ok(())
}

pub fn show(app: &AppHandle, ask: &Confirm) {
    set(app, Some(ask.clone()));
    let shown = prepare(app).and_then(|()| {
        let Some(w) = app.get_webview_window(CARD) else {
            return Ok(());
        };
        if let Some(at) = place(app, ask.at.as_ref())? {
            w.set_position(at)?;
        }
        w.show()?;
        // Some window managers place a window again when it appears.
        if let Some(at) = place(app, ask.at.as_ref())? {
            w.set_position(at)?;
        }
        Ok(())
    });
    if let Err(e) = shown {
        // Without the card nobody can say yes, so the action never happens.
        eprintln!("turbo-dive: the Confirm card could not be shown: {e}");
        core(app).answer_card(false, None);
    }
}

pub fn hide(app: &AppHandle) {
    set(app, None);
    if let Some(w) = app.get_webview_window(CARD) {
        let _ = w.hide();
    }
}

/// Where it covers neither the control nor the command bar.
fn place(app: &AppHandle, control: Option<&Rect>) -> tauri::Result<Option<PhysicalPosition<i32>>> {
    let (x, y) = control.map_or((i32::MIN, 0), Rect::center);
    let monitors = app.available_monitors()?;
    let holds = |m: &&tauri::Monitor| {
        let (at, size) = (m.position(), m.size());
        x >= at.x && y >= at.y && x < at.x + size.width as i32 && y < at.y + size.height as i32
    };
    let Some(m) = monitors
        .iter()
        .find(holds)
        .cloned()
        .or(app.primary_monitor()?)
    else {
        return Ok(None);
    };
    let screen = Rect::new(
        m.position().x,
        m.position().y,
        m.size().width as i32,
        m.size().height as i32,
    );
    let size = (
        (SIZE.0 * m.scale_factor()) as i32,
        (SIZE.1 * m.scale_factor()) as i32,
    );
    let bar = app
        .get_webview_window("bar")
        .filter(|b| b.is_visible().unwrap_or(false));
    let bar = bar.and_then(|b| {
        Some(Rect::new(
            b.outer_position().ok()?.x,
            b.outer_position().ok()?.y,
            b.outer_size().ok()?.width as i32,
            b.outer_size().ok()?.height as i32,
        ))
    });
    let taken: Vec<Rect> = control.copied().into_iter().chain(bar).collect();
    let (x, y) = free_place(screen, size, &taken);
    Ok(Some(PhysicalPosition::new(x, y)))
}

/// The first of nine places that is free, starting in the middle.
fn free_place(screen: Rect, (w, h): (i32, i32), taken: &[Rect]) -> (i32, i32) {
    let at = |part: i32, room: i32| (room * part / 100).max(0);
    let places = [45, 85, 8].into_iter().flat_map(|y| {
        [50, 5, 95].map(|x| {
            (
                screen.x + at(x, screen.w - w),
                screen.y + at(y, screen.h - h),
            )
        })
    });
    let overlaps =
        |(x, y): (i32, i32), r: &Rect| x < r.x + r.w && r.x < x + w && y < r.y + r.h && r.y < y + h;
    let middle = (
        screen.x + at(50, screen.w - w),
        screen.y + at(45, screen.h - h),
    );
    places
        .into_iter()
        .find(|p| !taken.iter().any(|r| overlaps(*p, r)))
        .unwrap_or(middle)
}

/// The card's answer. `button` is the Confirm button in the page's own
/// coordinates. Returns whether the answer was taken: a "yes" that no
/// person's click stands behind is not.
#[tauri::command]
pub async fn answer_card(app: AppHandle, yes: bool, button: Option<[f64; 4]>) -> bool {
    let on_screen = button.and_then(|[x, y, w, h]| {
        let card = app.get_webview_window(CARD)?;
        let (at, scale) = (card.inner_position().ok()?, card.scale_factor().ok()?);
        let px = |n: f64| (n * scale).round() as i32;
        Some(Rect::new(at.x + px(x), at.y + px(y), px(w), px(h)))
    });
    // The page may hear of the click a moment before the watcher tells of it.
    let mut taken = core(&app).answer_card(yes, on_screen);
    for _ in 0..15 {
        if taken {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        taken = core(&app).answer_card(yes, on_screen);
    }
    taken
}

/// After a pause: goes on with the task.
#[tauri::command]
pub fn go_on(app: AppHandle) {
    core(&app).go_on();
}

/// Sets the mode. "Do it" opens its notice first, unless the user has agreed
/// before; then this returns false.
///
/// Async, like every command that opens a window: on Windows a window opened
/// in any other command stays white and the whole program stands still.
#[tauri::command]
pub async fn set_mode(app: AppHandle, mode: Mode) -> Result<bool, String> {
    let done = core(&app).set_mode(mode).map_err(|e| e.to_string())?;
    if !done {
        shell::show_agree(&app).map_err(|e| e.to_string())?;
    }
    Ok(done)
}

/// The notice's answer.
#[tauri::command]
pub async fn agree_to_do_it(app: AppHandle, yes: bool) -> Result<(), String> {
    if yes {
        core(&app).agree_to_do_it().map_err(|e| e.to_string())?;
    }
    shell::show_bar(&app).map_err(|e| e.to_string())?;
    match app.get_webview_window("agree") {
        Some(w) => w.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_covers_neither_the_control_nor_the_bar() {
        let screen = Rect::new(0, 0, 1280, 960);
        let size = (460, 216);
        assert_eq!(free_place(screen, size, &[]), (410, 334));
        let bar = Rect::new(310, 150, 660, 220);
        let (x, y) = free_place(screen, size, &[bar]);
        assert!(x + 460 <= 310 || y >= 370, "{x},{y}");
        for cx in (0..1200).step_by(90) {
            for cy in (0..900).step_by(60) {
                let control = Rect::new(cx, cy, 120, 40);
                let (x, y) = free_place(screen, size, &[control, bar]);
                let apart =
                    |r: &Rect| x >= r.x + r.w || r.x >= x + 460 || y >= r.y + r.h || r.y >= y + 216;
                assert!(apart(&control) && apart(&bar), "{control:?} -> {x},{y}");
                assert!(x >= 0 && y >= 0 && x + 460 <= 1280 && y + 216 <= 960);
            }
        }
        // A second monitor to the left.
        let (x, _) = free_place(Rect::new(-1920, 0, 1920, 1080), size, &[]);
        assert!((-1920..-460).contains(&x));
    }
}
