//! For testing only: the app is for Windows, and this does there what
//! `dispatch` and `takeover` do, through the accessibility bus and X11.
//! Controls are told directly. Only a place in the picture is clicked with
//! the pointer, and those events are marked as the app's own.

use dive_core::{
    Action, DiveError, MouseButton, Permit, Result, TargetRef, UiElement, WindowSnapshot,
};
use dive_perception::desktop::{WindowReader, bring_to_front, front_to_back};
use dive_safety::Hand;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use x11rb::connection::Connection as _;
use x11rb::protocol::Event;
use x11rb::protocol::xinput::{ConnectionExt as _, Device, EventMask, KeyEventFlags, XIEventMask};
use x11rb::protocol::xproto::ConnectionExt as _;

/// Whether this kind of action can be carried out here.
pub fn can_do(action: &Action) -> bool {
    matches!(
        action,
        Action::Click {
            button: MouseButton::Left,
            count: 1,
            ..
        } | Action::Type { .. }
            | Action::Draw { .. }
            | Action::OpenApp { .. }
            | Action::OpenSite { .. }
            | Action::SwitchWindow { .. }
    )
}

/// Keys are not sent here, so nobody needs to know.
pub fn keyboard_in(_: &WindowReader, _: isize, _: &UiElement) -> Result<bool> {
    Ok(false)
}

pub fn dispatch(
    reader: &WindowReader,
    window: isize,
    action: &Action,
    seen: &WindowSnapshot,
    permit: &Permit,
) -> Result<()> {
    match action {
        Action::Click {
            target: TargetRef::Point { x, y },
            ..
        } => return by_pointer(*x, *y, None, permit),
        Action::Type {
            text,
            target: Some(TargetRef::Point { x, y }),
        } => return by_pointer(*x, *y, Some(text.expose()), permit),
        Action::Type { text, target: None } => {
            return by_hand(&["type", "--delay", "10", "--", text.expose()], permit);
        }
        Action::Draw { strokes } => {
            bring_to_front(window)?;
            for line in strokes
                .iter()
                .map(|s| crate::pen::along(s))
                .filter(|s| !s.is_empty())
            {
                let go = |((x, y), rest): &((i32, i32), std::time::Duration)| {
                    [
                        "mousemove".to_string(),
                        x.to_string(),
                        y.to_string(),
                        "sleep".into(),
                        rest.as_secs_f32().to_string(),
                    ]
                };
                let mut args: Vec<String> = go(&line[0]).into();
                args.extend(["mousedown", "1"].map(String::from));
                args.extend(line[1..].iter().flat_map(go));
                args.extend(["mouseup", "1"].map(String::from));
                by_hand(&args.iter().map(String::as_str).collect::<Vec<_>>(), permit)?;
            }
            return Ok(());
        }
        _ => {}
    }
    let on = |t: &TargetRef| match t {
        TargetRef::Element { id } => seen.element(*id).ok_or_else(|| {
            DiveError::InvalidRequest(format!("control {id} is not in this window"))
        }),
        TargetRef::Point { .. } => Err(DiveError::Unsupported("clicking a place".into())),
    };
    match action {
        Action::Click { target, .. } => reader.press(window, on(target)?, permit),
        Action::Type {
            text,
            target: Some(target),
        } => reader.put_text(window, on(target)?, text.expose(), permit),
        other => Err(DiveError::Unsupported(format!(
            "there is no way to do {} here",
            other.kind()
        ))),
    }
}

/// Set while the pointer and keys move for the app and not for the user.
static OURS: AtomicBool = AtomicBool::new(false);

/// Clicks a place, and types there.
fn by_pointer(x: i32, y: i32, text: Option<&str>, permit: &Permit) -> Result<()> {
    let (x, y) = (x.to_string(), y.to_string());
    by_hand(&["mousemove", "--sync", &x, &y, "click", "1"], permit)?;
    text.map_or(Ok(()), |t| {
        by_hand(&["sleep", "0.1", "type", "--delay", "10", "--", t], permit)
    })
}

/// Another program moves the pointer and the keys.
fn by_hand(args: &[&str], permit: &Permit) -> Result<()> {
    permit.check()?;
    OURS.store(true, Ordering::SeqCst);
    let done = std::process::Command::new("xdotool")
        .args(args)
        .status()
        .map(drop)
        .map_err(|e| DiveError::io("moving the pointer", e));
    // The watcher hears of it a moment later.
    std::thread::sleep(Duration::from_millis(60));
    OURS.store(false, Ordering::SeqCst);
    done
}

fn start(program: &str, args: &[&str]) -> Result<()> {
    std::process::Command::new(program)
        .args(args)
        .spawn()
        .map(drop)
        .map_err(|e| DiveError::io(format!("starting {program}"), e))
}

pub fn open_program(name: &str, _: &[(&str, &str)], permit: &Permit) -> Result<()> {
    permit.check()?;
    let known = [("calculator", "galculator"), ("notepad", "mousepad")];
    let (_, program) = known
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .ok_or_else(|| DiveError::other(format!("I do not know a program called {name}")))?;
    start(program, &[])
}

pub fn open_site(url: &str, permit: &Permit) -> Result<()> {
    permit.check()?;
    start("xdg-open", &[url])
}

pub fn switch_to(title: &str, permit: &Permit) -> Result<isize> {
    let wanted = title.to_lowercase();
    let found = front_to_back()
        .into_iter()
        .find(|w| w.title.to_lowercase().contains(&wanted))
        .ok_or_else(|| DiveError::other(format!("no open window is called {title}")))?;
    permit.check()?;
    bring_to_front(found.handle)?;
    Ok(found.handle)
}

/// Watches until it is dropped.
pub struct Watch(Arc<AtomicBool>);

impl Watch {
    pub fn start(tell: impl Fn(Hand, bool) + Send + 'static) -> Result<Watch> {
        fn failed<E: std::fmt::Display>(e: E) -> DiveError {
            DiveError::other(format!("the mouse and keyboard cannot be watched: {e}"))
        }
        let (x, screen) = x11rb::connect(None).map_err(failed)?;
        let root = x.setup().roots[screen].root;
        x.xinput_xi_query_version(2, 2)
            .map_err(failed)?
            .reply()
            .map_err(failed)?;
        let mask = XIEventMask::RAW_BUTTON_PRESS
            | XIEventMask::RAW_BUTTON_RELEASE
            | XIEventMask::RAW_KEY_PRESS
            | XIEventMask::RAW_KEY_RELEASE;
        x.xinput_xi_select_events(
            root,
            &[EventMask {
                deviceid: Device::ALL_MASTER.into(),
                mask: vec![mask],
            }],
        )
        .map_err(failed)?
        .check()
        .map_err(failed)?;
        let over = Arc::new(AtomicBool::new(false));
        let ended = over.clone();
        std::thread::spawn(move || {
            const ESCAPE: u32 = 0xff1b;
            let is_escape = |code: u32| {
                x.get_keyboard_mapping(code as u8, 1)
                    .ok()
                    .and_then(|c| c.reply().ok())
                    .is_some_and(|m| m.keysyms.contains(&ESCAPE))
            };
            let at = || {
                x.query_pointer(root)
                    .ok()
                    .and_then(|c| c.reply().ok())
                    .map_or((0, 0), |p| (i32::from(p.root_x), i32::from(p.root_y)))
            };
            // Asked for, not told: a pointer that is set to a place, as the
            // test tools do, makes no event of its own.
            let mut was = at();
            while !ended.load(Ordering::Relaxed) {
                let Ok(event) = x.poll_for_event() else { break };
                let now = at();
                if now != was {
                    was = now;
                    tell(
                        Hand::Moved { x: now.0, y: now.1 },
                        OURS.load(Ordering::SeqCst),
                    );
                }
                let hand = match event {
                    None => {
                        std::thread::sleep(Duration::from_millis(4));
                        None
                    }
                    Some(Event::XinputRawButtonPress(e)) if e.detail == 1 => {
                        Some(at()).map(|(x, y)| Hand::Left { down: true, x, y })
                    }
                    Some(Event::XinputRawButtonRelease(e)) if e.detail == 1 => {
                        Some(at()).map(|(x, y)| Hand::Left { down: false, x, y })
                    }
                    Some(Event::XinputRawButtonPress(_)) => Some(Hand::OtherButton),
                    Some(Event::XinputRawKeyPress(e))
                        if !e.flags.contains(KeyEventFlags::KEY_REPEAT) =>
                    {
                        Some(if is_escape(e.detail) {
                            Hand::Escape { down: true }
                        } else {
                            Hand::Key
                        })
                    }
                    Some(Event::XinputRawKeyRelease(e)) if is_escape(e.detail) => {
                        Some(Hand::Escape { down: false })
                    }
                    _ => None,
                };
                if let Some(hand) = hand {
                    tell(hand, OURS.load(Ordering::SeqCst));
                }
            }
        });
        Ok(Watch(over))
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}
