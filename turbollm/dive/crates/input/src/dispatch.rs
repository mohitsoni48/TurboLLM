//! Carries out an action in a window, trying each suitable way in turn.

use crate::way::{Way, ways};
use crate::{send, strokes};
use dive_core::{
    Action, DiveError, MouseButton, Permit, Result, TargetRef, UiElement, WindowSnapshot,
};
use dive_perception::desktop::{WindowReader, front_to_back};
use std::ffi::OsString;
use std::os::windows::ffi::OsStringExt;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use uiautomation::UIElement;
use uiautomation::patterns::*;
use uiautomation::types::ExpandCollapseState;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::SystemInformation::{GetSystemDirectoryW, GetSystemWindowsDirectoryW};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, SW_SHOWNORMAL};
use windows::core::{HSTRING, w};

/// What Windows itself says about it helps nobody.
fn failed(_: uiautomation::Error) -> DiveError {
    DiveError::other("That control did not accept it. Please try again.")
}

/// Letters typed where no text goes are shortcuts: they may do anything.
const NO_FIELD: &str = "The keyboard is not in a text field, so I did not type. Click the field first, or name it: \u{201c}type hello into Search\u{201d}.";

/// Whether this kind of action can be carried out here.
pub fn can_do(action: &Action) -> bool {
    action.sends_input()
}

/// A way that failed only after this long may have worked after all: a
/// button that opens a dialog can keep its caller waiting. Nothing else is
/// tried then, or it would be pressed twice.
const MAY_HAVE_WORKED: Duration = Duration::from_secs(1);

/// `permit` is asked right before each thing that is sent.
pub fn dispatch(
    reader: &WindowReader,
    window: isize,
    action: &Action,
    seen: &WindowSnapshot,
    permit: &Permit,
) -> Result<()> {
    let target = match action {
        Action::Click { target, .. } => Some(*target),
        Action::Type { target, .. } => *target,
        _ => None,
    };
    let on = match target {
        Some(TargetRef::Element { id }) => Some(seen.element(id).ok_or_else(|| {
            DiveError::InvalidRequest(format!("control {id} is not in this window"))
        })?),
        _ => None,
    };
    // Looked up again right before use: what was seen may have moved or gone.
    let live = on.map(|e| reader.find_live(window, e)).transpose()?;
    let mut last = DiveError::Unsupported(format!("there is no way to do {} here", action.kind()));
    for way in ways(action, on) {
        permit.check()?;
        let begun = Instant::now();
        match go(
            reader,
            way,
            window,
            action,
            target,
            on,
            live.as_ref(),
            permit,
        ) {
            Ok(()) => return Ok(()),
            Err(e @ DiveError::Held) => return Err(e),
            Err(e) if begun.elapsed() > MAY_HAVE_WORKED => return Err(e),
            Err(e) => last = e,
        }
    }
    Err(last)
}

#[allow(clippy::too_many_arguments)]
fn go(
    reader: &WindowReader,
    way: Way,
    window: isize,
    action: &Action,
    target: Option<TargetRef>,
    on: Option<&UiElement>,
    live: Option<&UIElement>,
    permit: &Permit,
) -> Result<()> {
    let control = || live.ok_or_else(|| DiveError::InvalidRequest("no control was named".into()));
    match (way, action) {
        (Way::Toggle, _) => control()?
            .get_pattern::<UITogglePattern>()
            .and_then(|p| p.toggle())
            .map_err(failed),
        (Way::Select, _) => control()?
            .get_pattern::<UISelectionItemPattern>()
            .and_then(|p| p.select())
            .map_err(failed),
        (Way::Invoke, _) => control()?
            .get_pattern::<UIInvokePattern>()
            .and_then(|p| p.invoke())
            .map_err(failed),
        (Way::Expand, _) => control()?
            .get_pattern::<UIExpandCollapsePattern>()
            .and_then(|p| {
                if p.get_state()? == ExpandCollapseState::Expanded {
                    p.collapse()
                } else {
                    p.expand()
                }
            })
            .map_err(failed),
        (Way::Focus, _) => {
            send::bring_to_front(window)?;
            control()?.set_focus().map_err(failed)
        }
        (Way::SetValue, Action::Type { text, .. }) => {
            let p = control()?.get_pattern::<UIValuePattern>().map_err(failed)?;
            if p.is_readonly().map_err(failed)? {
                return Err(DiveError::other("that field cannot be changed"));
            }
            permit.check()?;
            p.set_value(text.expose()).map_err(failed)?;
            // The keyboard goes along, for an Enter that follows. The text is
            // in the field either way.
            let _ = send::bring_to_front(window).map(|()| control().map(|c| c.set_focus()));
            Ok(())
        }
        (Way::FocusAndType, Action::Type { text, .. }) => {
            send::bring_to_front(window)?;
            control()?.set_focus().map_err(failed)?;
            permit.check()?;
            send::keys(&strokes::text(text.expose()))
        }
        (Way::FocusAndReplace, Action::Type { text, .. }) => {
            send::bring_to_front(window)?;
            control()?.set_focus().map_err(failed)?;
            permit.check()?;
            send::keys(&strokes::select_all())?;
            permit.check()?;
            send::keys(&strokes::text(text.expose()))
        }
        (
            Way::ClickAndType,
            Action::Type {
                text,
                target: Some(TargetRef::Point { x, y }),
            },
        ) => {
            send::bring_to_front(window)?;
            send::free_at(window, *x, *y)?;
            permit.check()?;
            send::click(*x, *y, MouseButton::Left, 1)?;
            std::thread::sleep(Duration::from_millis(100));
            permit.check()?;
            send::keys(&strokes::text(text.expose()))
        }
        (Way::Keys, Action::Type { text, .. }) => {
            send::bring_to_front(window)?;
            if !reader.keyboard_takes_text() {
                return Err(DiveError::other(NO_FIELD));
            }
            permit.check()?;
            send::keys(&strokes::text(text.expose()))
        }
        (Way::Keys, Action::Key { combo }) => {
            send::bring_to_front(window)?;
            permit.check()?;
            send::keys(
                &strokes::combo(combo, send::key_for).ok_or_else(|| {
                    DiveError::Unsupported(format!("this keyboard has no {combo}"))
                })?,
            )
        }
        (Way::Mouse, Action::Click { button, count, .. }) => {
            send::bring_to_front(window)?;
            let (x, y) = match (target, live, on) {
                (Some(TargetRef::Point { x, y }), ..) => (x, y),
                // Where it is now, not where it was.
                (_, Some(l), _) => l
                    .get_bounding_rectangle()
                    .map(|r| {
                        (
                            (r.get_left() + r.get_right()) / 2,
                            (r.get_top() + r.get_bottom()) / 2,
                        )
                    })
                    .map_err(failed)?,
                (_, _, Some(e)) => e.bounds.center(),
                _ => {
                    return Err(DiveError::InvalidRequest(
                        "no place to click was named".into(),
                    ));
                }
            };
            send::free_at(window, x, y)?;
            permit.check()?;
            send::click(x, y, *button, *count)
        }
        (Way::Pen, Action::Draw { strokes }) => {
            send::bring_to_front(window)?;
            send::draw(window, strokes, permit)
        }
        (Way::Wheel, Action::Scroll { direction, amount }) => {
            send::bring_to_front(window)?;
            let mut r = RECT::default();
            // SAFETY: a valid pointer to a local.
            unsafe { GetWindowRect(HWND(window as *mut _), &raw mut r) }
                .map_err(|_| DiveError::WindowGone)?;
            permit.check()?;
            send::wheel(
                (r.left + r.right) / 2,
                (r.top + r.bottom) / 2,
                *direction,
                *amount,
            )
        }
        _ => Err(DiveError::Unsupported(format!(
            "{way:?} does not fit {}",
            action.kind()
        ))),
    }
}

/// Brings the window to the front and says whether the keyboard is in this
/// field of it.
pub fn keyboard_in(reader: &WindowReader, window: isize, field: &UiElement) -> Result<bool> {
    send::bring_to_front(window)?;
    Ok(reader.keyboard_in(field))
}

/// `programs` maps the names people use to what Windows can start.
pub fn open_program(name: &str, programs: &[(&str, &str)], permit: &Permit) -> Result<()> {
    let known = programs
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .ok_or_else(|| DiveError::other(format!("I do not know a program called {name}")))?;
    permit.check()?;
    // Never one that lies in the folder TurboLLM was started from.
    match system_program(known.1) {
        Some(path) => open(&path.to_string_lossy()),
        None => open(known.1),
    }
}

/// The full path of a program that comes with Windows.
pub fn system_program(file: &str) -> Option<PathBuf> {
    if !file.ends_with(".exe") {
        return None;
    }
    let mut all = system_folders().into_iter().map(|f| f.join(file));
    all.find(|p| p.is_file())
}

/// Where Windows keeps its own programs.
fn system_folders() -> Vec<PathBuf> {
    let read = |get: unsafe fn(Option<&mut [u16]>) -> u32| {
        let mut buffer = [0u16; 260];
        // SAFETY: a valid buffer, whose length goes with it.
        let len = unsafe { get(Some(&mut buffer)) } as usize;
        (len > 0 && len < buffer.len()).then(|| PathBuf::from(OsString::from_wide(&buffer[..len])))
    };
    [read(GetSystemDirectoryW), read(GetSystemWindowsDirectoryW)]
        .into_iter()
        .flatten()
        .collect()
}

/// Leaves the folder this program was started from for one that only Windows
/// can change. Windows looks for programs in the current folder first, and
/// that may be one with downloads in it.
pub fn leave_start_folder() {
    if let Some(system) = system_folders().first() {
        let _ = std::env::set_current_dir(system);
    }
}

/// Opens a web page in the user's own browser. Nothing but web addresses.
pub fn open_site(url: &str, permit: &Permit) -> Result<()> {
    if !url.starts_with("https://") {
        return Err(DiveError::InvalidRequest(
            "only web pages can be opened".into(),
        ));
    }
    permit.check()?;
    open(url).map_err(|_| DiveError::other("the browser did not open"))
}

/// Brings the window whose title holds these words to the front.
pub fn switch_to(title: &str, permit: &Permit) -> Result<isize> {
    let wanted = title.to_lowercase();
    let found = front_to_back()
        .into_iter()
        .find(|w| w.title.to_lowercase().contains(&wanted))
        .ok_or_else(|| DiveError::other(format!("no open window is called {title}")))?;
    permit.check()?;
    send::bring_to_front(found.handle)?;
    Ok(found.handle)
}

fn open(what: &str) -> Result<()> {
    let folder = HSTRING::from(
        system_folders()
            .first()
            .map(|f| f.as_os_str().to_os_string())
            .unwrap_or_default(),
    );
    // SAFETY: the strings live through the call.
    let r = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(what),
            None,
            &folder,
            SW_SHOWNORMAL,
        )
    };
    // Anything above 32 means it worked.
    if r.0 as isize > 32 {
        Ok(())
    } else {
        Err(DiveError::other(format!("{what} could not be started")))
    }
}
