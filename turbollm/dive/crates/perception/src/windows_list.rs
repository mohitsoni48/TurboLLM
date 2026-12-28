//! Finds, opens and closes top-level windows.

use crate::desktop::TopWindow;
use dive_core::{DiveError, Result};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, TRUE, WPARAM};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, PostMessageW, WM_CLOSE,
};
use windows::core::{BOOL, PWSTR};

/// Visible top-level windows that have a title, as handle numbers.
pub fn visible() -> Vec<isize> {
    unsafe extern "system" fn add(hwnd: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the Vec below, alive for the whole enumeration.
        let list = unsafe { &mut *(list.0 as *mut Vec<isize>) };
        if unsafe { IsWindowVisible(hwnd).as_bool() && GetWindowTextLengthW(hwnd) > 0 } {
            list.push(hwnd.0 as isize);
        }
        TRUE
    }
    let mut list: Vec<isize> = Vec::new();
    // SAFETY: the callback only uses the pointer during this call.
    let _ = unsafe { EnumWindows(Some(add), LPARAM(&raw mut list as isize)) };
    list
}

/// Windows a person can see, the front one first. Leaves out minimised ones,
/// those of other virtual desktops, and the desktop and taskbar themselves.
pub fn front_to_back() -> Vec<TopWindow> {
    // EnumWindows goes through the windows from front to back.
    visible()
        .into_iter()
        .filter_map(|handle| {
            let hwnd = HWND(handle as *mut _);
            let (mut cloaked, mut pid) = (0u32, 0u32);
            let mut text = [0u16; 512];
            // SAFETY: plain calls with valid pointers and sizes.
            let len = unsafe {
                let _ = DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_CLOAKED,
                    (&raw mut cloaked).cast(),
                    size_of::<u32>() as u32,
                );
                GetWindowThreadProcessId(hwnd, Some(&raw mut pid));
                if cloaked != 0 || IsIconic(hwnd).as_bool() {
                    return None;
                }
                GetWindowTextW(hwnd, &mut text)
            };
            let title = String::from_utf16_lossy(&text[..len.max(0) as usize]);
            (title != "Program Manager").then_some(TopWindow { handle, title, pid })
        })
        .collect()
}

/// The program a window belongs to, such as `notepad.exe`, in lower case.
pub fn program_of(window: isize) -> Option<String> {
    let mut pid = 0u32;
    let mut buffer = [0u16; 1024];
    let mut len = buffer.len() as u32;
    // SAFETY: plain calls with valid pointers; the handle is closed below.
    unsafe {
        GetWindowThreadProcessId(HWND(window as *mut _), Some(&raw mut pid));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let named = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &raw mut len,
        );
        let _ = CloseHandle(process);
        named.ok()?;
    }
    let path = String::from_utf16_lossy(&buffer[..len as usize]);
    Some(path.rsplit(['\\', '/']).next()?.to_lowercase())
}

pub struct Opened {
    pub window: isize,
    /// False when the program reused a window that was already there.
    pub is_new: bool,
}

/// Starts a program and waits for its window. A new window is preferred;
/// a program that only reuses an open one brings that one to the front.
pub fn open(command: &str, args: &[&str], programs: &[&str], within: Duration) -> Result<Opened> {
    let before = visible();
    std::process::Command::new(command)
        .args(args)
        .spawn()
        .map_err(|e| DiveError::Io {
            context: format!("starting {command}"),
            source: e,
        })?;
    let ours = |w: &isize| program_of(*w).is_some_and(|p| programs.contains(&p.as_str()));
    let started = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(200));
        if let Some(window) = visible()
            .into_iter()
            .find(|w| !before.contains(w) && ours(w))
        {
            return Ok(Opened {
                window,
                is_new: true,
            });
        }
        if started.elapsed() > within / 2 {
            // SAFETY: no arguments.
            let front = unsafe { GetForegroundWindow() }.0 as isize;
            if front != 0 && ours(&front) {
                return Ok(Opened {
                    window: front,
                    is_new: false,
                });
            }
        }
        if started.elapsed() > within {
            return Err(DiveError::Timeout {
                what: format!("the window of {}", programs.join(" or ")),
                seconds: within.as_secs(),
            });
        }
    }
}

/// Asks a window to close, as its own close button would.
pub fn close(window: isize) {
    // SAFETY: posting a message to a window that is gone just fails.
    let _ = unsafe { PostMessageW(Some(HWND(window as *mut _)), WM_CLOSE, WPARAM(0), LPARAM(0)) };
}
