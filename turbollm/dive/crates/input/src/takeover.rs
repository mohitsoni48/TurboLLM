//! Tells apart the user's own mouse and keyboard from what software sends.
//!
//! Windows calls a low-level hook for every such event before any program
//! gets it, and marks those that a program made with `SendInput` or the like.
//! The hooks are there only while a task runs. They look, and never hold an
//! event back; which key it was, except Escape, does not leave the hook.

use dive_core::{DiveError, Result};
use dive_safety::Hand;
use std::cell::{Cell, RefCell};
use std::sync::mpsc::{Sender, channel};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};
use windows::Win32::UI::WindowsAndMessaging::*;

thread_local! {
    static TO: RefCell<Option<Sender<(Hand, bool)>>> = const { RefCell::new(None) };
    /// Which keys are down, one bit each. A held key repeats, and that is not
    /// a new press: it may be the Enter that sent the request.
    static DOWN: Cell<[u128; 2]> = const { Cell::new([0; 2]) };
}

/// Notes the key and returns whether it was down before.
fn note(key: u32, down: bool) -> bool {
    let mut all = DOWN.get();
    let (part, bit) = ((key as usize >> 7) & 1, 1u128 << (key & 127));
    let was = all[part] & bit != 0;
    all[part] = if down {
        all[part] | bit
    } else {
        all[part] & !bit
    };
    DOWN.set(all);
    was
}

fn pass_on(hand: Hand, made_up: bool) {
    TO.with_borrow(|to| {
        if let Some(to) = to {
            let _ = to.send((hand, made_up));
        }
    });
}

unsafe extern "system" fn on_mouse(code: i32, what: WPARAM, about: LPARAM) -> LRESULT {
    if code >= 0 {
        // SAFETY: for this hook Windows passes a pointer to this structure.
        let m = unsafe { &*(about.0 as *const MSLLHOOKSTRUCT) };
        let (x, y) = (m.pt.x, m.pt.y);
        let hand = match what.0 as u32 {
            WM_MOUSEMOVE => Some(Hand::Moved { x, y }),
            WM_LBUTTONDOWN => Some(Hand::Left { down: true, x, y }),
            WM_LBUTTONUP => Some(Hand::Left { down: false, x, y }),
            WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN | WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                Some(Hand::OtherButton)
            }
            _ => None,
        };
        if let Some(hand) = hand {
            pass_on(
                hand,
                m.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) != 0,
            );
        }
    }
    // SAFETY: hands on exactly what Windows gave.
    unsafe { CallNextHookEx(None, code, what, about) }
}

unsafe extern "system" fn on_key(code: i32, what: WPARAM, about: LPARAM) -> LRESULT {
    if code >= 0 {
        // SAFETY: for this hook Windows passes a pointer to this structure.
        let k = unsafe { &*(about.0 as *const KBDLLHOOKSTRUCT) };
        let down = matches!(what.0 as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        let made_up = k.flags.0 & (LLKHF_INJECTED.0 | LLKHF_LOWER_IL_INJECTED.0) != 0;
        let repeats = !made_up && note(k.vkCode, down) && down;
        let hand = if k.vkCode == u32::from(VK_ESCAPE.0) {
            Some(Hand::Escape { down })
        } else {
            (down && !repeats).then_some(Hand::Key)
        };
        if let Some(hand) = hand {
            pass_on(hand, made_up);
        }
    }
    // SAFETY: hands on exactly what Windows gave.
    unsafe { CallNextHookEx(None, code, what, about) }
}

/// Watches until it is dropped.
pub struct Watch {
    thread: u32,
}

impl Watch {
    /// `tell` runs on a thread of its own, so that it cannot slow down the
    /// mouse. The flag says that software made the event up.
    pub fn start(tell: impl Fn(Hand, bool) + Send + 'static) -> Result<Watch> {
        let failed = |e: std::io::Error| DiveError::io("watching the mouse and keyboard", e);
        let (to, from) = channel::<(Hand, bool)>();
        std::thread::Builder::new()
            .name("hands-tell".into())
            .spawn(move || {
                while let Ok((hand, made_up)) = from.recv() {
                    tell(hand, made_up);
                }
            })
            .map_err(failed)?;
        let (ready, started) = channel();
        std::thread::Builder::new()
            .name("hands-watch".into())
            .spawn(move || watch(to, &ready))
            .map_err(failed)?;
        let thread = started
            .recv()
            .map_err(|_| DiveError::other("the mouse and keyboard cannot be watched"))??;
        Ok(Watch { thread })
    }
}

fn watch(to: Sender<(Hand, bool)>, ready: &Sender<Result<u32>>) {
    TO.set(Some(to));
    for key in 8..256 {
        // SAFETY: only asks whether a key is down.
        note(key, unsafe { GetAsyncKeyState(key as i32) } < 0);
    }
    let mut msg = MSG::default();
    // SAFETY: the hooks are functions of this program and are removed on this
    // same thread. Windows calls them while the thread waits for messages.
    unsafe {
        // Makes the thread's message queue, so that the end can be posted.
        let _ = PeekMessageW(&raw mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
        let hooks = SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), None, 0).and_then(|mouse| {
            SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), None, 0)
                .map(|keys| (mouse, keys))
                .inspect_err(|_| {
                    let _ = UnhookWindowsHookEx(mouse);
                })
        });
        match hooks {
            Ok((mouse, keys)) => {
                let _ = ready.send(Ok(GetCurrentThreadId()));
                while GetMessageW(&raw mut msg, None, 0, 0).as_bool() {}
                let _ = UnhookWindowsHookEx(mouse);
                let _ = UnhookWindowsHookEx(keys);
            }
            Err(e) => {
                let _ = ready.send(Err(DiveError::other(format!(
                    "the mouse and keyboard cannot be watched: {e}"
                ))));
            }
        }
    }
    TO.set(None);
}

impl Drop for Watch {
    fn drop(&mut self) {
        // SAFETY: a thread that is gone just makes this fail.
        let _ = unsafe { PostThreadMessageW(self.thread, WM_QUIT, WPARAM(0), LPARAM(0)) };
    }
}
