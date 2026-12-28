//! A picture of a window. It lives in memory only: it cannot be serialised,
//! and printing it for a log gives its size and nothing else.

use crate::Rect;

#[derive(Clone, PartialEq, Eq)]
pub struct Picture {
    /// Three bytes a pixel, row by row.
    pub rgb: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// The part of the screen it shows, in physical pixels. Usually as many
    /// as the picture has, but nothing relies on that.
    pub at: Rect,
}

impl std::fmt::Debug for Picture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Picture({}x{} of {:?})",
            self.width, self.height, self.at
        )
    }
}

impl Picture {
    /// `None` when the data does not fit the size.
    pub fn new(rgb: Vec<u8>, width: u32, height: u32, at: Rect) -> Option<Picture> {
        let fits = width > 0
            && height > 0
            && !at.is_empty()
            && rgb.len() == width as usize * height as usize * 3;
        fits.then_some(Picture {
            rgb,
            width,
            height,
            at,
        })
    }

    /// From four bytes a pixel, blue first, as Windows and X11 give them.
    pub fn from_bgrx(data: &[u8], width: u32, height: u32, at: Rect) -> Option<Picture> {
        let (pixels, _) = data.as_chunks::<4>();
        Picture::new(
            pixels.iter().flat_map(|p| [p[2], p[1], p[0]]).collect(),
            width,
            height,
            at,
        )
    }

    /// Where a pixel of this picture is on the screen.
    pub fn to_screen(&self, x: u32, y: u32) -> (i32, i32) {
        let along = |v: u32, of: u32, from: i32, len: i32| {
            from + ((f64::from(v) + 0.5) * f64::from(len) / f64::from(of)) as i32
        };
        (
            along(x, self.width, self.at.x, self.at.w),
            along(y, self.height, self.at.y, self.at.h),
        )
    }

    /// Where a box in this picture is on the screen.
    pub fn box_to_screen(&self, r: Rect) -> Rect {
        let (sx, sy) = (
            f64::from(self.at.w) / f64::from(self.width),
            f64::from(self.at.h) / f64::from(self.height),
        );
        let scaled = |v: i32, s: f64| (f64::from(v) * s).round() as i32;
        Rect::new(
            self.at.x + scaled(r.x, sx),
            self.at.y + scaled(r.y, sy),
            scaled(r.w, sx),
            scaled(r.h, sy),
        )
    }

    /// The pixels that show this part of the screen, as left, top, right and
    /// bottom. `None` when it is outside.
    pub fn pixels_of(&self, r: Rect) -> Option<[u32; 4]> {
        let (sx, sy) = (
            f64::from(self.width) / f64::from(self.at.w),
            f64::from(self.height) / f64::from(self.at.h),
        );
        let edge = |v: i32, s: f64, most: u32| {
            (f64::from(v) * s).round().clamp(0.0, f64::from(most)) as u32
        };
        let (x, y) = (r.x - self.at.x, r.y - self.at.y);
        let out = [
            edge(x, sx, self.width),
            edge(y, sy, self.height),
            edge(x + r.w, sx, self.width),
            edge(y + r.h, sy, self.height),
        ];
        (out[0] < out[2] && out[1] < out[3]).then_some(out)
    }
}

/// Plain bilinear resize of 8-bit RGB, sampling at pixel centres.
pub fn resize(src: &[u8], sw: u32, sh: u32, dw: u32, dh: u32) -> Vec<u8> {
    let (sw_us, sh_us, dw_us, dh_us) = (sw as usize, sh as usize, dw as usize, dh as usize);
    let mut out = vec![0u8; dw_us * dh_us * 3];
    // Where each destination column and row falls in the source: lower index, upper index, weight of the upper.
    let axis = |dst: usize, src_len: usize| -> Vec<(usize, usize, f32)> {
        let ratio = src_len as f32 / dst as f32;
        (0..dst)
            .map(|i| {
                let pos = ((i as f32 + 0.5) * ratio - 0.5).clamp(0.0, (src_len - 1) as f32);
                let lo = pos.floor() as usize;
                (lo, (lo + 1).min(src_len - 1), pos - lo as f32)
            })
            .collect()
    };
    let xs = axis(dw_us, sw_us);
    let ys = axis(dh_us, sh_us);
    for (dy, &(y0, y1, wy)) in ys.iter().enumerate() {
        let (row0, row1) = (
            &src[y0 * sw_us * 3..(y0 + 1) * sw_us * 3],
            &src[y1 * sw_us * 3..(y1 + 1) * sw_us * 3],
        );
        let out_row = &mut out[dy * dw_us * 3..(dy + 1) * dw_us * 3];
        for (dx, &(x0, x1, wx)) in xs.iter().enumerate() {
            for c in 0..3 {
                let top =
                    f32::from(row0[x0 * 3 + c]) * (1.0 - wx) + f32::from(row0[x1 * 3 + c]) * wx;
                let bottom =
                    f32::from(row1[x0 * 3 + c]) * (1.0 - wx) + f32::from(row1[x1 * 3 + c]) * wx;
                out_row[dx * 3 + c] = (top * (1.0 - wy) + bottom * wy + 0.5) as u8;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_are_the_same_whatever_the_scaling_and_the_monitor() {
        // A window on a second monitor to the left, drawn at half size.
        let p = Picture::new(
            vec![0; 960 * 600 * 3],
            960,
            600,
            Rect::new(-1920, 40, 1920, 1200),
        )
        .unwrap();
        assert_eq!(p.to_screen(0, 0), (-1919, 41));
        assert_eq!(p.to_screen(480, 300), (-959, 641));
        assert_eq!(
            p.box_to_screen(Rect::new(10, 20, 30, 40)),
            Rect::new(-1900, 80, 60, 80)
        );
        assert_eq!(
            p.pixels_of(Rect::new(-1900, 80, 60, 80)),
            Some([10, 20, 40, 60])
        );
        assert_eq!(p.pixels_of(Rect::new(100, 100, 50, 50)), None);
    }

    #[test]
    fn a_picture_never_shows_what_is_in_it_when_printed() {
        let p = Picture::from_bgrx(&[1, 2, 3, 0, 4, 5, 6, 0], 2, 1, Rect::new(0, 0, 2, 1)).unwrap();
        assert_eq!(p.rgb, [3, 2, 1, 6, 5, 4]);
        assert_eq!(
            format!("{p:?}"),
            "Picture(2x1 of Rect { x: 0, y: 0, w: 2, h: 1 })"
        );
        assert_eq!(Picture::new(vec![0; 5], 2, 1, Rect::new(0, 0, 2, 1)), None);
    }
}
