//! Mouse and keyboard input.

use crate::pen::along;
use crate::strokes::{Stroke, is_extended};
use dive_core::{Direction, DiveError, MouseButton, Permit, Result};
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// Sent in one piece, so that nothing the user does lands in the middle, and
/// no key stays down.
fn send(inputs: &[INPUT]) -> Result<()> {
    if inputs.is_empty() {
        return Ok(());
    }
    // SAFETY: a plain slice of filled-in structures.
    let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) } as usize;
    if sent == inputs.len() {
        return Ok(());
    }
    // Windows took only a part: let go of everything that part held down.
    let up = releases(&inputs[..sent]);
    if !up.is_empty() {
        // SAFETY: as above.
        unsafe { SendInput(&up, size_of::<INPUT>() as i32) };
    }
    Err(DiveError::other(
        "Windows did not accept the input; the program may be running as administrator",
    ))
}

/// What lets go of the keys and buttons that `sent` left down.
fn releases(sent: &[INPUT]) -> Vec<INPUT> {
    const BUTTONS: [(MOUSE_EVENT_FLAGS, MOUSE_EVENT_FLAGS); 3] = [
        (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
    ];
    let mut held: Vec<INPUT> = Vec::new();
    for i in sent {
        // SAFETY: the kind says which part of the union is filled in.
        unsafe {
            if i.r#type == INPUT_KEYBOARD {
                let k = i.Anonymous.ki;
                let same = |h: &INPUT| {
                    h.r#type == INPUT_KEYBOARD
                        && (h.Anonymous.ki.wVk, h.Anonymous.ki.wScan) == (k.wVk, k.wScan)
                };
                if k.dwFlags.contains(KEYEVENTF_KEYUP) {
                    held.retain(|h| !same(h))
                } else {
                    held.push(key(k.wVk.0, k.wScan, k.dwFlags | KEYEVENTF_KEYUP))
                }
            } else {
                let f = i.Anonymous.mi.dwFlags;
                for (down, up) in BUTTONS {
                    if f.contains(down) {
                        held.push(mouse(up, 0, 0, 0));
                    } else if f.contains(up) {
                        held.retain(|h| h.r#type != INPUT_MOUSE || h.Anonymous.mi.dwFlags != up);
                    }
                }
            }
        }
    }
    // The last one pressed is let go first.
    held.reverse();
    held
}

fn key(vk: u16, unit: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                wScan: unit,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

pub fn keys(strokes: &[Stroke]) -> Result<()> {
    let extended = |k| {
        if is_extended(k) {
            KEYEVENTF_EXTENDEDKEY
        } else {
            KEYBD_EVENT_FLAGS(0)
        }
    };
    let mut inputs = Vec::with_capacity(strokes.len() * 2);
    for s in strokes {
        match *s {
            Stroke::Down(k) => inputs.push(key(k, 0, extended(k))),
            Stroke::Up(k) => inputs.push(key(k, 0, extended(k) | KEYEVENTF_KEYUP)),
            Stroke::Text(u) => inputs.extend([
                key(0, u, KEYEVENTF_UNICODE),
                key(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
            ]),
        }
    }
    send(&inputs)
}

/// The key for a character on the user's keyboard, and whether it needs Shift.
pub fn key_for(c: char) -> Option<(u16, bool)> {
    let unit = u16::try_from(u32::from(c)).ok()?;
    // SAFETY: takes a number, returns a number.
    let found = unsafe { VkKeyScanW(unit) };
    // The high byte holds the modifiers; more than Shift is AltGr and the like.
    (found != -1 && (found >> 8) & !1 == 0).then_some(((found & 0xFF) as u16, found >> 8 == 1))
}

fn mouse(flags: MOUSE_EVENT_FLAGS, x: i32, y: i32, data: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: x,
                dy: y,
                mouseData: data as u32,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn move_to(x: i32, y: i32) -> INPUT {
    // SAFETY: only asks for numbers.
    let m = |i| unsafe { GetSystemMetrics(i) };
    let (left, top, w, h) = (
        m(SM_XVIRTUALSCREEN),
        m(SM_YVIRTUALSCREEN),
        m(SM_CXVIRTUALSCREEN).max(2),
        m(SM_CYVIRTUALSCREEN).max(2),
    );
    // 0 to 65535 across all monitors, aimed at the middle of the pixel.
    let part = |at: i32, size: i32| ((i64::from(at) * 65536 + 32768) / i64::from(size)) as i32;
    mouse(
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        part(x - left, w),
        part(y - top, h),
        0,
    )
}

/// Runs `with` and puts the pointer back where the user had it.
fn keeping_pointer(with: impl FnOnce() -> Result<()>) -> Result<()> {
    let mut at = POINT::default();
    // SAFETY: a valid pointer to a local.
    let known = unsafe { GetCursorPos(&raw mut at) }.is_ok();
    let done = with();
    if known {
        // Programs look at the pointer while they handle the click.
        std::thread::sleep(std::time::Duration::from_millis(60));
        let _ = send(&[move_to(at.x, at.y)]);
    }
    done
}

pub fn click(x: i32, y: i32, button: MouseButton, count: u8) -> Result<()> {
    let (down, up) = match button {
        MouseButton::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        MouseButton::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        MouseButton::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
    };
    let mut inputs = vec![move_to(x, y)];
    for _ in 0..count.clamp(1, 3) {
        inputs.extend([mouse(down, 0, 0, 0), mouse(up, 0, 0, 0)]);
    }
    keeping_pointer(|| send(&inputs))
}

/// Whether a click at this place reaches the window, or a menu or list that it
/// has opened. Another window of the same program does not count, nor does a
/// message of its own that has come up over it.
pub fn free_at(window: isize, x: i32, y: i32) -> Result<()> {
    let window = HWND(window as *mut _);
    // SAFETY: calls that take numbers and handles; bad ones give nothing.
    let reaches = unsafe {
        let there = GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT);
        let program = |w: HWND| {
            let mut pid = 0;
            GetWindowThreadProcessId(w, Some(&raw mut pid));
            pid
        };
        let mut class = [0u16; 16];
        let len = GetClassNameW(there, &mut class).max(0) as usize;
        let titled = GetWindowLongW(there, GWL_STYLE) as u32 & WS_CAPTION.0 == WS_CAPTION.0;
        there == window
            // Windows' own menus do not say which window opened them.
            || (class[..len] == MENU && program(there) == program(window))
            || (!there.is_invalid()
                && !titled
                && GetAncestor(there, GA_ROOTOWNER) == GetAncestor(window, GA_ROOTOWNER))
    };
    if reaches {
        Ok(())
    } else {
        Err(DiveError::other(
            "another window lies over that place, so I did not click there",
        ))
    }
}

/// The class of menus, `#32768`.
const MENU: [u16; 6] = [0x23, 0x33, 0x32, 0x37, 0x36, 0x38];

/// Draws lines with the left button down. Asks `permit` all the way, and lets
/// go of the button whatever happens.
pub fn draw(window: isize, strokes: &[Vec<(i32, i32)>], permit: &Permit) -> Result<()> {
    keeping_pointer(|| {
        for points in strokes.iter().map(|s| along(s)).filter(|s| !s.is_empty()) {
            let ((x, y), rest) = points[0];
            free_at(window, x, y)?;
            permit.check()?;
            send(&[move_to(x, y)])?;
            std::thread::sleep(rest);
            send(&[mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0)])?;
            std::thread::sleep(rest);
            let drawn: Result<()> = points[1..].iter().try_for_each(|((x, y), rest)| {
                permit.check()?;
                send(&[move_to(*x, *y)])?;
                std::thread::sleep(*rest);
                Ok(())
            });
            send(&[mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0)])?;
            drawn?;
            std::thread::sleep(rest);
        }
        Ok(())
    })
}

/// Turns the mouse wheel over a point.
pub fn wheel(x: i32, y: i32, direction: Direction, notches: i32) -> Result<()> {
    let (flag, sign) = match direction {
        Direction::Up => (MOUSEEVENTF_WHEEL, 1),
        Direction::Down => (MOUSEEVENTF_WHEEL, -1),
        Direction::Left => (MOUSEEVENTF_HWHEEL, -1),
        Direction::Right => (MOUSEEVENTF_HWHEEL, 1),
    };
    let mut inputs = vec![move_to(x, y)];
    inputs.extend((0..notches.clamp(1, 200)).map(|_| mouse(flag, 0, 0, sign * WHEEL_DELTA as i32)));
    keeping_pointer(|| send(&inputs))
}

/// Brings a window to the front. Input goes to the front window, so nothing
/// may be sent unless this worked.
pub fn bring_to_front(window: isize) -> Result<()> {
    let hwnd = HWND(window as *mut _);
    // SAFETY: calls with a window handle, which may be gone; then they fail.
    unsafe {
        if GetForegroundWindow() == hwnd {
            return Ok(());
        }
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let _ = SetForegroundWindow(hwnd);
        if GetForegroundWindow() != hwnd {
            // Windows lets only the front program hand over the front.
            let (front, me) = (
                GetWindowThreadProcessId(GetForegroundWindow(), None),
                GetCurrentThreadId(),
            );
            let joined = AttachThreadInput(me, front, true).as_bool();
            let _ = SetForegroundWindow(hwnd);
            if joined {
                let _ = AttachThreadInput(me, front, false);
            }
        }
        for _ in 0..20 {
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    Err(DiveError::other(
        "Windows did not let me bring that window to the front",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_sent_input_leaves_nothing_held() {
        let (ctrl, s) = (0x11, 0x53);
        let up = |i: &INPUT| unsafe {
            (
                i.r#type == INPUT_KEYBOARD,
                i.Anonymous.ki.wVk.0,
                i.Anonymous.ki.dwFlags.contains(KEYEVENTF_KEYUP),
            )
        };
        let none = KEYBD_EVENT_FLAGS(0);
        let half = [key(ctrl, 0, none), key(s, 0, none)];
        assert_eq!(
            releases(&half).iter().map(up).collect::<Vec<_>>(),
            [(true, s, true), (true, ctrl, true)]
        );
        let whole = [
            key(ctrl, 0, none),
            key(s, 0, none),
            key(s, 0, KEYEVENTF_KEYUP),
            key(ctrl, 0, KEYEVENTF_KEYUP),
        ];
        assert!(releases(&whole).is_empty());
        let press = [mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0)];
        let r = releases(&press);
        assert!(r.len() == 1 && unsafe { r[0].Anonymous.mi.dwFlags } == MOUSEEVENTF_LEFTUP);
        assert!(
            releases(&[
                mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0),
                mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0)
            ])
            .is_empty()
        );
    }
}
