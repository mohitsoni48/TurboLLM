//! Sends real mouse and keyboard input to a window of this test's own.
#![cfg(windows)]

use dive_core::{Direction, DiveError, KeyCombo, MouseButton, Permit};
use dive_input::{send, strokes};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::UpdateWindow;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, w};

use std::sync::Mutex;
use std::sync::atomic::{AtomicI32, Ordering};

static CLICKS: AtomicI32 = AtomicI32::new(0);
static RIGHT: AtomicI32 = AtomicI32::new(0);
static WHEEL: AtomicI32 = AtomicI32::new(0);
/// Where the pointer was while its left button was down, in the window.
static DRAWN: Mutex<Vec<(i32, i32)>> = Mutex::new(Vec::new());
static LET_GO: AtomicI32 = AtomicI32::new(0);

unsafe extern "system" fn proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match m {
        // A button tells its window that it was clicked.
        WM_COMMAND if w.0 == 7 => {
            CLICKS.fetch_add(1, Ordering::SeqCst);
        }
        WM_RBUTTONDOWN => {
            RIGHT.fetch_add(1, Ordering::SeqCst);
        }
        WM_LBUTTONDOWN | WM_MOUSEMOVE if w.0 & 1 == 1 => DRAWN
            .lock()
            .unwrap()
            .push((i32::from(l.0 as i16), i32::from((l.0 >> 16) as i16))),
        WM_LBUTTONUP => {
            LET_GO.fetch_add(1, Ordering::SeqCst);
        }
        WM_MOUSEWHEEL => {
            WHEEL.fetch_add(i32::from((w.0 >> 16) as i16), Ordering::SeqCst);
        }
        _ => {}
    }
    // SAFETY: hands on exactly what Windows gave.
    unsafe { DefWindowProcW(h, m, w, l) }
}

/// Handles messages until `done`, for at most three seconds.
fn until(done: impl Fn() -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(3);
    let mut msg = MSG::default();
    while Instant::now() < end {
        // SAFETY: a valid pointer to a local.
        while unsafe { PeekMessageW(&raw mut msg, None, 0, 0, PM_REMOVE) }.as_bool() {
            // SAFETY: the message just received.
            unsafe {
                let _ = TranslateMessage(&raw const msg);
                DispatchMessageW(&raw const msg);
            }
        }
        if done() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    false
}

fn text(h: HWND) -> String {
    let mut b = [0u16; 256];
    // SAFETY: a valid buffer.
    let n = unsafe { GetWindowTextW(h, &mut b) };
    String::from_utf16_lossy(&b[..n as usize])
}

fn middle(h: HWND) -> (i32, i32) {
    let mut r = RECT::default();
    // SAFETY: a valid pointer to a local.
    unsafe { GetWindowRect(h, &raw mut r) }.unwrap();
    ((r.left + r.right) / 2, (r.top + r.bottom) / 2)
}

/// There is one keyboard and one front window.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

#[test]
fn clicks_keys_text_and_wheel_arrive_and_the_pointer_goes_back() {
    let _mine = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: ordinary window creation with static class names.
    let (window, button, edit) = unsafe {
        let class = WNDCLASSW {
            lpfnWndProc: Some(proc),
            lpszClassName: w!("LdInputTest"),
            ..Default::default()
        };
        assert_ne!(RegisterClassW(&raw const class), 0);
        let window = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            w!("LdInputTest"),
            w!("Input test"),
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            60,
            60,
            420,
            300,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let child = |class: PCWSTR, style: WINDOW_STYLE, y, id: isize| {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class,
                w!(""),
                WS_CHILD | WS_VISIBLE | style,
                20,
                y,
                200,
                30,
                Some(window),
                Some(HMENU(id as *mut _)),
                None,
                None,
            )
            .unwrap()
        };
        let button = child(w!("BUTTON"), WINDOW_STYLE(0), 20, 7);
        let edit = child(w!("EDIT"), WS_BORDER, 70, 8);
        let _ = UpdateWindow(window);
        (window, button, edit)
    };
    send::bring_to_front(window.0 as isize).unwrap();
    until(|| false_after(300));

    let windows = dive_perception::desktop::front_to_back();
    assert_eq!(
        (windows[0].handle, windows[0].title.as_str(), windows[0].pid),
        (window.0 as isize, "Input test", std::process::id()),
        "{windows:?}"
    );

    let mut before = POINT::default();
    // SAFETY: plain calls with a local.
    unsafe {
        SetCursorPos(5, 5).unwrap();
        GetCursorPos(&raw mut before).unwrap();
    }
    let (x, y) = middle(button);
    send::click(x, y, MouseButton::Left, 1).unwrap();
    assert!(
        until(|| CLICKS.load(Ordering::SeqCst) == 1),
        "the button was clicked once"
    );
    let mut after = POINT::default();
    // SAFETY: a local.
    unsafe { GetCursorPos(&raw mut after) }.unwrap();
    assert!(
        (after.x - before.x).abs() <= 1 && (after.y - before.y).abs() <= 1,
        "pointer went from {before:?} to {after:?}"
    );

    assert!(send::free_at(window.0 as isize, x, y).is_ok());
    assert!(
        send::free_at(window.0 as isize, 700, 500).is_err(),
        "that is beside the window"
    );

    // Something of this same program comes to lie over the button.
    let over = |style: WINDOW_STYLE, owner: Option<HWND>| {
        // SAFETY: ordinary window creation with static class names.
        let w = unsafe {
            CreateWindowExW(
                WS_EX_TOPMOST,
                w!("LdInputTest"),
                w!("Over it"),
                style | WS_VISIBLE,
                x - 60,
                y - 40,
                260,
                120,
                owner,
                None,
                None,
                None,
            )
        }
        .unwrap();
        until(|| false_after(200));
        let reached = send::free_at(window.0 as isize, x, y).is_ok();
        let floats = dive_perception::desktop::front_to_back()
            .iter()
            .any(|t| t.handle == w.0 as isize && t.on_top);
        assert!(floats, "it is known to stay on top");
        // SAFETY: a window of this thread.
        unsafe { DestroyWindow(w) }.unwrap();
        until(|| false_after(200));
        reached
    };
    assert!(!over(WS_OVERLAPPEDWINDOW, None), "a second window");
    assert!(
        !over(WS_POPUP | WS_CAPTION, Some(window)),
        "a message of its own"
    );
    assert!(over(WS_POPUP, Some(window)), "a list that it has opened");
    assert!(send::free_at(window.0 as isize, x, y).is_ok(), "free again");
    send::bring_to_front(window.0 as isize).unwrap();

    let (x, y) = middle(edit);
    send::click(x, y, MouseButton::Left, 1).unwrap();
    until(|| false_after(200));
    send::keys(&strokes::text("Grüße, 5 €")).unwrap();
    assert!(until(|| text(edit) == "Grüße, 5 €"), "{:?}", text(edit));

    // Keys: to the start, delete one, then a shifted letter.
    let press = |k: &str| {
        send::keys(&strokes::combo(&k.parse::<KeyCombo>().unwrap(), send::key_for).unwrap())
            .unwrap()
    };
    press("Home");
    press("Delete");
    press("Shift+K");
    assert!(until(|| text(edit) == "Krüße, 5 €"), "{:?}", text(edit));

    // An address is replaced as a whole.
    send::keys(&[strokes::select_all(), strokes::text("example.com")].concat()).unwrap();
    assert!(until(|| text(edit) == "example.com"), "{:?}", text(edit));

    let (x, y) = middle(window);
    let y = y + 40;
    send::click(x, y, MouseButton::Right, 1).unwrap();
    assert!(until(|| RIGHT.load(Ordering::SeqCst) == 1));
    // The wheel goes to the control with the keyboard or under the pointer.
    // SAFETY: a window of this thread.
    let _ = unsafe { windows::Win32::UI::Input::KeyboardAndMouse::SetFocus(Some(window)) };
    send::wheel(x, y, Direction::Down, 3).unwrap();
    assert!(
        until(|| WHEEL.load(Ordering::SeqCst) == -360),
        "{}",
        WHEEL.load(Ordering::SeqCst)
    );

    // A triangle of two lines, drawn while this thread takes the messages.
    let mut corner = POINT { x: 250, y: 120 };
    // SAFETY: a valid pointer to a local.
    assert!(
        unsafe { windows::Win32::Graphics::Gdi::ClientToScreen(window, &raw mut corner) }.as_bool()
    );
    let at = |x: i32, y: i32| (corner.x + x, corner.y + y);
    let lines = vec![
        vec![at(0, 0), at(80, 0), at(80, 60)],
        vec![at(80, 60), at(0, 0)],
    ];
    let handle = window.0 as isize;
    let draw = |permit: Permit| {
        let lines = lines.clone();
        std::thread::spawn(move || send::draw(handle, &lines, &permit))
    };
    LET_GO.store(0, Ordering::SeqCst);
    let pen = draw(Permit::always());
    assert!(until(
        || pen.is_finished() && LET_GO.load(Ordering::SeqCst) == 2
    ));
    pen.join().unwrap().unwrap();
    let drawn = std::mem::take(&mut *DRAWN.lock().unwrap());
    for (x, y) in [(250, 120), (330, 120), (330, 180)] {
        assert!(
            drawn
                .iter()
                .any(|(a, b)| (a - x).abs() <= 1 && (b - y).abs() <= 1),
            "the corner {x},{y} is in {drawn:?}"
        );
    }
    assert!(drawn.len() > 20, "{drawn:?}");
    // Stopped in the middle, the button is not left down.
    LET_GO.store(0, Ordering::SeqCst);
    let asked = AtomicI32::new(0);
    let pen = draw(Permit::new(move || {
        asked.fetch_add(1, Ordering::SeqCst) < 5
    }));
    assert!(until(
        || pen.is_finished() && LET_GO.load(Ordering::SeqCst) == 1
    ));
    assert!(matches!(pen.join().unwrap(), Err(DiveError::Held)));

    // SAFETY: a window of this thread.
    unsafe { DestroyWindow(window) }.unwrap();
    assert!(
        send::bring_to_front(window.0 as isize).is_err(),
        "a window that is gone cannot come to the front"
    );
    if let Ok(reader) = dive_perception::desktop::WindowReader::new() {
        assert!(
            matches!(
                reader.read(window.0 as isize),
                Err(dive_core::DiveError::WindowGone)
            ),
            "it is known to be gone"
        );
    }
}

/// A program with the same name in the current folder is not taken, and the
/// window that was used last is known.
#[test]
fn programs_come_from_windows_and_the_window_in_use_is_followed() {
    let _mine = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let trap = std::env::temp_dir().join("dive-trap");
    std::fs::create_dir_all(&trap).unwrap();
    std::fs::write(trap.join("notepad.exe"), "not a program").unwrap();
    std::env::set_current_dir(&trap).unwrap();
    let real = dive_input::dispatch::system_program("notepad.exe").unwrap();
    assert!(real.is_absolute() && !real.starts_with(&trap), "{real:?}");
    assert_eq!(dive_input::dispatch::system_program("chrome.exe"), None);
    assert_eq!(dive_input::dispatch::system_program("ms-settings:"), None);

    dive_perception::desktop::follow_use();
    let programs = [("notepad", "notepad.exe")];
    dive_input::open_program("notepad", &programs, &Permit::always()).unwrap();
    let used = || {
        // As when the shortcut is pressed.
        dive_perception::desktop::follow_use();
        let used = dive_perception::desktop::last_used();
        dive_perception::desktop::front_to_back()
            .into_iter()
            .find(|w| Some(w.handle) == used)
    };
    let is_notepad = || used().is_some_and(|w| w.title.contains("Notepad"));
    assert!(
        until(is_notepad) || until(is_notepad),
        "{:?} of {:?}",
        used(),
        dive_perception::desktop::front_to_back()
    );
    // SAFETY: the window that was just opened.
    let _ = unsafe {
        PostMessageW(
            Some(HWND(used().unwrap().handle as *mut _)),
            WM_CLOSE,
            WPARAM(0),
            LPARAM(0),
        )
    };

    dive_input::leave_start_folder();
    assert!(!std::env::current_dir().unwrap().starts_with(&trap));
    std::fs::remove_dir_all(&trap).unwrap();
}

/// True once `ms` have passed since this was first asked with that number.
fn false_after(ms: u64) -> bool {
    std::thread::sleep(Duration::from_millis(ms / 10));
    thread_local!(static N: std::cell::Cell<u32> = const { std::cell::Cell::new(0) });
    N.with(|n| {
        n.set(n.get() + 1);
        n.get() % 10 == 0
    })
}
