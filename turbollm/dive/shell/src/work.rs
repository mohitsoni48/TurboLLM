//! The window a request is about, and the marks drawn on the screen.

use crate::{bar, link};
use async_trait::async_trait;
use dive_agent::known::NO_WINDOW;
use dive_agent::resolve::programs;
use dive_agent::{AgentEvent, Mark, Screen};
use dive_app::Windows;
use dive_app::requests::Tell;
use dive_core::{Action, DiveError, Permit, Picture, Rect, Result, UiElement, WindowSnapshot};
use dive_perception::desktop::{
    Desktop, TopWindow, barrier, capture, front_to_back, in_use, last_used,
};
use dive_perception::ocr::{self, TextSeen};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

const OVERLAY: &str = "overlay";

/// Started with the first request about another program.
type Reader = Arc<Mutex<Option<Arc<Desktop>>>>;

#[derive(Default)]
pub struct FrontWindow {
    reader: Reader,
}

/// The window the user is working in, if there is one. This program's own do
/// not count.
fn front() -> Option<TopWindow> {
    fronts().0
}

/// The window in use, and the one that lies in front whoever uses it.
fn fronts() -> (Option<TopWindow>, Option<TopWindow>) {
    let mut all = front_to_back();
    all.retain(|w| w.pid != std::process::id());
    (
        in_use(&all, last_used()).cloned(),
        in_use(&all, None).cloned(),
    )
}

async fn aside<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| DiveError::other(format!("a piece of work was cut short: {e}")))
}

#[async_trait]
impl Windows for FrontWindow {
    async fn front(&self) -> Result<Arc<dyn Screen>> {
        let front = Front {
            reader: self.reader.clone(),
            place: Mutex::new(Place::Nothing),
        };
        front.move_to(aside(self::front).await?).await?;
        Ok(Arc::new(front))
    }

    fn watch_hands(&self, tell: Tell) -> Result<Box<dyn Send>> {
        Ok(Box::new(dive_input::Watch::start(move |hand, made_up| {
            tell(hand, made_up)
        })?))
    }
}

#[derive(Clone, Copy)]
enum Place {
    /// Another program's window.
    Other(isize),
    /// No window is open.
    Nothing,
}

/// The window a request is about. "Open" and "switch to" change which one
/// that is, so that the next step happens there.
struct Front {
    reader: Reader,
    place: Mutex<Place>,
}

/// How long a program or page may take to show its window.
const OPENS_WITHIN: Duration = Duration::from_secs(10);
/// How long the open Settings window may take to turn to another page.
const TURNS_WITHIN: Duration = Duration::from_millis(1200);

impl Front {
    fn place(&self) -> Place {
        *self.place.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn desktop(&self) -> Result<Arc<Desktop>> {
        let mut d = self.reader.lock().unwrap_or_else(|e| e.into_inner());
        if d.is_none() {
            *d = Some(Arc::new(Desktop::start()?));
        }
        d.clone()
            .ok_or_else(|| DiveError::other("the window reader did not start"))
    }

    async fn move_to(&self, window: Option<TopWindow>) -> Result<()> {
        let place = window.map_or(Place::Nothing, |w| Place::Other(w.handle));
        if let Place::Other(window) = place
            // A window that is out of reach is not even watched.
            && aside(move || barrier(Some(window))).await?.is_none()
        {
            self.desktop()?.watch(window);
        }
        *self.place.lock().unwrap_or_else(|e| e.into_inner()) = place;
        Ok(())
    }

    /// Goes to the window that comes to the front after `start`. `reuses`: a
    /// window with this title only turns to another page.
    async fn after(
        &self,
        reuses: Option<&str>,
        start: impl FnOnce() -> Result<()> + Send + 'static,
    ) -> Result<()> {
        let before = aside(fronts).await?;
        aside(start).await??;
        let stays = before
            .0
            .as_ref()
            .is_some_and(|w| reuses == Some(w.title.as_str()));
        let until = Instant::now() + if stays { TURNS_WITHIN } else { OPENS_WITHIN };
        while Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let now = aside(fronts).await?;
            // One that opened without taking the keyboard counts as well.
            for (now, before) in [(now.0, &before.0), (now.1, &before.1)] {
                if now.is_some() && now != *before {
                    return self.move_to(now).await;
                }
            }
        }
        Ok(())
    }
}

#[async_trait]
impl Screen for Front {
    async fn observe(&self) -> Result<WindowSnapshot> {
        match self.place() {
            Place::Other(window) => self.desktop()?.read(window).await,
            Place::Nothing => Ok(WindowSnapshot {
                title: NO_WINDOW.into(),
                elements: vec![],
            }),
        }
    }

    async fn act(&self, action: &Action, seen: &WindowSnapshot, permit: &Permit) -> Result<()> {
        let permit = permit.clone();
        match action {
            Action::OpenApp { name } => {
                let name = name.clone();
                self.after(name.ends_with(" settings").then_some("Settings"), {
                    let name = name.clone();
                    move || dive_input::open_program(&name, &programs(), &permit)
                })
                .await
            }
            Action::OpenSite { url, .. } => {
                let url = url.clone();
                self.after(None, move || dive_input::open_site(url.expose(), &permit))
                    .await
            }
            Action::SwitchWindow { title } => {
                let title = title.clone();
                let to = aside(move || dive_input::switch_to(&title, &permit)).await??;
                self.move_to(
                    aside(move || front_to_back().into_iter().find(|w| w.handle == to)).await?,
                )
                .await
            }
            _ => match self.place() {
                Place::Other(window) => {
                    let (action, seen) = (action.clone(), seen.clone());
                    self.desktop()?
                        .with(move |r| dive_input::dispatch(r, window, &action, &seen, &permit))
                        .await
                }
                Place::Nothing => Err(DiveError::other("no window is open")),
            },
        }
    }

    async fn barrier(&self, leaving: bool) -> Option<String> {
        let window = if let (Place::Other(w), false) = (self.place(), leaving) {
            Some(w)
        } else {
            None
        };
        aside(move || barrier(window)).await.ok().flatten()
    }

    async fn keyboard_in(&self, field: &UiElement) -> bool {
        let (Place::Other(window), Ok(desktop)) = (self.place(), self.desktop()) else {
            return false;
        };
        let field = field.clone();
        desktop
            .with(move |r| dive_input::keyboard_in(r, window, &field))
            .await
            .unwrap_or(false)
    }

    fn has_picture(&self) -> bool {
        matches!(self.place(), Place::Other(_))
    }

    async fn picture(&self) -> Result<Picture> {
        match self.place() {
            Place::Other(window) => aside(move || capture(window)).await?,
            _ => Err(DiveError::Unsupported(
                "this window cannot be looked at".into(),
            )),
        }
    }

    async fn read_text(&self, picture: &Arc<Picture>) -> Result<Vec<TextSeen>> {
        let picture = picture.clone();
        aside(move || ocr::read(&picture)).await?
    }

    fn may(&self, action: &Action) -> bool {
        match (action, self.place()) {
            (Action::OpenApp { .. } | Action::OpenSite { .. } | Action::SwitchWindow { .. }, _) => {
                dive_input::can_do(action)
            }
            (_, Place::Other(_)) => dive_input::can_do(action),
            (_, Place::Nothing) => false,
        }
    }

    async fn open_windows(&self) -> Vec<String> {
        let all = aside(front_to_back).await.unwrap_or_default();
        all.into_iter()
            .filter(|w| w.pid != std::process::id())
            .map(|w| w.title)
            .collect()
    }

    async fn stirs(&self, within: Duration) {
        match (self.place(), self.desktop()) {
            (Place::Other(_), Ok(desktop)) => desktop.stirs(within).await,
            _ => tokio::time::sleep(within.min(Duration::from_millis(50))).await,
        }
    }
}

impl Drop for Front {
    fn drop(&mut self) {
        if let Some(d) = &*self.reader.lock().unwrap_or_else(|e| e.into_inner()) {
            d.forget();
        }
    }
}

/// A mark in the overlay page's own coordinates.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Drawn {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    label: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Drawing {
    marks: Vec<Drawn>,
    acting: bool,
}

/// What the overlay shows now, for a page that has only just loaded.
#[derive(Default)]
pub struct Current(Mutex<Drawing>, Mutex<Option<(Vec<Mark>, tauri::Monitor)>>);

#[tauri::command]
pub fn drawing(current: tauri::State<'_, Current>) -> Drawing {
    current.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn draw(marks: &[Mark], acting: bool, origin: (i32, i32), scale: f64) -> Drawing {
    let css = |n: i32| f64::from(n) / scale;
    let marks = marks
        .iter()
        .map(|m| Drawn {
            x: css(m.bounds.x - origin.0),
            y: css(m.bounds.y - origin.1),
            w: css(m.bounds.w),
            h: css(m.bounds.h),
            label: m.label.clone(),
        })
        .collect();
    Drawing { marks, acting }
}

/// Makes the overlay's window, hidden, so that the first mark comes at once.
pub fn prepare(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(OVERLAY).is_some() {
        return Ok(());
    }
    WebviewWindowBuilder::new(app, OVERLAY, WebviewUrl::App("overlay.html".into()))
        .title("Turbo Dive marks")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        // Kept out of screenshots, and so out of what the model looks at.
        .content_protected(true)
        .visible(false)
        .build()?;
    Ok(())
}

/// Draws or removes marks. Everything else is none of the overlay's business.
pub fn on_event(app: &AppHandle, e: &AgentEvent) {
    let done = match e {
        AgentEvent::Show { marks, acting } if !marks.is_empty() => show(app, marks, *acting),
        AgentEvent::Clear => clear(app),
        _ => return,
    };
    if let Err(e) = done {
        eprintln!("turbo-dive: the marks could not be drawn: {e}");
    }
}

fn set(app: &AppHandle, d: Drawing) -> tauri::Result<()> {
    *app.state::<Current>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = d.clone();
    app.emit_to(OVERLAY, "drawing", d)
}

fn show(app: &AppHandle, marks: &[Mark], acting: bool) -> tauri::Result<()> {
    prepare(app)?;
    let Some(w) = app.get_webview_window(OVERLAY) else {
        return Ok(());
    };
    let (x, y) = marks[0].bounds.center();
    let inside = |m: &tauri::Monitor| {
        let (at, size) = (m.position(), m.size());
        x >= at.x && y >= at.y && x < at.x + size.width as i32 && y < at.y + size.height as i32
    };
    let Some(monitor) = app
        .available_monitors()?
        .into_iter()
        .find(inside)
        .or(app.primary_monitor()?)
    else {
        return Ok(());
    };
    let (at, size) = (*monitor.position(), *monitor.size());
    w.set_position(PhysicalPosition::new(at.x, at.y))?;
    w.set_size(PhysicalSize::new(size.width, size.height))?;
    set(
        app,
        draw(marks, acting, (at.x, at.y), monitor.scale_factor()),
    )?;
    if !w.is_visible()? {
        w.show()?;
        // Every click goes to what is beneath. On Linux this only works on
        // a window that has been shown.
        w.set_ignore_cursor_events(true)?;
    }
    *app.state::<Current>()
        .1
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some((marks.to_vec(), monitor.clone()));
    make_way(app, marks, &monitor, None)
}

/// The bar has a new height, in the screen's pixels.
pub fn keep_clear(app: &AppHandle, height: f64) -> tauri::Result<()> {
    let marked = app
        .state::<Current>()
        .1
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let marked = marked.or_else(|| {
        Some((
            Vec::new(),
            app.get_webview_window("bar")?.current_monitor().ok()??,
        ))
    });
    marked.map_or(Ok(()), |(marks, monitor)| {
        make_way(app, &marks, &monitor, Some(height as u32))
    })
}

fn clear(app: &AppHandle) -> tauri::Result<()> {
    *app.state::<Current>()
        .1
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    set(app, Drawing::default())?;
    bar_goes_home(app);
    match app.get_webview_window(OVERLAY) {
        Some(w) => w.hide(),
        None => Ok(()),
    }
}

/// Back to where the user wants it, after it has made way for a mark. Not
/// while a task goes on: the next mark may be there as well.
pub fn bar_goes_home(app: &AppHandle) {
    let marked = app
        .state::<Current>()
        .1
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_some();
    if let Some(w) = app.get_webview_window("bar")
        && !marked
        && !link::is_working()
        && !bar::is_moving(app)
        && w.is_visible().unwrap_or(false)
    {
        let _ = bar::put(app, &w);
    }
}

/// The bar must not lie on what the user is to click.
fn make_way(
    app: &AppHandle,
    marks: &[Mark],
    monitor: &tauri::Monitor,
    new_height: Option<u32>,
) -> tauri::Result<()> {
    let Some(bar) = app.get_webview_window("bar") else {
        return Ok(());
    };
    let (at, mut size) = (bar.outer_position()?, bar.outer_size()?);
    size.height = new_height.unwrap_or(size.height);
    let screen = Rect::new(
        monitor.position().x,
        monitor.position().y,
        monitor.size().width as i32,
        monitor.size().height as i32,
    );
    let to = place(
        Rect::new(at.x, at.y, size.width as i32, size.height as i32),
        marks,
        screen,
    );
    if to != at.y {
        bar::put_at(app, &bar, at.x, to)
    } else {
        Ok(())
    }
}

/// The height on the screen where all of the bar is seen and, if there is
/// room, no mark is under it. It stays where it is when that is such a place.
fn place(bar: Rect, marks: &[Mark], screen: Rect) -> i32 {
    let (top, last) = (screen.y, screen.y + screen.h - bar.h);
    let free = |y: i32| !marks.iter().any(|m| overlap(&Rect { y, ..bar }, &m.bounds));
    let places = [
        bar.y,
        last - screen.h / 12,
        last - screen.h / 60,
        top + screen.h / 40,
        top + screen.h * 4 / 25,
    ];
    places
        .into_iter()
        .find(|y| (top..=last).contains(y) && free(*y))
        .unwrap_or(bar.y.min(last).max(top))
}

fn overlap(a: &Rect, b: &Rect) -> bool {
    // A little air around the mark for its ring and words.
    const AIR: i32 = 44;
    a.x < b.x + b.w + AIR && b.x < a.x + a.w + AIR && a.y < b.y + b.h + AIR && b.y < a.y + a.h + AIR
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bar_is_all_on_the_screen_and_off_the_marks() {
        let screen = Rect::new(0, 0, 1280, 960);
        let mark = |y, h| Mark {
            bounds: Rect::new(300, y, 680, h),
            label: String::new(),
        };
        let bar = |y, h| Rect::new(310, y, 660, h);
        assert_eq!(
            place(bar(150, 184), &[mark(700, 40)], screen),
            150,
            "it stays"
        );
        let low = place(bar(150, 184), &[mark(330, 170)], screen);
        assert_eq!(low, 696, "below the marks");
        // It grows there: moved up, still below the marks.
        let grown = place(bar(low, 379), &[mark(330, 170)], screen);
        assert!(grown + 379 <= 960 && grown >= 544, "{grown}");
        // No room beside the marks: being seen comes first.
        assert_eq!(place(bar(low, 420), &[mark(100, 800)], screen), 540);
        // A second monitor, left of the first.
        let left = Rect::new(-1920, 200, 1920, 1080);
        assert_eq!(
            place(Rect::new(-1300, 1200, 660, 300), &[], left),
            1280 - 300 - 90
        );
    }

    #[test]
    fn marks_are_placed_for_the_monitor_and_its_scale() {
        let m = Mark {
            bounds: Rect::new(2220, 330, 150, 60),
            label: "Click it".into(),
        };
        let d = draw(&[m], true, (1920, 0), 1.5);
        assert_eq!(
            d.marks[0],
            Drawn {
                x: 200.0,
                y: 220.0,
                w: 100.0,
                h: 40.0,
                label: "Click it".into()
            }
        );
    }

    #[test]
    fn the_bar_makes_way_only_when_it_is_in_the_way() {
        let bar = Rect::new(300, 150, 660, 180);
        assert!(overlap(&bar, &Rect::new(400, 200, 50, 20)));
        assert!(
            overlap(&bar, &Rect::new(400, 335, 50, 20)),
            "too close for the words"
        );
        assert!(!overlap(&bar, &Rect::new(400, 420, 50, 20)));
        assert!(!overlap(&bar, &Rect::new(10, 200, 50, 20)));
    }
}
