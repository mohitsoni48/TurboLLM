//! One spoken request from the microphone.
//!
//! The sound is kept in memory only, never written to a file or a log, and
//! the microphone is open only while a [`Listener`] is there.
//!
//! - `clip`: finds where speech begins and ends, and makes a WAV file of it.
//! - `mic`: the microphone, in whatever format it has.

mod clip;
mod mic;

use clip::{Clip, Heard as Now};
use cpal::{Error, ErrorKind};
use mic::{Mic, plain};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering::SeqCst};
use std::sync::mpsc::{RecvTimeoutError, sync_channel};
use std::time::{Duration, Instant};

pub enum Heard {
    /// Loudness, 0.0 to 1.0, about twenty times a second.
    Level(f32),
    /// The request, as a WAV file. The microphone is closed.
    Clip(Vec<u8>),
    /// Nobody spoke. The microphone is closed.
    Nothing,
    /// A plain sentence for the user. The microphone is closed.
    Trouble(String),
}

const LISTEN: u8 = 0;
const FINISH: u8 = 1;
const DROP: u8 = 2;

/// A microphone that sends nothing for this long is not working.
const STALLED: Duration = Duration::from_secs(5);

/// Listens to one request. Dropping it closes the microphone and forgets
/// what was said.
pub struct Listener(Arc<AtomicU8>);

impl Listener {
    /// Opens the microphone. `tell` is called on a thread of the listener's
    /// own; anything but a level is the last thing it says.
    pub fn start(tell: impl Fn(Heard) + Send + 'static) -> std::io::Result<Listener> {
        let wish = Arc::new(AtomicU8::new(LISTEN));
        let theirs = wish.clone();
        std::thread::Builder::new()
            .name("microphone".into())
            .spawn(move || {
                let last = listen(&theirs, &tell);
                if theirs.load(SeqCst) != DROP {
                    tell(last);
                }
            })?;
        Ok(Listener(wish))
    }

    /// The person says that this was all.
    pub fn finish(&self) {
        let _ = self.0.compare_exchange(LISTEN, FINISH, SeqCst, SeqCst);
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.0.store(DROP, SeqCst);
    }
}

enum FromMic {
    Sound(Vec<f32>),
    Ended(Error),
}

fn listen(wish: &AtomicU8, tell: &impl Fn(Heard)) -> Heard {
    let (to_us, from_mic) = sync_channel::<FromMic>(256);
    let ended = to_us.clone();
    let mic = match Mic::open(
        // The sound system's thread must not be kept waiting.
        move |sound| drop(to_us.try_send(FromMic::Sound(sound))),
        move |e| drop(ended.try_send(FromMic::Ended(e))),
    ) {
        Ok(mic) => mic,
        Err(e) => return Heard::Trouble(plain(&e)),
    };
    let (mut clip, mut last) = (Clip::new(mic.rate), Instant::now());
    let result = |clip: Clip| clip.wav().map_or(Heard::Nothing, Heard::Clip);
    loop {
        match wish.load(SeqCst) {
            LISTEN => {}
            FINISH => return result(clip),
            _ => return Heard::Nothing,
        }
        match from_mic.recv_timeout(Duration::from_millis(50)) {
            Ok(FromMic::Sound(sound)) => {
                last = Instant::now();
                match clip.push(&sound) {
                    Now::Going(Some(level)) => tell(Heard::Level(level)),
                    Now::Going(None) => {}
                    Now::Over => return result(clip),
                }
            }
            Ok(FromMic::Ended(e)) if e.kind() == ErrorKind::DeviceNotAvailable => {
                return Heard::Trouble(
                    "The microphone was disconnected. Connect it and try again.".into(),
                );
            }
            Ok(FromMic::Ended(e)) => return Heard::Trouble(plain(&e)),
            Err(RecvTimeoutError::Timeout) if last.elapsed() < STALLED => {}
            Err(_) => {
                return Heard::Trouble("The microphone sends no sound. Try again.".into());
            }
        }
    }
}
