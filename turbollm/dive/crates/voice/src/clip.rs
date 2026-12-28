//! Sound as numbers from -1 to 1, one channel: where speech begins and ends,
//! told by how much louder it is than the room.

/// Judged in pieces of a twentieth of a second.
const A_SECOND: usize = 20;
/// Kept from before the first word: speech is noticed a little late.
const BEFORE: usize = A_SECOND * 2 / 5;
/// A silence this long ends the request...
const PAUSE: usize = A_SECOND * 11 / 10;
/// ...and this long without a word means that nobody speaks.
const NOBODY: usize = A_SECOND * 8;
/// Less speech than this is a cough or a click.
const LEAST: usize = A_SECOND / 5;
const LONGEST: usize = A_SECOND * 30;
/// Speech is this much louder than the room, in decibels...
const ABOVE: f32 = 10.0;
/// ...and never softer than this.
const FAINTEST: f32 = -52.0;
/// The loudest a room is taken for at first, when the person may already be
/// speaking.
const ROOM: f32 = -48.0;
/// How fast the room is found to be louder than thought, in decibels per
/// piece. A steady noise is so taken for the room after a few seconds.
const LEARNS: f32 = 0.25;

/// All channels mixed into one.
pub fn mono(samples: impl ExactSizeIterator<Item = f32>, channels: usize) -> Vec<f32> {
    let channels = channels.max(1);
    let mut out = Vec::with_capacity(samples.len() / channels);
    let mut sum = 0.0;
    for (i, s) in samples.enumerate() {
        sum += s;
        if (i + 1) % channels == 0 {
            out.push(sum / channels as f32);
            sum = 0.0;
        }
    }
    out
}

fn decibels(sound: &[f32]) -> f32 {
    let energy = sound.iter().map(|s| s * s).sum::<f32>() / sound.len().max(1) as f32;
    10.0 * energy.max(1e-10).log10()
}

#[derive(Debug, PartialEq)]
pub enum Heard {
    /// With the loudness, 0.0 to 1.0, when there is a new one.
    Going(Option<f32>),
    Over,
}

pub struct Clip {
    rate: usize,
    sound: Vec<f32>,
    /// How much of `sound` has been judged.
    judged: usize,
    room: f32,
    /// In pieces: all of it, the speech, and the silence since.
    pieces: usize,
    speech: usize,
    silence: usize,
}

impl Clip {
    pub fn new(rate: usize) -> Clip {
        Clip {
            rate,
            sound: Vec::new(),
            judged: 0,
            room: ROOM,
            pieces: 0,
            speech: 0,
            silence: 0,
        }
    }

    pub fn push(&mut self, sound: &[f32]) -> Heard {
        self.sound.extend_from_slice(sound);
        let piece = (self.rate / A_SECOND).max(1);
        let mut level = None;
        while self.sound.len() - self.judged >= piece {
            let now = decibels(&self.sound[self.judged..self.judged + piece]);
            self.judged += piece;
            self.pieces += 1;
            level = Some(((now + 60.0) / 50.0).clamp(0.0, 1.0));
            if now > (self.room + ABOVE).max(FAINTEST) {
                self.speech += 1;
                self.silence = 0;
            } else {
                self.silence += 1;
                // A click long ago is not the beginning of a sentence.
                if self.speech < LEAST && self.silence > BEFORE {
                    self.speech = 0;
                }
            }
            self.room = now.clamp(-90.0, self.room + LEARNS);
            if self.speech == 0 {
                let from = self.judged.saturating_sub(BEFORE * piece);
                self.sound.drain(..from);
                self.judged -= from;
            }
            let said = self.speech >= LEAST;
            if (said && self.silence >= PAUSE)
                || (!said && self.pieces >= NOBODY)
                || self.pieces >= LONGEST
            {
                return Heard::Over;
            }
        }
        Heard::Going(level)
    }

    /// What was said, as a WAV file. `None`: nobody spoke.
    pub fn wav(&self) -> Option<Vec<u8>> {
        if self.speech < LEAST {
            return None;
        }
        let (rate, bytes) = (self.rate as u32, self.sound.len() as u32 * 2);
        let mut out = Vec::with_capacity(44 + bytes as usize);
        out.extend(b"RIFF");
        out.extend((36 + bytes).to_le_bytes());
        out.extend(b"WAVEfmt ");
        out.extend(16u32.to_le_bytes());
        // Whole numbers, one channel.
        out.extend([1u16, 1].map(u16::to_le_bytes).concat());
        out.extend([rate, rate * 2].map(u32::to_le_bytes).concat());
        out.extend([2u16, 16].map(u16::to_le_bytes).concat());
        out.extend(b"data");
        out.extend(bytes.to_le_bytes());
        for s in &self.sound {
            out.extend(((s.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16).to_le_bytes());
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Plays (seconds, level) parts in the odd-sized pieces a sound card
    /// gives. Returns when it was over, in seconds.
    fn play(clip: &mut Clip, parts: &[(f32, f32)]) -> Option<f32> {
        let sound: Vec<f32> = parts
            .iter()
            .flat_map(|&(seconds, level)| {
                (0..(seconds * clip.rate as f32) as usize)
                    .map(move |i| if i % 2 == 0 { level } else { -level })
            })
            .collect();
        let mut at = 0;
        for piece in sound.chunks(441) {
            at += piece.len();
            if clip.push(piece) == Heard::Over {
                return Some(at as f32 / clip.rate as f32);
            }
        }
        None
    }
    const QUIET: f32 = 0.0005;

    #[test]
    fn a_request_ends_after_a_pause_and_keeps_all_its_words() {
        for rate in [16_000, 44_100, 48_000] {
            let mut c = Clip::new(rate);
            let over = play(
                &mut c,
                &[
                    (2.0, QUIET),
                    (0.8, 0.1),
                    (0.6, QUIET),
                    (0.7, 0.1),
                    (3.0, QUIET),
                ],
            )
            .unwrap();
            assert!((5.1..5.4).contains(&over), "{rate}: {over}");
            let wav = c.wav().unwrap();
            assert_eq!(wav.len(), 44 + c.sound.len() * 2);
            assert_eq!(
                u32::from_le_bytes(wav[24..28].try_into().unwrap()),
                rate as u32
            );
            // Both parts, the pause between, a little before and the end.
            let seconds = c.sound.len() as f32 / rate as f32;
            assert!((3.4..3.8).contains(&seconds), "{rate}: {seconds}");
        }
    }

    #[test]
    fn speaking_at_once_is_heard() {
        let mut c = Clip::new(16_000);
        assert!(play(&mut c, &[(1.0, 0.05), (2.0, QUIET)]).is_some());
        assert!(c.wav().is_some());
    }

    #[test]
    fn a_click_or_silence_is_nothing() {
        for parts in [
            &[(20.0, QUIET)][..],
            &[(1.0, QUIET), (0.05, 0.5), (20.0, QUIET)],
        ] {
            let mut c = Clip::new(16_000);
            assert!((7.9..8.2).contains(&play(&mut c, parts).unwrap()));
            assert!(c.wav().is_none());
        }
    }

    #[test]
    fn a_noisy_room_does_not_keep_it_open() {
        // A fan about as loud as soft speech, all the time.
        let mut c = Clip::new(16_000);
        let over = play(&mut c, &[(1.0, 0.02), (1.0, 0.3), (40.0, 0.02)]).unwrap();
        assert!(over < 6.0, "{over}");
        assert!(c.wav().is_some());
    }

    #[test]
    fn nobody_speaks_for_ever() {
        let mut c = Clip::new(8_000);
        let parts: Vec<(f32, f32)> = (0..60).flat_map(|_| [(0.6, 0.2), (0.4, QUIET)]).collect();
        assert!((29.9..30.2).contains(&play(&mut c, &parts).unwrap()));
    }

    #[test]
    fn channels_are_mixed() {
        assert_eq!(mono([1.0, 0.0, 0.5, 0.5].into_iter(), 2), [0.5, 0.5]);
    }
}
