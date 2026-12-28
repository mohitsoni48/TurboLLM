//! Windows this app has no right to use: programs that run as administrator,
//! and Windows' own security prompts.

use crate::windows_list::program_of;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL,
    TOKEN_QUERY, TokenIntegrityLevel,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, GetUserObjectInformationW,
    OpenInputDesktop, UOI_NAME,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

/// Programs that ask for permission, a password or a PIN on Windows' behalf.
const PROMPTS: &[&str] = &[
    "consent.exe",
    "credentialuibroker.exe",
    "logonui.exe",
    "lockapp.exe",
];

/// Why nothing can be done in this window, in words for the user.
pub fn barrier(window: Option<isize>) -> Option<String> {
    // SAFETY: no arguments.
    let front = unsafe { GetForegroundWindow() }.0 as isize;
    let asks = |w: isize| w != 0 && program_of(w).is_some_and(|p| PROMPTS.contains(&p.as_str()));
    if on_secure_desktop() || asks(front) || window.is_some_and(asks) {
        return Some(crate::desktop::PROMPT.into());
    }
    let mut pid = 0u32;
    // SAFETY: a valid pointer to a local.
    unsafe { GetWindowThreadProcessId(HWND(window? as *mut _), Some(&raw mut pid)) };
    (pid != 0 && above_me(pid)).then(|| crate::desktop::ADMINISTRATOR.into())
}

/// Permission prompts and the lock screen have a desktop of their own, which
/// other programs can neither see nor reach.
fn on_secure_desktop() -> bool {
    // SAFETY: valid pointers and sizes; the desktop is closed again.
    unsafe {
        let Ok(desktop) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS)
        else {
            return true;
        };
        let mut name = [0u16; 64];
        let named = GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        )
        .is_ok();
        let _ = CloseDesktop(desktop);
        let len = name.iter().position(|c| *c == 0).unwrap_or(name.len());
        named && !String::from_utf16_lossy(&name[..len]).eq_ignore_ascii_case("Default")
    }
}

/// Windows takes input for a program only from one at least as trusted.
fn above_me(pid: u32) -> bool {
    // SAFETY: the handle is closed below.
    let theirs = unsafe {
        let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return true;
        };
        let level = level(process);
        let _ = CloseHandle(process);
        level
    };
    // SAFETY: a handle that needs no closing.
    let mine = level(unsafe { GetCurrentProcess() });
    match (theirs, mine) {
        (Some(t), Some(m)) => t > m,
        // Not even allowed to ask: it is above.
        (None, _) => true,
        (_, None) => false,
    }
}

/// 0x2000 for ordinary programs, 0x3000 as administrator, 0x4000 for Windows.
fn level(process: HANDLE) -> Option<u32> {
    // SAFETY: the buffer is large enough for the label and its short SID, and
    // aligned for it; the pointers inside are used while it lives.
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &raw mut token).ok()?;
        let mut buffer = [0u64; 16];
        let mut len = 0;
        let got = GetTokenInformation(
            token,
            TokenIntegrityLevel,
            Some(buffer.as_mut_ptr().cast()),
            size_of_val(&buffer) as u32,
            &raw mut len,
        );
        let _ = CloseHandle(token);
        got.ok()?;
        let sid = (*buffer.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        let last = (*GetSidSubAuthorityCount(sid)).checked_sub(1)?;
        Some(*GetSidSubAuthority(sid, u32::from(last)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_program_is_not_above_itself() {
        assert!(!above_me(std::process::id()));
        assert!(level(unsafe { GetCurrentProcess() }).is_some_and(|l| l >= 0x1000));
        assert!(!on_secure_desktop());
        assert_eq!(barrier(None), None);
    }
}
