//! A picture of one window, taken without what lies over it. It is handed
//! over in memory and never written anywhere.

use dive_core::{DiveError, Picture, Rect, Result};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::time::Duration;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsIconic, PW_RENDERFULLCONTENT};
use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl};
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};

/// The first frame comes within a few screen refreshes, or not at all.
const FRAME_WITHIN: Duration = Duration::from_millis(1500);

type Frames = SyncSender<(Vec<u8>, u32, u32)>;

struct OneFrame(Frames);

impl GraphicsCaptureApiHandler for OneFrame {
    type Flags = Frames;
    type Error = windows_capture::frame::Error;

    fn new(ctx: Context<Frames>) -> std::result::Result<Self, Self::Error> {
        Ok(OneFrame(ctx.flags))
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        control: InternalCaptureControl,
    ) -> std::result::Result<(), Self::Error> {
        let (w, h) = (frame.width(), frame.height());
        let mut packed = Vec::new();
        let _ = self.0.try_send((
            frame.buffer()?.as_nopadding_buffer(&mut packed).to_vec(),
            w,
            h,
        ));
        control.stop();
        Ok(())
    }
}

fn rect(r: RECT) -> Rect {
    Rect::new(r.left, r.top, r.right - r.left, r.bottom - r.top)
}

/// What one sees of the window: without the invisible edge for resizing.
fn visible_part(hwnd: HWND) -> Option<Rect> {
    let mut r = RECT::default();
    // SAFETY: a valid pointer to a local of the size given.
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&raw mut r).cast(),
            size_of::<RECT>() as u32,
        )
    }
    .ok()?;
    Some(rect(r)).filter(|r| !r.is_empty())
}

pub fn capture(window: isize) -> Result<Picture> {
    let hwnd = HWND(window as *mut _);
    // SAFETY: takes a handle; one that is gone gives false.
    if unsafe { IsIconic(hwnd) }.as_bool() {
        return Err(DiveError::other("that window is minimised"));
    }
    by_graphics_capture(window, hwnd).or_else(|first| by_printing(hwnd).map_err(|_| first))
}

fn by_graphics_capture(window: isize, hwnd: HWND) -> Result<Picture> {
    let failed =
        |e: String| DiveError::Unsupported(format!("Windows gave no picture of that window: {e}"));
    if !GraphicsCaptureApi::is_supported().unwrap_or(false) {
        return Err(failed("this version cannot".into()));
    }
    let at = visible_part(hwnd).ok_or_else(|| failed("it is not on the screen".into()))?;
    let cursor = if GraphicsCaptureApi::is_cursor_settings_supported().unwrap_or(false) {
        CursorCaptureSettings::WithoutCursor
    } else {
        CursorCaptureSettings::Default
    };
    let border = if GraphicsCaptureApi::is_border_settings_supported().unwrap_or(false) {
        DrawBorderSettings::WithoutBorder
    } else {
        DrawBorderSettings::Default
    };
    let (to, from) = sync_channel(1);
    let settings = Settings::new(
        windows_capture::window::Window::from_raw_hwnd(window as *mut _),
        cursor,
        border,
        SecondaryWindowSettings::Default,
        MinimumUpdateIntervalSettings::Default,
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        to,
    );
    let running = OneFrame::start_free_threaded(settings).map_err(|e| failed(e.to_string()))?;
    let frame = from.recv_timeout(FRAME_WITHIN);
    let _ = running.stop();
    let (data, w, h) = frame.map_err(|_| failed("it did not come in time".into()))?;
    Picture::from_bgrx(&data, w, h, at).ok_or_else(|| failed("it was not whole".into()))
}

/// The old way: the window is asked to draw itself.
fn by_printing(hwnd: HWND) -> Result<Picture> {
    let failed = || DiveError::Unsupported("that window did not draw itself".into());
    let mut r = RECT::default();
    // SAFETY: a valid pointer to a local.
    unsafe { GetWindowRect(hwnd, &raw mut r) }.map_err(|_| failed())?;
    let at = rect(r);
    if at.is_empty() {
        return Err(failed());
    }
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: at.w,
            biHeight: -at.h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut data = vec![0u8; at.w as usize * at.h as usize * 4];
    // SAFETY: everything made here is let go of below, and `data` holds as
    // many bytes as the header says.
    let drawn = unsafe {
        let screen = GetDC(None);
        let memory = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, at.w, at.h);
        let old = SelectObject(memory, bitmap.into());
        let drawn = PrintWindow(hwnd, memory, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
        SelectObject(memory, old);
        let rows = GetDIBits(
            memory,
            bitmap,
            0,
            at.h as u32,
            Some(data.as_mut_ptr().cast()),
            &raw const info as *mut _,
            DIB_RGB_COLORS,
        );
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(memory);
        ReleaseDC(None, screen);
        drawn && rows == at.h
    };
    if !drawn {
        return Err(failed());
    }
    Picture::from_bgrx(&data, at.w as u32, at.h as u32, at).ok_or_else(failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::Foundation::{COLORREF, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::*;
    use windows::core::w;

    unsafe extern "system" fn paint(h: HWND, m: u32, a: WPARAM, b: LPARAM) -> LRESULT {
        if !matches!(m, WM_PAINT | WM_PRINTCLIENT) {
            // SAFETY: passes on what came in.
            return unsafe { DefWindowProcW(h, m, a, b) };
        }
        // SAFETY: the usual painting calls, on this window.
        unsafe {
            let mut p = PAINTSTRUCT::default();
            // Wine asks for a print this way; Windows sends a paint message.
            let dc = if m == WM_PRINTCLIENT {
                HDC(a.0 as *mut _)
            } else {
                BeginPaint(h, &raw mut p)
            };
            for (r, colour) in [
                (
                    RECT {
                        left: 0,
                        top: 0,
                        right: 900,
                        bottom: 900,
                    },
                    0x00ff_ffff,
                ),
                (
                    RECT {
                        left: 100,
                        top: 50,
                        right: 200,
                        bottom: 90,
                    },
                    0x0000_00ff,
                ),
            ] {
                let b = CreateSolidBrush(COLORREF(colour));
                FillRect(dc, &raw const r, b);
                let _ = DeleteObject(b.into());
            }
            if m == WM_PAINT {
                let _ = EndPaint(h, &raw const p);
            }
        }
        LRESULT(0)
    }

    /// Needs a desktop, so it runs only when asked for: on the laptop, and
    /// here under Wine, where only the old way exists.
    #[test]
    #[ignore = "needs a Windows desktop"]
    fn a_window_is_pictured_with_every_pixel_in_its_place() {
        // SAFETY: an ordinary window, made and closed on this thread.
        let hwnd = unsafe {
            let class = WNDCLASSW {
                lpfnWndProc: Some(paint),
                lpszClassName: w!("ld-paint"),
                ..Default::default()
            };
            RegisterClassW(&raw const class);
            // Without a frame: Wine leaves it out of the count when a window
            // draws itself, and Windows does not.
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("ld-paint"),
                w!("Paint test"),
                WS_POPUP | WS_VISIBLE,
                60,
                40,
                400,
                300,
                None,
                None,
                None,
                None,
            )
            .unwrap()
        };
        // SAFETY: as above.
        unsafe {
            let _ = UpdateWindow(hwnd);
        }
        let hwnd_number = hwnd.0 as isize;
        let taking = std::thread::spawn(move || {
            let h = HWND(hwnd_number as *mut _);
            (
                by_graphics_capture(hwnd_number, h),
                by_printing(h),
                capture(hwnd_number),
            )
        });
        while !taking.is_finished() {
            let mut m = MSG::default();
            // SAFETY: the usual message loop, without waiting.
            unsafe {
                while PeekMessageW(&raw mut m, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&raw const m);
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        let (new_way, old_way, either) = taking.join().unwrap();
        let mut corner = windows::Win32::Foundation::POINT { x: 0, y: 0 };
        // SAFETY: a valid pointer to a local.
        unsafe {
            let _ = ClientToScreen(hwnd, &raw mut corner);
        }
        println!(
            "Windows.Graphics.Capture: {}",
            new_way
                .as_ref()
                .map_or_else(|e| e.to_string(), |p| format!("{p:?}"))
        );
        println!(
            "the window draws itself: {}",
            old_way
                .as_ref()
                .map_or_else(|e| e.to_string(), |p| format!("{p:?}"))
        );
        for p in new_way
            .iter()
            .chain(&old_way)
            .chain(std::iter::once(&either.unwrap()))
        {
            let red = |x: i32, y: i32| {
                let [l, t, ..] = p
                    .pixels_of(Rect::new(corner.x + x, corner.y + y, 1, 1))
                    .unwrap();
                let i = (t as usize * p.width as usize + l as usize) * 3;
                p.rgb[i] > 200 && p.rgb[i + 1] < 60
            };
            assert!(
                red(101, 51) && red(150, 70) && red(198, 88),
                "the red box is where it was painted"
            );
            assert!(
                !red(97, 70) && !red(203, 70) && !red(150, 46) && !red(150, 94),
                "and nowhere else"
            );
        }
        // SAFETY: made above.
        let _ = unsafe { DestroyWindow(hwnd) };
    }
}
