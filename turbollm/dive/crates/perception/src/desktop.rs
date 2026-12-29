//! The windows of other programs, read on a thread of their own: UI
//! Automation's objects belong to one thread, and a slow program must not
//! hold up the app.

use dive_core::{DiveError, Result, WindowSnapshot};
use std::sync::Arc;
use std::sync::mpsc::{Sender, channel};
use std::time::Duration;
use tokio::sync::{Notify, oneshot};

#[cfg(target_os = "linux")]
pub use crate::linux::{
    WindowReader, barrier, bring_to_front, capture, follow_use, front_to_back, last_used,
};
#[cfg(windows)]
pub use crate::{
    capture::capture,
    reader::WindowReader,
    rights::barrier,
    windows_list::{follow_use, front_to_back, last_used},
};

pub(crate) const ADMINISTRATOR: &str = "That program runs as administrator. Windows keeps other programs out of it, so this one is yours to do.";
#[cfg(windows)]
pub(crate) const PROMPT: &str = "Windows is asking for your permission or is locked. I never answer that for you; ask me again when it is gone.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TopWindow {
    pub handle: isize,
    pub title: String,
    pub pid: u32,
    /// Stays above other windows, in use or not: a floating video, say.
    pub on_top: bool,
}

/// The window the user is working in: the one they used last, or else the
/// front one that does not merely float above the others.
pub fn in_use(front_to_back: &[TopWindow], last_used: Option<isize>) -> Option<&TopWindow> {
    let find = |good: &dyn Fn(&TopWindow) -> bool| front_to_back.iter().find(|w| good(w));
    find(&|w| Some(w.handle) == last_used)
        .or_else(|| find(&|w| !w.on_top))
        .or_else(|| front_to_back.first())
}

/// A program that takes longer than this to answer is given up on.
const ANSWERS_WITHIN: Duration = Duration::from_secs(15);

type Work = Box<dyn FnOnce(&WindowReader) + Send>;

pub struct Desktop {
    work: Sender<Work>,
    /// The window to watch, or none.
    watched: Sender<Option<isize>>,
    stirred: Arc<Notify>,
}

impl Desktop {
    pub fn start() -> Result<Desktop> {
        let (work, todo) = channel::<Work>();
        let (ready, started) = channel();
        std::thread::Builder::new()
            .name("window-reader".into())
            .spawn(move || match WindowReader::new() {
                Ok(reader) => {
                    let _ = ready.send(Ok(()));
                    while let Ok(job) = todo.recv() {
                        job(&reader);
                    }
                }
                Err(e) => {
                    let _ = ready.send(Err(e));
                }
            })
            .map_err(|e| DiveError::io("starting the window reader", e))?;
        started
            .recv()
            .map_err(|_| DiveError::other("the window reader did not start"))??;
        let stirred = Arc::new(Notify::new());
        let (watched, wanted) = channel::<Option<isize>>();
        let tell = stirred.clone();
        // On a thread of its own: a program that is just starting can keep
        // whoever asks for its events waiting for a long time.
        std::thread::Builder::new()
            .name("window-watcher".into())
            .spawn(move || {
                let Ok(reader) = WindowReader::new() else {
                    return;
                };
                while let Ok(mut window) = wanted.recv() {
                    // Only the last wish counts.
                    while let Ok(newer) = wanted.try_recv() {
                        window = newer;
                    }
                    let stirred = tell.clone();
                    match window {
                        // Without events it still works, by looking again.
                        Some(w) => drop(reader.watch(w, Arc::new(move || stirred.notify_one()))),
                        None => reader.unwatch(),
                    }
                }
            })
            .map_err(|e| DiveError::io("starting the window watcher", e))?;
        Ok(Desktop {
            work,
            watched,
            stirred,
        })
    }

    /// Runs `job` on the reader's thread.
    pub async fn with<T: Send + 'static>(
        &self,
        job: impl FnOnce(&WindowReader) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (tx, rx) = oneshot::channel();
        let gone = || DiveError::other("the window reader has stopped");
        self.work
            .send(Box::new(move |r| {
                // Nobody waits any more: the task was stopped. Do nothing late.
                if !tx.is_closed() {
                    let _ = tx.send(job(r));
                }
            }))
            .map_err(|_| gone())?;
        tokio::time::timeout(ANSWERS_WITHIN, rx)
            .await
            .map_err(|_| DiveError::Timeout {
                what: "reading the window; the program does not answer".into(),
                seconds: ANSWERS_WITHIN.as_secs(),
            })?
            .map_err(|_| gone())?
    }

    pub async fn read(&self, window: isize) -> Result<WindowSnapshot> {
        self.with(move |r| r.read(window)).await
    }

    /// From now on [`stirs`](Self::stirs) wakes up when this window changes.
    /// Does not wait.
    pub fn watch(&self, window: isize) {
        let _ = self.watched.send(Some(window));
    }

    /// Stops watching. Does not wait.
    pub fn forget(&self) {
        let _ = self.watched.send(None);
    }

    /// Until the watched window changes, but at most a quarter of a second:
    /// not every program reports every change.
    pub async fn stirs(&self, within: Duration) {
        let _ = tokio::time::timeout(
            within.min(Duration::from_millis(250)),
            self.stirred.notified(),
        )
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_floating_video_is_not_the_window_in_use() {
        let w = |handle, on_top| TopWindow {
            handle,
            title: "x".into(),
            pid: 1,
            on_top,
        };
        let all = [w(1, true), w(2, false), w(3, false)];
        let of = |list: &[TopWindow], last| in_use(list, last).map(|w| w.handle);
        assert_eq!(of(&all, Some(3)), Some(3), "used last, wherever it lies");
        assert_eq!(of(&all, Some(1)), Some(1), "the video itself was used");
        assert_eq!(of(&all, None), Some(2));
        assert_eq!(of(&all, Some(9)), Some(2), "that one is closed");
        assert_eq!(of(&all[..1], None), Some(1), "there is nothing else");
        assert_eq!(of(&[], None), None);
    }
}
