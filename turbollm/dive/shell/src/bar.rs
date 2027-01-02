//! Where the bar is and how large: the user moves it by its handle, makes it
//! larger or smaller at its corner, and finds it there the next time.

use crate::{link, shell::core, work};
use dive_core::Rect;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

/// Only the input box. The window grows when there is something to read.
pub const DEFAULT: (f64, f64) = (440.0, 46.0);
const SMALLEST: (f64, f64) = (260.0, 40.0);
const LARGEST: (f64, f64) = (1400.0, 90.0);
/// With what it says below the box.
const HIGHEST: f64 = 420.0;

/// What happens to the bar between two savings.
#[derive(Default)]
pub struct Moves(Mutex<State>);

#[derive(Default)]
struct State {
    /// The user holds the handle: moves are theirs until the bar is put
    /// somewhere by this program.
    dragged: bool,
    /// Where they have put it, not saved yet.
    to: Option<(i32, i32)>,
    /// A thread waits for them to be done with moving it, to save the place.
    saving: bool,
    /// The box while the user pulls at it, not saved yet.
    size: Option<(f64, f64)>,
    /// How high the window is now, in the page's pixels.
    height: Option<f64>,
}

fn state(app: &AppHandle) -> std::sync::MutexGuard<'_, State> {
    app.state::<Moves>()
        .inner()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

type Reply<T> = std::result::Result<T, String>;

fn say(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn within(size: (f64, f64)) -> (f64, f64) {
    let one = |v: f64, least: f64, most: f64, usual: f64| {
        if v.is_finite() {
            v.clamp(least, most)
        } else {
            usual
        }
    };
    (
        one(size.0, SMALLEST.0, LARGEST.0, DEFAULT.0),
        one(size.1, SMALLEST.1, LARGEST.1, DEFAULT.1),
    )
}

/// The box as the user wants it.
pub fn size(app: &AppHandle) -> (f64, f64) {
    let pulled = state(app).size;
    within(
        pulled
            .or_else(|| core(app).settings().bar_size)
            .unwrap_or(DEFAULT),
    )
}

/// The user has taken the handle, at this point of the page, and the mouse has
/// moved since.
#[tauri::command]
pub fn drag_bar(app: AppHandle, x: f64, y: f64) -> Reply<()> {
    let Some(bar) = app.get_webview_window("bar") else {
        return Ok(());
    };
    state(&app).dragged = true;
    // The same point is under the mouse again.
    let (mouse, scale) = (
        app.cursor_position().map_err(say)?,
        bar.scale_factor().map_err(say)?,
    );
    bar.set_position(PhysicalPosition::new(
        (mouse.x - x * scale).round() as i32,
        (mouse.y - y * scale).round() as i32,
    ))
    .map_err(say)?;
    bar.start_dragging().map_err(say)
}

pub fn moved(app: &AppHandle, to: PhysicalPosition<i32>) {
    const STILL: Duration = Duration::from_millis(400);
    let mut s = state(app);
    // A window that is put away is far off the screen.
    if !s.dragged || to.x <= -32000 {
        return;
    }
    s.to = Some((to.x, to.y));
    if s.saving {
        return;
    }
    s.saving = true;
    let app = app.clone();
    std::thread::spawn(move || {
        let mut before = None;
        loop {
            let now = state(&app).to;
            if now == before {
                break;
            }
            before = now;
            std::thread::sleep(STILL);
        }
        state(&app).saving = false;
        keep(&app);
    });
}

/// The user is moving it now, or has just let go.
pub fn is_moving(app: &AppHandle) -> bool {
    state(app).saving
}

/// Saves where the user has put it.
pub fn keep(app: &AppHandle) {
    let Some(to) = state(app).to.take() else {
        return;
    };
    if let Err(e) = core(app).change_settings(|s| s.bar_at = Some(to)) {
        eprintln!("turbo-dive: the place of the bar was not saved: {e}");
    }
}

/// Moves the bar for this program's own reasons.
pub fn put_at(app: &AppHandle, bar: &WebviewWindow, x: i32, y: i32) -> tauri::Result<()> {
    state(app).dragged = false;
    bar.set_position(PhysicalPosition::new(x, y))
}

/// Puts the bar where it belongs: where the user has left it, or at the top
/// of the screen.
pub fn put(app: &AppHandle, bar: &WebviewWindow) -> tauri::Result<()> {
    keep(app);
    let monitors = app.available_monitors()?;
    let Some(first) = app.primary_monitor()?.or_else(|| monitors.first().cloned()) else {
        return Ok(());
    };
    let area = |m: &tauri::Monitor| {
        let a = m.work_area();
        Rect::new(
            a.position.x,
            a.position.y,
            a.size.width as i32,
            a.size.height as i32,
        )
    };
    let wanted = core(app).settings().bar_at;
    let (width, box_height) = size(app);
    // Whole screens: dropped on the taskbar it still belongs to this one.
    let screens: Vec<Rect> = monitors
        .iter()
        .map(|m| {
            let (at, size) = (m.position(), m.size());
            Rect::new(at.x, at.y, size.width as i32, size.height as i32)
        })
        .collect();
    let there = wanted
        .and_then(|(x, y)| screen_of(Rect::new(x, y, width as i32, box_height as i32), &screens))
        .and_then(|i| monitors.get(i));
    // The screen that it was on may be gone.
    let wanted = there.and(wanted);
    let screen = there.unwrap_or(&first);
    let height = state(app).height.unwrap_or(box_height).max(box_height);
    let scale = screen.scale_factor();
    let (x, y) = home(
        wanted,
        ((width * scale) as i32, (height * scale) as i32),
        area(screen),
    );
    put_at(app, bar, x, y)?;
    bar.set_size(LogicalSize::new(width, height))
}

/// The screen that shows the most of it, if any does.
fn screen_of(bar: Rect, screens: &[Rect]) -> Option<usize> {
    let shared = |s: &Rect| {
        let w = (bar.x + bar.w).min(s.x + s.w) - bar.x.max(s.x);
        let h = (bar.y + bar.h).min(s.y + s.h) - bar.y.max(s.y);
        i64::from(w.max(0)) * i64::from(h.max(0))
    };
    (0..screens.len())
        .max_by_key(|i| shared(&screens[*i]))
        .filter(|i| shared(&screens[*i]) > 0)
}

/// All of the bar on the screen, as near as can be to where it is wanted.
fn home(wanted: Option<(i32, i32)>, (w, h): (i32, i32), screen: Rect) -> (i32, i32) {
    let (x, y) = wanted.unwrap_or((screen.x + (screen.w - w) / 2, screen.y + screen.h / 60));
    let into = |v: i32, from: i32, room: i32| v.min(from + room).max(from);
    (
        into(x, screen.x, screen.w - w),
        into(y, screen.y, screen.h - h),
    )
}

/// Makes the window as high as the box and what it says, within limits.
/// `height` is in the page's own pixels.
#[tauri::command]
pub async fn fit_bar(app: AppHandle, height: f64) -> Reply<()> {
    let Some(bar) = app.get_webview_window("bar") else {
        return Ok(());
    };
    let (width, least) = size(&app);
    let height = if height.is_finite() {
        height.clamp(least, HIGHEST.max(least))
    } else {
        least
    };
    state(&app).height = Some(height);
    bar.set_size(LogicalSize::new(width, height)).map_err(say)?;
    if height <= least && !link::is_working() {
        work::bar_goes_home(&app);
        return Ok(());
    }
    // It may have grown over what is marked.
    let scale = bar.scale_factor().map_err(say)?;
    work::keep_clear(&app, height * scale).map_err(say)
}

/// The user pulls at the corner. `words` is how high the part below the box
/// is. `done` when they let go: only then it is saved.
#[tauri::command]
pub async fn size_bar(
    app: AppHandle,
    width: f64,
    height: f64,
    words: f64,
    done: bool,
) -> Reply<()> {
    let size = within((width, height));
    let all = (size.1 + words.max(0.0)).min(HIGHEST);
    {
        let mut s = state(&app);
        (s.size, s.height) = (Some(size), Some(all));
    }
    if let Some(bar) = app.get_webview_window("bar") {
        bar.set_size(LogicalSize::new(size.0, all)).map_err(say)?;
    }
    if done {
        core(&app)
            .change_settings(|s| s.bar_size = Some(size))
            .map_err(say)?;
        state(&app).size = None;
    }
    Ok(())
}

/// Back to the first place and size.
#[tauri::command]
pub async fn reset_bar(app: AppHandle) -> Reply<()> {
    {
        let mut s = state(&app);
        (s.dragged, s.to, s.size, s.height) = (false, None, None, None);
    }
    core(&app)
        .change_settings(|s| (s.bar_at, s.bar_size) = (None, None))
        .map_err(say)?;
    app.get_webview_window("bar")
        .map_or(Ok(()), |bar| put(&app, &bar))
        .map_err(say)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_starts_at_the_top_and_stays_where_it_is_put() {
        let screen = Rect::new(0, 0, 1920, 1040);
        let size = (440, 46);
        assert_eq!(home(None, size, screen), (740, 17));
        assert_eq!(home(Some((30, 900)), size, screen), (30, 900));
        assert_eq!(home(Some((1900, 1030)), size, screen), (1480, 994));
        // Left of the first screen, where another one is.
        let left = Rect::new(-1280, 100, 1280, 700);
        assert_eq!(home(Some((-1300, 90)), size, left), (-1280, 100));
        // Wider than the screen: its beginning is seen.
        assert_eq!(home(Some((50, 50)), (3000, 46), screen).0, 0);
    }

    #[test]
    fn it_belongs_to_the_screen_that_shows_it() {
        let screens = [
            Rect::new(0, 0, 1920, 1080),
            Rect::new(-1280, 100, 1280, 700),
        ];
        let on = |x, y| screen_of(Rect::new(x, y, 440, 46), &screens);
        assert_eq!(on(30, 900), Some(0));
        assert_eq!(on(700, 1070), Some(0), "on the taskbar");
        assert_eq!(on(-400, 300), Some(1), "mostly on the other");
        assert_eq!(on(-100, 300), Some(0));
        assert_eq!(on(3000, 400), None, "that screen is gone");
    }

    #[test]
    fn its_size_has_limits() {
        assert_eq!(within((10.0, 10.0)), SMALLEST);
        assert_eq!(within((9000.0, 9000.0)), LARGEST);
        assert_eq!(within(DEFAULT), DEFAULT);
        assert_eq!(within((f64::NAN, 50.0)), (DEFAULT.0, 50.0));
    }
}
