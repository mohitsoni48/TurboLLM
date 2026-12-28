//! Getting a picture ready for the model to point at.
//!
//! Measured on Qwen3.5 2B with llama.cpp b13721 (see `docs/engine-check.md`):
//! the model points accurately, on a 0 to 1000 scale, only when it is shown
//! the picture as about 1024 image tokens or more. A 640x400 picture is 240
//! tokens, and at that size the answers were wrong and on no consistent
//! scale. llama.cpp can be told to enlarge small pictures; Ollama does not do
//! it for this model family. So small pictures are enlarged here, before
//! either engine sees them, and both engines behave the same.

use crate::ImageData;
use dive_core::{DiveError, Result};
use std::borrow::Cow;
use std::io::Cursor;

/// One image token covers a square of this many pixels a side.
pub const TOKEN_PIXELS: u32 = 32;
/// Fewest image tokens at which pointing was accurate.
pub const MIN_POINTING_TOKENS: u32 = 1024;
/// Largest side we will produce when enlarging.
const MAX_SIDE: u32 = 8192;

/// About how many image tokens the engine makes from a picture of this size.
pub fn image_tokens(width: u32, height: u32) -> u32 {
    (width / TOKEN_PIXELS).max(1) * (height / TOKEN_PIXELS).max(1)
}

/// The size to enlarge a picture to so it reaches the token minimum, or
/// `None` when it is already large enough. Both sides become whole multiples
/// of the token size, so the engine's own rounding cannot drop below the
/// minimum. The picture may be stretched by a few percent in one direction;
/// that does not move anything on a 0 to 1000 scale.
pub fn pointing_size(width: u32, height: u32) -> Option<(u32, u32)> {
    if width == 0 || height == 0 || image_tokens(width, height) >= MIN_POINTING_TOKENS {
        return None;
    }
    let need = f64::from(MIN_POINTING_TOKENS) * f64::from(TOKEN_PIXELS) * f64::from(TOKEN_PIXELS);
    let scale = (need / (f64::from(width) * f64::from(height))).sqrt();
    let round_up = |side: u32| -> u32 {
        let scaled = (f64::from(side) * scale / f64::from(TOKEN_PIXELS)).ceil() as u32;
        (scaled.max(1) * TOKEN_PIXELS).min(MAX_SIDE)
    };
    let (mut w, mut h) = (round_up(width), round_up(height));
    // Very long, thin pictures can hit the side limit; widen the other side.
    while image_tokens(w, h) < MIN_POINTING_TOKENS && (w < MAX_SIDE || h < MAX_SIDE) {
        if w <= h && w < MAX_SIDE {
            w += TOKEN_PIXELS
        } else if h < MAX_SIDE {
            h += TOKEN_PIXELS
        } else {
            w += TOKEN_PIXELS
        }
    }
    Some((w, h))
}

/// Returns the picture to send for a pointing request: the original when it
/// is large enough, an enlarged copy otherwise.
pub fn prepare_for_pointing(image: &ImageData) -> Result<Cow<'_, ImageData>> {
    if image.width == 0 || image.height == 0 {
        return Err(DiveError::InvalidRequest("the picture has no size".into()));
    }
    let Some((w, h)) = pointing_size(image.width, image.height) else {
        return Ok(Cow::Borrowed(image));
    };
    if image.mime != "image/png" {
        return Err(DiveError::InvalidRequest(format!(
            "a {}x{} picture is too small to point at reliably and only PNG pictures can be enlarged (got {})",
            image.width, image.height, image.mime
        )));
    }
    let (rgb, src_w, src_h) = decode_rgb(&image.bytes)?;
    if (src_w, src_h) != (image.width, image.height) {
        return Err(DiveError::InvalidRequest(format!(
            "the picture says it is {}x{} but its data is {src_w}x{src_h}",
            image.width, image.height
        )));
    }
    let big = dive_core::picture::resize(&rgb, src_w, src_h, w, h);
    Ok(Cow::Owned(ImageData::png(encode_rgb(&big, w, h)?, w, h)))
}

fn png_error(e: impl std::fmt::Display) -> DiveError {
    DiveError::InvalidRequest(format!("the picture is not a readable PNG: {e}"))
}

/// Decodes any PNG to 8-bit RGB. Transparency is flattened onto white.
pub fn decode_rgb(bytes: &[u8]) -> Result<(Vec<u8>, u32, u32)> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(png_error)?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| png_error("it is too large"))?;
    let mut buf = vec![0u8; size];
    let frame = reader.next_frame(&mut buf).map_err(png_error)?;
    buf.truncate(frame.buffer_size());
    let (w, h) = (frame.width, frame.height);
    let over_white = |c: u8, a: u8| -> u8 {
        ((u32::from(c) * u32::from(a) + 255 * (255 - u32::from(a)) + 127) / 255) as u8
    };
    let rgb: Vec<u8> = match frame.color_type {
        png::ColorType::Rgb => buf,
        png::ColorType::Rgba => buf
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| {
                [
                    over_white(p[0], p[3]),
                    over_white(p[1], p[3]),
                    over_white(p[2], p[3]),
                ]
            })
            .collect(),
        png::ColorType::Grayscale => buf.iter().flat_map(|g| [*g, *g, *g]).collect(),
        png::ColorType::GrayscaleAlpha => buf
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|p| {
                let g = over_white(p[0], p[1]);
                [g, g, g]
            })
            .collect(),
        png::ColorType::Indexed => return Err(png_error("its palette could not be expanded")),
    };
    if rgb.len() != w as usize * h as usize * 3 {
        return Err(png_error("its data is shorter than its size says"));
    }
    Ok((rgb, w, h))
}

pub fn encode_rgb(rgb: &[u8], width: u32, height: u32) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(rgb.len() / 4);
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder
            .write_header()
            .map_err(|e| DiveError::other(format!("could not write the picture: {e}")))?;
        writer
            .write_image_data(rgb)
            .map_err(|e| DiveError::other(format!("could not write the picture: {e}")))?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid_with_box(w: u32, h: u32, bx: [u32; 4], colour: [u8; 3]) -> Vec<u8> {
        let mut rgb = vec![240u8; (w * h * 3) as usize];
        for y in bx[1]..bx[3] {
            for x in bx[0]..bx[2] {
                let i = ((y * w + x) * 3) as usize;
                rgb[i..i + 3].copy_from_slice(&colour);
            }
        }
        rgb
    }

    #[test]
    fn token_estimates_match_what_the_engine_reported() {
        // The engine reported 240 and 1400 image tokens for these two sizes.
        assert_eq!(image_tokens(640, 400), 240);
        assert_eq!(image_tokens(1600, 900), 1400);
    }

    #[test]
    fn large_pictures_are_sent_as_they_are() {
        assert_eq!(pointing_size(1600, 900), None);
        assert_eq!(pointing_size(1920, 1080), None);
        let image = ImageData::png(vec![1, 2, 3], 1920, 1080);
        assert!(matches!(
            prepare_for_pointing(&image).unwrap(),
            Cow::Borrowed(_)
        ));
    }

    #[test]
    fn small_pictures_reach_the_minimum_in_whole_tokens() {
        for (w, h) in [
            (640, 400),
            (320, 200),
            (100, 100),
            (1024, 768),
            (1280, 720),
            (50, 900),
            (2000, 40),
            (1, 1),
        ] {
            let (nw, nh) =
                pointing_size(w, h).unwrap_or_else(|| panic!("{w}x{h} should be enlarged"));
            assert_eq!(nw % TOKEN_PIXELS, 0);
            assert_eq!(nh % TOKEN_PIXELS, 0);
            assert!(
                image_tokens(nw, nh) >= MIN_POINTING_TOKENS,
                "{w}x{h} -> {nw}x{nh}"
            );
            assert!(nw >= w && nh >= h || image_tokens(nw, nh) >= MIN_POINTING_TOKENS);
        }
        // The common case stays close to the minimum rather than overshooting.
        let (nw, nh) = pointing_size(640, 400).unwrap();
        assert_eq!((nw, nh), (1312, 832));
        assert!(image_tokens(nw, nh) < 1200);
    }

    #[test]
    fn enlarging_keeps_things_in_the_same_relative_place() {
        let (w, h) = (640u32, 400u32);
        let png = encode_rgb(
            &solid_with_box(w, h, [60, 60, 200, 140], [214, 40, 40]),
            w,
            h,
        )
        .unwrap();
        let original = ImageData::png(png, w, h);
        let prepared = prepare_for_pointing(&original).unwrap();
        assert_eq!((prepared.width, prepared.height), (1312, 832));
        let (rgb, bw, bh) = decode_rgb(&prepared.bytes).unwrap();
        assert_eq!((bw, bh), (1312, 832));
        // The centre of the box in the original is (130, 100); the same relative spot must be red.
        let at = |x: u32, y: u32| -> [u8; 3] {
            let i = ((y * bw + x) * 3) as usize;
            [rgb[i], rgb[i + 1], rgb[i + 2]]
        };
        assert_eq!(at(130 * bw / w, 100 * bh / h), [214, 40, 40]);
        // Well outside the box it is still background.
        assert_eq!(at(400 * bw / w, 300 * bh / h), [240, 240, 240]);
        assert_eq!(at(5, 5), [240, 240, 240]);
    }

    #[test]
    fn transparent_and_grey_pngs_decode_to_rgb() {
        // 2x1 RGBA: one opaque red pixel, one fully transparent pixel.
        let mut bytes = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut bytes, 2, 1);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header()
                .unwrap()
                .write_image_data(&[255, 0, 0, 255, 9, 9, 9, 0])
                .unwrap();
        }
        assert_eq!(
            decode_rgb(&bytes).unwrap(),
            (vec![255, 0, 0, 255, 255, 255], 2, 1)
        );

        let mut grey = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut grey, 1, 2);
            enc.set_color(png::ColorType::Grayscale);
            enc.set_depth(png::BitDepth::Eight);
            enc.write_header()
                .unwrap()
                .write_image_data(&[0, 200])
                .unwrap();
        }
        assert_eq!(
            decode_rgb(&grey).unwrap(),
            (vec![0, 0, 0, 200, 200, 200], 1, 2)
        );
    }

    #[test]
    fn bad_pictures_are_refused_with_a_reason() {
        let not_png = ImageData::png(b"this is not a png".to_vec(), 100, 100);
        assert!(matches!(
            prepare_for_pointing(&not_png).unwrap_err(),
            DiveError::InvalidRequest(_)
        ));
        let jpeg = ImageData {
            bytes: vec![0xFF, 0xD8],
            mime: "image/jpeg".into(),
            width: 100,
            height: 100,
        };
        let err = prepare_for_pointing(&jpeg).unwrap_err().to_string();
        assert!(err.contains("PNG"), "{err}");
        assert!(prepare_for_pointing(&ImageData::png(vec![], 0, 10)).is_err());
        // The stated size must match the data.
        let png = encode_rgb(&[0u8; 12], 2, 2).unwrap();
        assert!(prepare_for_pointing(&ImageData::png(png, 3, 3)).is_err());
    }

    #[test]
    fn resizing_a_flat_colour_stays_flat_and_same_size_is_identity() {
        let flat = vec![77u8; 4 * 3 * 3];
        assert!(
            dive_core::picture::resize(&flat, 4, 3, 13, 7)
                .iter()
                .all(|v| *v == 77)
        );
        let src: Vec<u8> = (0..(5 * 4 * 3) as u8).collect();
        assert_eq!(dive_core::picture::resize(&src, 5, 4, 5, 4), src);
    }
}
